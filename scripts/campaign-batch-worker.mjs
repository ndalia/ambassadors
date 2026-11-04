// Local synthetic campaign worker. It only claims and settles the fake transport.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
function sql(input) {
  try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, input, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('The local campaign worker database call failed.'); }
}
function claim() {
  const owner = uuid();
  const batch = batchArgument === null ? 'null' : `${quote(batchArgument)}::uuid`;
  const value = sql(`set role service_role;select coalesce(to_jsonb(public.ambassadors_campaign_batch_claim(${quote(owner)}::uuid,${batch},120)),'null'::jsonb);`);
  return { owner, value: JSON.parse(value || 'null') };
}
function settle(owner, value) {
  const recipientId = value.recipient?.id;
  const fence = value.fence;
  assert.match(recipientId, /^[0-9a-f-]{36}$/i);
  assert(Number.isSafeInteger(fence) || typeof fence === 'number');
  sql(`set role service_role;select public.ambassadors_campaign_batch_settle(${quote(recipientId)}::uuid,${quote(owner)}::uuid,${fence},'accepted');`);
}
function queuedCount() {
  const batch = batchArgument === null ? '' : ` and r.batch_id=${quote(batchArgument)}::uuid`;
  return Number(sql(`set role service_role;select count(*) from ambassadors_local_campaign_batches.recipients r join ambassadors_local_campaign_batches.batches b on b.id=r.batch_id where b.org_id='northline' and b.state in ('queued','running') and r.state='queued'${batch};`));
}

let processed = 0;
let idle = 0;
try {
  if (isolatedRehearsal) assert.equal(sql(`select current_database()=${quote(database)} and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=${Number(port)};`), 't', 'The campaign worker target is not its owned rehearsal database.');
  while (processed < max) {
    const next = claim();
    if (!next.value) {
      if (queuedCount() === 0) break;
      if (++idle > 500) throw new Error('The campaign worker stopped after waiting for an eligible fake recipient.');
      await wait(5);
      continue;
    }
    idle = 0;
    settle(next.owner, next.value);
    processed += 1;
  }
  process.stdout.write(JSON.stringify({ processed, fakeTransport: true, batchId: batchArgument }) + '\n');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
