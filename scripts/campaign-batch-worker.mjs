// Local synthetic campaign worker. It only claims and settles the fake transport.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
let url;
try { url = new URL(process.env.SUPABASE_URL ?? ''); } catch { throw new Error('The campaign worker requires an explicit local loopback fake-transport environment.'); }
if (url.protocol !== 'http:' || !loopbackHosts.has(url.hostname)
  || process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true'
  || process.env.AMBASSADORS_CAMPAIGN_FAKE_TRANSPORT !== 'true') {
  throw new Error('The campaign worker requires an explicit local loopback fake-transport environment.');
}
const host = process.env.PGHOST ?? '127.0.0.1';
const port = process.env.PGPORT ?? '54329';
const database = process.env.PGDATABASE;
if (!database) throw new Error('The campaign worker requires an explicit disposable PGDATABASE.');
const isolatedRehearsal = process.env.AMBASSADORS_CAMPAIGN_REHEARSAL_DATABASE === database
  && /^ambassadors_roadmap_http_\d+_\d+_[0-9a-f]{6}$/.test(database);
if (host !== '127.0.0.1' || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535 || (port !== '54329' && !isolatedRehearsal)) {
  throw new Error('The campaign worker requires port 54329 or an explicitly owned loopback HTTP rehearsal database.');
}
const batchArgument = process.argv[2] ?? null;
if (batchArgument !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(batchArgument)) throw new Error('The campaign worker batch ID is invalid.');
const max = Number(process.env.AMBASSADORS_CAMPAIGN_WORKER_MAX ?? '10000');
if (!Number.isSafeInteger(max) || max < 1 || max > 10000) throw new Error('The campaign worker maximum is invalid.');
const STATEMENT_TIMEOUT_MS = 30_000;
const MAX_STATEMENT_OUTPUT_BYTES = 2 * 1024 * 1024;
const STOP_TIMEOUT_MS = 1_000;

const temp = mkdtempSync(join(tmpdir(), 'ambassadors-campaign-worker-'));
const emptyPassword = join(temp, 'empty-password');
const emptyService = join(temp, 'empty-service');
writeFileSync(emptyPassword, '', { mode: 0o600 });
writeFileSync(emptyService, '', { mode: 0o600 });
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_ENV: 'production', PGHOST: host, PGPORT: port,
  PGUSER: process.env.PGUSER ?? userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable',
  PGPASSFILE: emptyPassword, PGSERVICEFILE: emptyService };
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const uuid = () => randomUUID();

const databaseCallError = () => new Error('The local campaign worker database call failed.');
const running = child => child?.exitCode === null && child?.signalCode === null;

function waitForClose(child, timeoutMs) {
  if (!running(child)) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('close', settle);
      resolve();
    };
    const timer = setTimeout(settle, timeoutMs);
    child.once('close', settle);
  });
}

/**
 * One owned psql session with serialized, independently committed statements.
 * The marker is a client-side framing boundary; SQL results remain bounded and
 * database errors never escape this process as provider or database details.
 */
function createPsqlSession() {
  const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.setEncoding('utf8');
  child.stdin.on('error', () => {});
  child.stderr.on('data', () => {});
  let closed = false;
  let stopPromise;
  let current;
  let queue = Promise.resolve();

  const stop = () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (running(child)) {
        try { child.kill('SIGTERM'); } catch {}
        child.stdin.destroy();
        await waitForClose(child, STOP_TIMEOUT_MS);
      }
      if (running(child)) {
        try { child.kill('SIGKILL'); } catch {}
        await waitForClose(child, STOP_TIMEOUT_MS);
      }
    })();
    return stopPromise;
  };

  const failCurrent = () => {
    if (current) current.finish(databaseCallError());
  };
  child.once('error', () => {
    closed = true;
    failCurrent();
  });
  child.once('close', () => {
    closed = true;
    failCurrent();
  });
  child.stdout.on('data', chunk => {
    current?.consume(chunk);
  });

  const execute = input => new Promise((resolve, reject) => {
    if (closed || !running(child) || child.stdin.destroyed) {
      reject(databaseCallError());
      return;
    }
    const marker = `__AMBASSADORS_CAMPAIGN_WORKER_${uuid()}__`;
    let output = '';
    let outputBytes = 0;
    let timer;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (current?.marker === marker) current = undefined;
      if (error) {
        void stop();
        reject(error);
      } else resolve(value);
    };
    current = {
      marker,
      consume(chunk) {
        if (settled) return;
        output += chunk;
        outputBytes += Buffer.byteLength(chunk, 'utf8');
        if (outputBytes > MAX_STATEMENT_OUTPUT_BYTES) {
          finish(databaseCallError());
          return;
        }
        const markerIndex = output.indexOf(marker);
        if (markerIndex < 0) return;
        const trailing = output.slice(markerIndex + marker.length);
        if (trailing.trim()) {
          finish(databaseCallError());
          return;
        }
        finish(undefined, output.slice(0, markerIndex).trim());
      },
      finish,
    };
    timer = setTimeout(() => finish(databaseCallError()), STATEMENT_TIMEOUT_MS);
    try {
      child.stdin.write(`${input}\n\\echo ${marker}\n`, 'utf8', error => {
        if (error) finish(databaseCallError());
      });
    } catch {
      finish(databaseCallError());
    }
  });

  const query = input => {
    const result = queue.then(() => execute(input));
    queue = result.catch(() => undefined);
    return result;
  };
  const close = async () => {
    await stop();
    await queue;
  };
  return { query, close };
}

const session = createPsqlSession();
let signalStop;
const stopOnSignal = () => {
  signalStop ??= session.close().finally(() => process.exit(143));
};
process.once('SIGTERM', stopOnSignal);
process.once('SIGINT', stopOnSignal);

async function claim() {
  const owner = uuid();
  const batch = batchArgument === null ? 'null' : `${quote(batchArgument)}::uuid`;
  const value = await session.query(`set role service_role;select coalesce(to_jsonb(public.ambassadors_campaign_batch_claim(${quote(owner)}::uuid,${batch},120)),'null'::jsonb);`);
  return { owner, value: JSON.parse(value || 'null') };
}
async function settle(owner, value) {
  const recipientId = value.recipient?.id;
  const fence = value.fence;
  assert.match(recipientId, /^[0-9a-f-]{36}$/i);
  assert(Number.isSafeInteger(fence) || typeof fence === 'number');
  await session.query(`set role service_role;select public.ambassadors_campaign_batch_settle(${quote(recipientId)}::uuid,${quote(owner)}::uuid,${fence},'accepted');`);
}
async function queuedCount() {
  const batch = batchArgument === null ? '' : ` and r.batch_id=${quote(batchArgument)}::uuid`;
  return Number(await session.query(`set role service_role;select count(*) from ambassadors_local_campaign_batches.recipients r join ambassadors_local_campaign_batches.batches b on b.id=r.batch_id where b.org_id='northline' and b.state in ('queued','running') and r.state='queued'${batch};`));
}

let processed = 0;
let idle = 0;
try {
  if (isolatedRehearsal) assert.equal(await session.query(`select current_database()=${quote(database)} and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=${Number(port)};`), 't', 'The campaign worker target is not its owned rehearsal database.');
  while (processed < max) {
    const next = await claim();
    if (!next.value) {
      if (await queuedCount() === 0) break;
      if (++idle > 500) throw new Error('The campaign worker stopped after waiting for an eligible fake recipient.');
      await wait(5);
      continue;
    }
    idle = 0;
    await settle(next.owner, next.value);
    processed += 1;
    if (processed % 250 === 0) process.stdout.write(JSON.stringify({ processed }) + '\n');
  }
  process.stdout.write(JSON.stringify({ processed, fakeTransport: true, batchId: batchArgument }) + '\n');
} finally {
  process.removeListener('SIGTERM', stopOnSignal);
  process.removeListener('SIGINT', stopOnSignal);
  await session.close();
  rmSync(temp, { recursive: true, force: true });
}
