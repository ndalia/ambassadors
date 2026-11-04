import { createServer } from 'node:net';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cpus, totalmem, tmpdir, userInfo } from 'node:os';
import { verifyOperationsHttp } from './roadmap-operations-http.mjs';
import { verifyTeamAccessHttp } from './roadmap-team-access-http.mjs';
import { runRoadmapCapacityHttp } from './roadmap-capacity-http.mjs';
import { verifyCapacityOperations } from './roadmap-capacity-operations.mjs';
import { awaitOwnedChild, terminateOwnedChild } from './owned-process.mjs';
import { assertBuildEvidence } from './source-evidence.mjs';

/* Provider-free HTTP rehearsal. Never inherit caller provider settings. */
const root = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(root);
const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);
const capacityArguments = rawArgs.filter(value => value.startsWith('--capacity-seconds='));
const capacitySeconds = capacityArguments.length ? Number(capacityArguments[0].slice('--capacity-seconds='.length)) : null;
const nodeMajor = Number(process.versions.node.split('.')[0]);
let pgPort = '54329';
const pgUser = userInfo().username;
const database = `ambassadors_roadmap_http_${Date.now()}_${process.pid}_${randomBytes(3).toString('hex')}`;
const postgrestBin = process.env.AMBASSADORS_POSTGREST_BIN || '/private/tmp/ambassadors-postgrest/postgrest';
const migrationDir = join(projectRoot, 'supabase', 'migrations');
const artifactPath = join(projectRoot, 'output', 'release', 'roadmap-http-rehearsal.json');
const tempHome = mkdtempSync(join(tmpdir(), 'ambassadors-roadmap-http-'));
const fixtureUsers = [
  { userId: '00000000-0000-4000-8000-000000000001', sessionId: '10000000-0000-4000-8000-000000000001', actor: 'operator_demo', email: 'operator_demo.http@ambassadors-pilot.example' },
  { userId: '00000000-0000-4000-8000-000000000002', sessionId: '10000000-0000-4000-8000-000000000002', actor: 'maya', email: 'maya.http@ambassadors-pilot.example' },
];
let createdDatabase = false;
let createdCluster = false;
let createdRestoreDatabase = false;
const restartDrill = args.has('--restart-drill');
const clusterPath = join(tempHome, 'postgres');
const restoreDatabase = `${database}_restore`;
const postgresBinDir = process.env.AMBASSADORS_POSTGRES_BIN_DIR;
const pgBin = name => postgresBinDir ? join(postgresBinDir, name) : name;
const children = [];
const ports = {};
let stopRequested = false;
let cleanupPromise;
let releaseHold;
let activeCapacityController;
let activeCapacityRun;
const postgrestDiagnostics = { total: 0, records: [], pending: '' };
const capacityResourceProfile = {
  platform: process.platform, logicalCpus: cpus().length, cpuModel: cpus()[0]?.model ?? null,
  hostMemoryBytes: totalmem(), status: 'UNMEASURED', samples: 0,
  peakProcessRssBytes: 0, peakSumProcessRssBytes: 0, peakPostgresCpuPercentOneCore: 0,
  postgresCpuSecondsObserved: 0, rssIncludesSharedMappings: true, cloudCost: 'UNMEASURED',
};
let resourceUnits;
let previousPostgresCpu;
const playbookStateSql = `jsonb_build_object(
  'policies',(select count(*) from public.playbooks),
  'evaluations',(select count(*) from public.playbook_evaluations),
  'audit',(select count(*) from public.playbook_rollout_audit),
  'rollouts',md5(coalesce((select string_agg(id::text||':'||playbook_id::text||':'||version::text||':'||state||':'||policy_digest||':'||evaluation_id::text,'|' order by id) from public.playbook_rollouts),'')))`;
const teamAccessStateSql = `jsonb_build_object(
  'bindings',md5(coalesce((select string_agg(to_jsonb(b)::text,'|' order by b.actor_id) from public.auth_bindings b where b.org_id='northline'),'')),
  'commands',md5(coalesce((select string_agg(to_jsonb(c)::text,'|' order by c.id) from ambassadors_hosted.team_access_commands c),'')),
  'audit',md5(coalesce((select string_agg(to_jsonb(a)::text,'|' order by a.id) from ambassadors_hosted.team_access_audit a),'')))`;

function assert(condition, message) { if (!condition) throw new Error(message); }
function quoteIdentifier(value) { assert(/^[a-z][a-z0-9_]{0,62}$/.test(value), 'Refusing an invalid disposable database identifier.'); return `"${value}"`; }
function quoteLiteral(value) { return `'${String(value).replaceAll("'", "''")}'`; }
function baseEnv(extra = {}) {
  return { PATH: process.env.PATH, HOME: tempHome, LANG: 'C', TZ: 'UTC', ...extra };
}
function pgEnvironment(target) {
  return baseEnv({ PGHOST: '127.0.0.1', PGPORT: pgPort, PGUSER: pgUser, PGDATABASE: target, PGPASSFILE: '/dev/null', PGCONNECT_TIMEOUT: '5' });
}
function sql(input, target = database, duringCleanup = false) {
  assert(!stopRequested || duringCleanup, 'The HTTP rehearsal was interrupted.');
  const result = spawnSync(pgBin('psql'), ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { cwd: projectRoot, env: pgEnvironment(target), input, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    const detail = String(result.stderr || result.error?.message || 'PostgreSQL command failed').trim().split('\n').slice(-1)[0];
    throw new Error(`PostgreSQL rehearsal command failed: ${detail}`);
  }
  return String(result.stdout || '').trim();
}
function clusterCommand(name, commandArgs, target = 'postgres', duringCleanup = false) {
  assert(!stopRequested || duringCleanup, 'The HTTP rehearsal was interrupted.');
  const result = spawnSync(pgBin(name), commandArgs, { cwd: projectRoot, env: pgEnvironment(target), encoding: 'utf8', timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
  const diagnostic = String(result.stderr || result.error?.message || '').trim();
  const detail = diagnostic.split('\n').filter(line => /error:|fatal:|detail:|failed/i.test(line)).slice(0, 3).join(' ') || diagnostic.split('\n').at(-1);
  assert(!result.error && result.status === 0, `Owned PostgreSQL rehearsal command ${name} failed: ${detail}`);
}
function startCluster() {
  clusterCommand('pg_ctl', ['-w', '-D', clusterPath, '-l', join(tempHome, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${pgPort} -k ${tempHome}`, 'start']);
}
function verifyRestartTools() {
  for (const name of ['initdb', 'pg_ctl', 'psql', 'pg_dump', 'pg_restore']) {
    const result = spawnSync(pgBin(name), ['--version'], { env: baseEnv(), encoding: 'utf8' });
    assert(!result.error && result.status === 0, `BLOCKED: PostgreSQL tool ${name} is unavailable; no cluster was created.`);
    assert(/\b17\./.test(result.stdout), 'The isolated restart drill requires PostgreSQL 17 tools.');
  }
}
async function createOwnedCluster() {
  pgPort = String(await freePort());
  clusterCommand('initdb', ['-D', clusterPath, '--auth=trust', '--no-locale', '--encoding=UTF8', '--username', pgUser, '--set=shared_buffers=16MB', '--set=dynamic_shared_memory_type=mmap']);
  // This path is newly created inside our owned temporary directory. A restart
  // drill never stops the shared local PostgreSQL instance on port 54329.
  createdCluster = true;
  startCluster();
  sql('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;', 'postgres');
}
async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}
function launch(command, commandArgs, env, label, ownedProcessGroup = false) {
  assert(!stopRequested, 'The HTTP rehearsal was interrupted.');
  const child = spawn(command, commandArgs, { cwd: projectRoot, env, detached: ownedProcessGroup, stdio: ['ignore', 'ignore', 'pipe'] });
  child.__ownedProcessGroup = ownedProcessGroup;
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr = `${stderr}${chunk}`.slice(-4_000); });
  child.__label = label;
  child.__stderr = () => stderr;
  children.push(child);
  child.once('error', error => { child.__spawnError = error; });
  return child;
}
function collectPostgrestDiagnostics(child) {
  const parse = line => {
    let value;
    try { value = JSON.parse(line); } catch { return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const keys = Object.keys(value).sort();
    if (keys.join(',') !== 'code,method,routeClass,status,timestamp') return;
    const code = typeof value.code === 'string' && (/^PGRST[0-9]{3}$/.test(value.code) || /^[0-9A-Z]{5}$/.test(value.code) || value.code === 'UPSTREAM_TRANSPORT' || value.code === 'UNKNOWN') ? value.code : null;
    const method = typeof value.method === 'string' && /^[A-Z]+$/.test(value.method) ? value.method : null;
    const routeClass = value.routeClass === 'rpc' || value.routeClass === 'table' ? value.routeClass : null;
    const status = Number.isInteger(value.status) && value.status >= 400 && value.status <= 599 ? value.status : null;
    const timestamp = typeof value.timestamp === 'string' && !Number.isNaN(Date.parse(value.timestamp)) && value.timestamp === new Date(value.timestamp).toISOString() ? value.timestamp : null;
    if (!code || !method || !routeClass || status === null || !timestamp) return;
    postgrestDiagnostics.total += 1;
    postgrestDiagnostics.records.push({ timestamp, method, routeClass, status, code });
    if (postgrestDiagnostics.records.length > 1_000) postgrestDiagnostics.records.shift();
  };
  const consume = chunk => {
    postgrestDiagnostics.pending += String(chunk);
    const lines = postgrestDiagnostics.pending.split(/\r?\n/);
    postgrestDiagnostics.pending = lines.pop() || '';
    for (const line of lines) if (line.trim()) parse(line.trim());
  };
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', consume);
  postgrestDiagnostics.flush = () => {
    if (postgrestDiagnostics.pending.trim()) parse(postgrestDiagnostics.pending.trim());
    postgrestDiagnostics.pending = '';
    return { scope: 'owned_http_rehearsal', total: postgrestDiagnostics.total, truncated: postgrestDiagnostics.total > postgrestDiagnostics.records.length, records: [...postgrestDiagnostics.records] };
  };
  return child;
}
async function stopChildren() {
  const running = children.filter(child => child.exitCode === null && child.signalCode === null && !child.__spawnError);
  const stopped = running.map(child => new Promise(resolve => child.once('close', resolve)));
  for (const child of running) terminateOwnedChild(child, 'SIGTERM');
  const force = setTimeout(() => { for (const child of running) terminateOwnedChild(child, 'SIGKILL'); }, 1000);
  try { await Promise.all(stopped); } finally { clearTimeout(force); }
}
async function observeOwnedConnections(signal) {
  assert(createdDatabase && !stopRequested, 'The capacity observer requires its owned database.');
  const input = `select jsonb_build_object('connections',count(*),'active',count(*) filter(where state='active'),'backendPids',coalesce(jsonb_agg(pid),'[]'::jsonb),'databaseBytes',pg_database_size(current_database())) from pg_stat_activity where datname=current_database();`;
  const child = spawn(pgBin('psql'), ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { cwd: projectRoot, env: pgEnvironment(database), stdio: ['pipe', 'pipe', 'pipe'] });
  child.__label = 'capacity connection observer';
  children.push(child);
  let output = '';
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-16_000); });
  child.stderr.on('data', () => {});
  child.stdin.end(input);
  try {
    await awaitOwnedChild(child, signal, 2_000);
    const result = JSON.parse(output.trim());
    result.processResources = await observeCapacityProcesses(result.backendPids);
    delete result.backendPids;
    return result;
  }
  finally { const index = children.indexOf(child); if (index >= 0) children.splice(index, 1); }
}
async function observeCapacityProcesses(backendPids) {
  if (process.platform !== 'linux') {
    capacityResourceProfile.status = 'UNMEASURED_NON_LINUX';
    return { status: 'UNMEASURED_NON_LINUX' };
  }
  resourceUnits ??= ['CLK_TCK', 'PAGESIZE'].map(name => Number(spawnSync('getconf', [name], { env: baseEnv(), encoding: 'utf8', timeout: 1_000 }).stdout));
  if (!resourceUnits.every(value => Number.isFinite(value) && value > 0)) return { status: 'UNMEASURED_SYSTEM_UNITS' };
  const labels = new Map([[process.pid, 'load-generator']]);
  for (const child of children) if (child.pid && child.exitCode === null && child.signalCode === null) labels.set(child.pid, child.__label);
  for (const pid of backendPids) if (Number.isSafeInteger(pid) && pid > 0) labels.set(pid, 'postgres-backend');
  let postmaster;
  const postgresPids = new Set();
  if (createdCluster) {
    try {
      postmaster = Number((await readFile(join(clusterPath, 'postmaster.pid'), 'utf8')).split('\n')[0]);
      assert(Number.isSafeInteger(postmaster) && postmaster > 0, 'Invalid owned postmaster PID.');
      const descendants = (await readFile(`/proc/${postmaster}/task/${postmaster}/children`, 'utf8')).trim().split(/\s+/).map(Number).filter(pid => Number.isSafeInteger(pid) && pid > 0);
      labels.set(postmaster, 'owned-postgres-postmaster');
      postgresPids.add(postmaster);
      for (const pid of descendants) { labels.set(pid, 'owned-postgres-process'); postgresPids.add(pid); }
    } catch { postmaster = undefined; }
  }
  const processes = [];
  for (const [pid, label] of labels) {
    try {
      const text = await readFile(`/proc/${pid}/stat`, 'utf8');
      const fields = text.slice(text.lastIndexOf(')') + 2).trim().split(/\s+/);
      const cpuSeconds = (Number(fields[11]) + Number(fields[12])) / resourceUnits[0];
      const reapedChildCpuSeconds = (Number(fields[13]) + Number(fields[14])) / resourceUnits[0];
      const rssBytes = Number(fields[21]) * resourceUnits[1];
      if ([cpuSeconds, reapedChildCpuSeconds, rssBytes].every(Number.isFinite)) processes.push({ pid, label, cpuSeconds, reapedChildCpuSeconds, rssBytes });
    } catch { /* Short-lived owned workers/backends can exit between samples. */ }
  }
  capacityResourceProfile.samples += 1;
  capacityResourceProfile.status = 'MEASURED_LINUX_PROC_SAMPLES';
  capacityResourceProfile.peakProcessRssBytes = Math.max(capacityResourceProfile.peakProcessRssBytes, ...processes.map(item => item.rssBytes));
  capacityResourceProfile.peakSumProcessRssBytes = Math.max(capacityResourceProfile.peakSumProcessRssBytes, processes.reduce((sum, item) => sum + item.rssBytes, 0));
  if (postmaster && processes.some(item => item.pid === postmaster)) {
    const seconds = processes.filter(item => postgresPids.has(item.pid)).reduce((sum, item) => sum + item.cpuSeconds + (item.pid === postmaster ? item.reapedChildCpuSeconds : 0), 0);
    const at = performance.now();
    if (previousPostgresCpu?.postmaster === postmaster && seconds >= previousPostgresCpu.seconds) {
      const delta = seconds - previousPostgresCpu.seconds;
      capacityResourceProfile.postgresCpuSecondsObserved += delta;
      capacityResourceProfile.peakPostgresCpuPercentOneCore = Math.max(capacityResourceProfile.peakPostgresCpuPercentOneCore, delta * 100_000 / Math.max(1, at - previousPostgresCpu.at));
    }
    previousPostgresCpu = { postmaster, seconds, at };
  }
  return { status: 'MEASURED_LINUX_PROC_SAMPLES', processes };
}
function cleanup() {
  cleanupPromise ??= cleanupOwnedResources();
  return cleanupPromise;
}
function dropOwnedDatabase(name) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { sql(`drop database if exists ${quoteIdentifier(name)} with (force);`, 'postgres', true); return true; }
    catch { /* Retry only this exact owned target once. */ }
  }
  process.exitCode = 1;
  console.error(`Cleanup could not drop the owned database ${name}; inspect this exact target before reuse.`);
  return false;
}
async function cleanupOwnedResources() {
  await stopChildren();
  if (createdCluster) {
    const status = spawnSync(pgBin('pg_ctl'), ['-D', clusterPath, 'status'], { env: pgEnvironment('postgres'), encoding: 'utf8' });
    if (status.status === 3) {
      try {
        rmSync(clusterPath, { recursive: true, force: true });
        createdCluster = false;
        createdDatabase = false;
        createdRestoreDatabase = false;
      } catch { process.exitCode = 1; console.error('The stopped owned cluster could not be removed; its temporary files were retained.'); return; }
    }
  }
  if (createdRestoreDatabase && dropOwnedDatabase(restoreDatabase)) createdRestoreDatabase = false;
  if (createdDatabase && dropOwnedDatabase(database)) createdDatabase = false;
  if (createdCluster) {
    try {
      const status = spawnSync(pgBin('pg_ctl'), ['-D', clusterPath, 'status'], { env: pgEnvironment('postgres'), encoding: 'utf8' });
      if (status.status !== 3) clusterCommand('pg_ctl', ['-w', '-D', clusterPath, '-m', 'immediate', 'stop'], 'postgres', true);
      createdCluster = false;
    } catch { process.exitCode = 1; console.error(`Cleanup failed for the owned PostgreSQL cluster; temporary files retained at ${clusterPath}.`); }
  }
}
function removeTemporaryFiles() {
  if (!createdCluster) try { rmSync(tempHome, { recursive: true, force: true }); } catch { /* owned temporary directory */ }
}
async function waitFor(url, headers = {}, timeoutMs = 30_000, signal) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not ready';
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(1_000)]) : AbortSignal.timeout(1_000) });
      if (response.ok) return response;
      lastError = `HTTP ${response.status}`;
    } catch (error) { lastError = error instanceof Error ? error.message : 'request failed'; }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  signal?.throwIfAborted();
  throw new Error(`Timed out waiting for ${url} (${lastError}).`);
}
async function jsonRequest(url, options = {}) {
  const headers = { accept: 'application/json', ...(options.json === undefined ? {} : { 'content-type': 'application/json' }), ...(options.headers || {}) };
  const response = await fetch(url, { method: options.method || 'GET', headers, signal: options.signal ?? AbortSignal.timeout(30_000), body: options.json === undefined ? undefined : JSON.stringify(options.json) });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new Error(`Expected JSON from ${url}, received HTTP ${response.status}.`); }
  return { response, body };
}
function dataOf(result, label) { assert(result.body?.ok === true, `${label} returned HTTP ${result.response.status} (${typeof result.body?.error?.code === 'string' ? result.body.error.code : 'INVALID_RESPONSE'}).`); return result.body.data; }
function createServiceToken(secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role: 'service_role', exp: Math.floor(Date.now() / 1000) + 3_600 })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}
function createFixtureSql() {
  const users = fixtureUsers.map(user => `('${user.userId}'::uuid,${quoteLiteral(user.email)})`).join(',');
  const sessions = fixtureUsers.map(user => `('${user.sessionId}'::uuid,'${user.userId}'::uuid,clock_timestamp()+interval '1 hour')`).join(',');
  return `create schema auth; create table auth.users(id uuid primary key,email text not null unique); create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz not null); insert into auth.users(id,email) values ${users}; insert into auth.sessions(id,user_id,not_after) values ${sessions};`;
}

async function main() {
  assert(nodeMajor === 24, 'Use Node.js 24 for the HTTP rehearsal.');
  assert(capacityArguments.length <= 1 && [...args].every(value => value === '--hold' || value === '--restart-drill' || /^--capacity-seconds=[1-9]\d{0,3}$/.test(value)), 'Usage: node scripts/verify-roadmap-http.mjs [--hold] [--restart-drill] [--capacity-seconds=1..1800]');
  assert(capacitySeconds === null || (Number.isInteger(capacitySeconds) && capacitySeconds >= 1 && capacitySeconds <= 1800), 'Capacity duration must be 1..1800 seconds.');
  assert(capacitySeconds !== 1800 || restartDrill, 'The 30-minute capacity component run requires --restart-drill for its isolated database.');
  assert(/^\d{1,5}$/.test(pgPort) && Number(pgPort) >= 1 && Number(pgPort) <= 65535, 'AMBASSADORS_HTTP_PGPORT must be a numeric loopback PostgreSQL port.');
  assert(existsSync(postgrestBin), `BLOCKED: PostgREST is unavailable at ${postgrestBin}; no binary was installed by this rehearsal.`);
  mkdirSync(tempHome, { recursive: true, mode: 0o700 });
  const postgrestVersion = spawnSync(postgrestBin, ['--version'], { cwd: projectRoot, env: baseEnv(), encoding: 'utf8' });
  assert(postgrestVersion.status === 0, 'BLOCKED: PostgREST executable could not run; no binary was installed by this rehearsal.');
  if (restartDrill) verifyRestartTools();
  assert(existsSync(join(projectRoot, '.next', 'BUILD_ID')), 'BLOCKED: current .next production build is missing. Run npm run build first.');
  const buildEvidence = assertBuildEvidence(projectRoot);
  if (restartDrill) await createOwnedCluster();
  const [postgrestPort, proxyPort, appPort] = await Promise.all([freePort(), freePort(), freePort()]);
  ports.postgrest = postgrestPort; ports.proxy = proxyPort; ports.app = appPort;
  const origin = `http://127.0.0.1:${appPort}`;
  const postgrestOrigin = `http://127.0.0.1:${postgrestPort}`;
  const proxyOrigin = `http://127.0.0.1:${proxyPort}`;
  const jwtSecret = randomBytes(32).toString('base64url');
  const serviceToken = createServiceToken(jwtSecret);
  const sessionSecret = randomBytes(48).toString('hex');
  const zapierToken = randomBytes(48).toString('hex');
  const agentToken = randomBytes(48).toString('hex');
  const exists = sql(`select exists(select 1 from pg_database where datname=${quoteLiteral(database)});`, 'postgres') === 't';
  assert(!exists, 'Refusing to use an existing database name.');
  assert(sql("select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role');", 'postgres') === 't', 'Prepare the isolated fixture database roles before running the rehearsal.');
  sql(`create database ${quoteIdentifier(database)};`, 'postgres');
  createdDatabase = true;
  console.log(JSON.stringify({ rehearsalOwnedDatabase: database, temporaryDirectory: tempHome }));
  const postgresVersion = sql('show server_version;', 'postgres');

  // Each managed migration is installed in its own explicit transaction.
  sql(`begin; ${createFixtureSql()} commit;`);
  const migrations = (await readdir(migrationDir)).filter(name => name.endsWith('.sql')).sort();
  for (const name of migrations) sql(`begin;\n${await readFile(join(migrationDir, name), 'utf8')}\ncommit;`);
  sql(await readFile(join(projectRoot, 'scripts', 'seed.sql'), 'utf8'));
  const skincareSeed = await readFile(join(projectRoot, 'scripts', 'seed-skincare.sql'), 'utf8');
  assert(createdDatabase && skincareSeed.includes("current_database()<>'ambassadors_skincare_demo'") && skincareSeed.includes('inet_server_port() is distinct from 54329'), 'The Dew Edit fixture ownership guard changed.');
  sql(skincareSeed.replace("current_database()<>'ambassadors_skincare_demo'", `current_database()<>${quoteLiteral(database)}`).replace('inet_server_port() is distinct from 54329', `inet_server_port() is distinct from ${Number(pgPort)}`));
  const baseline = JSON.parse(sql(`select jsonb_build_object('orders',(select count(*) from public.orders),'consents',(select count(*) from public.demo_consents),'inventoryFingerprint',md5(coalesce((select string_agg(id||':'||qty::text,'|' order by id) from public.inventory),'')));`));

  const sharedEnv = baseEnv({
    NODE_ENV: 'production', __NEXT_PROCESSED_ENV: 'true', NEXT_TELEMETRY_DISABLED: '1', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_APP_ORIGIN: origin,
    AMBASSADORS_SESSION_SECRET: sessionSecret, SUPABASE_URL: proxyOrigin, SUPABASE_SERVICE_ROLE_KEY: serviceToken,
    AMBASSADORS_ZAPIER_TOKEN: zapierToken, AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED: 'true',
    AMBASSADORS_AGENT_TOKEN: agentToken, AMBASSADORS_AGENT_CUSTOMER_ID: 'maya', AMBASSADORS_AGENT_ALLOW_PURCHASES: 'false', AMBASSADORS_AGENT_EXPIRES_AT: new Date(Date.now() + 60 * 60_000).toISOString(),
    AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED: 'false', AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED: 'false', AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED: 'false', AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED: 'false',
    AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'false', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'false', AMBASSADORS_SMS_NOTIFICATIONS_ENABLED: 'false',
    AMBASSADORS_HOSTED_PILOT_ENABLED: 'false', AMBASSADORS_HOSTED_TELEGRAM_ENABLED: 'false', AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: 'false', AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED: 'false', AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED: 'false', AMBASSADORS_RECOVERY_OFFERS_ENABLED: 'false', AMBASSADORS_CUSTOMER_REPLIES_ENABLED: 'false', AMBASSADORS_OPERATOR_REPLIES_ENABLED: 'false', AMBASSADORS_LOCAL_COORDINATOR_ENABLED: 'false',
    AMBASSADORS_DEMO_SCENARIO: 'skincare', AMBASSADORS_POSTGREST_PORT: String(postgrestPort), AMBASSADORS_PROXY_PORT: String(proxyPort),
    OPENAI_API_KEY: '', TELEGRAM_BOT_TOKEN: '', TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', RESEND_API_KEY: '',
  });
  const liveProviderFlagsEnabled = Object.entries(sharedEnv).filter(([name, value]) => name.endsWith('_ENABLED') && !name.startsWith('AMBASSADORS_ZAPIER_') && value === 'true').map(([name]) => name);
  const liveProviderTransportConfigured = liveProviderFlagsEnabled.length > 0 || ['OPENAI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'RESEND_API_KEY'].some(name => Boolean(sharedEnv[name]));
  assert(!liveProviderTransportConfigured, 'Live providers must remain disabled for the HTTP rehearsal.');
  const postgrestEnv = baseEnv({ ...sharedEnv, PGRST_DB_URI: `postgresql://${pgUser}@127.0.0.1:${pgPort}/${database}`, PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: jwtSecret, PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_PORT: String(postgrestPort), PGRST_DB_POOL: '5' });
  launch(postgrestBin, [], postgrestEnv, 'postgrest');
  await waitFor(`${postgrestOrigin}/organizations?select=id`, { authorization: `Bearer ${serviceToken}` });
  collectPostgrestDiagnostics(launch(process.execPath, ['scripts/local-postgrest-proxy.mjs'], {
    ...sharedEnv,
    // The owned rehearsal proxy is the only process allowed to receive this
    // test-only flag; the application environment remains provider-free.
    AMBASSADORS_POSTGREST_DIAGNOSTICS: 'true',
  }, 'proxy'));
  await waitFor(`${proxyOrigin}/rest/v1/organizations?select=id`, { authorization: `Bearer ${serviceToken}` });
  launch(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(appPort)], sharedEnv, 'next');
  await waitFor(`${origin}/api/health`);

  const event = { eventId: `roadmap-http-${database}`, kind: 'order.completed', externalOrderId: `mock-${database}`, customerId: 'maya', productId: 'dew-lip-drop', quantity: 1, paidTotalCents: 2400, currency: 'USD', occurredAt: new Date(Date.now() - 60_000).toISOString() };
  const integrationHeaders = { authorization: `Bearer ${zapierToken}` };
  const firstOrder = await jsonRequest(`${origin}/api/integrations/mock/order-events`, { method: 'POST', headers: integrationHeaders, json: event });
  const afterFirstEvent = JSON.parse(sql(`select jsonb_build_object('count',(select count(*) from ambassadors_local_merchant.events where org_id='northline' and event_id=${quoteLiteral(event.eventId)}),'eventIds',(select coalesce(jsonb_agg(event_id order by event_id),'[]'::jsonb) from ambassadors_local_merchant.events where org_id='northline'));`));
  const secondOrder = await jsonRequest(`${origin}/api/integrations/mock/order-events`, { method: 'POST', headers: integrationHeaders, json: event });
  assert(firstOrder.response.status === 200 && secondOrder.response.status === 200, 'The mock order event endpoint did not accept both replay requests.');
  const firstReceipt = dataOf(firstOrder, 'first mock order event');
  const secondReceipt = dataOf(secondOrder, 'second mock order event');
  assert(firstReceipt.status === 'recorded', 'The first mock event was not recorded.');
  assert(afterFirstEvent.count === 1, `The first mock event was not visible in the disposable database: ${JSON.stringify(afterFirstEvent)}`);
  // Exact idempotent replay returns the originally persisted `recorded` receipt;
  // a distinct event id for the same external order is the separate duplicate_order case.
  assert(secondReceipt.status === 'recorded', `The exact mock replay did not return the persisted recorded receipt: ${JSON.stringify(secondReceipt)}`);
  assert(firstReceipt.purchaseFactId === secondReceipt.purchaseFactId, 'The exact mock replay created different purchase facts.');
  assert(JSON.stringify(firstReceipt.notificationIds) === JSON.stringify(secondReceipt.notificationIds), 'The exact mock replay changed notification ids.');
  const afterEvent = JSON.parse(sql(`select jsonb_build_object('orders',(select count(*) from public.orders),'consents',(select count(*) from public.demo_consents),'inventoryFingerprint',md5(coalesce((select string_agg(id||':'||qty::text,'|' order by id) from public.inventory),'')));`));
  const eventState = JSON.parse(sql(`select jsonb_build_object('facts',(select count(*) from ambassadors_local_merchant.facts where org_id='northline'),'events',(select count(*) from ambassadors_local_merchant.events where org_id='northline'),'notifications',(select count(*) from ambassadors_local_merchant.notifications where org_id='northline'),'skipped',(select count(*) from ambassadors_local_merchant.notifications where org_id='northline' and state='skipped'),'accepted',(select count(*) from ambassadors_local_merchant.notifications where org_id='northline' and state='accepted'),'smsOutbox',(select count(*) from ambassadors_sms_private.outbox where org_id='northline'));`));
  assert(JSON.stringify(afterEvent) === JSON.stringify(baseline), 'The mock event changed orders, consents, or inventory.');
  assert(eventState.facts === 1 && eventState.events === 1 && eventState.notifications === 2 && eventState.skipped === 2 && eventState.accepted === 0 && eventState.smsOutbox === 0, 'The mock event state did not show one fact, one event, two skipped notifications, zero accepted, and zero SMS outbox rows.');

  const unauthorizedCustomers = await jsonRequest(`${origin}/api/v1/customers/page?limit=2`);
  assert(unauthorizedCustomers.response.status === 403 && unauthorizedCustomers.body?.error?.code === 'UNAUTHORIZED', 'Unauthenticated staff page access was not rejected.');
  const sessionResult = await jsonRequest(`${origin}/api/v1/demo/session`, { method: 'POST', headers: { origin, host: `127.0.0.1:${appPort}` }, json: { persona: 'operator_demo' } });
  assert(sessionResult.response.status === 200, 'The local operator fixture session could not be created.');
  const setCookie = sessionResult.response.headers.get('set-cookie');
  const cookie = setCookie?.split(';', 1)[0];
  assert(cookie?.startsWith('ambassadors_demo_session='), 'The local operator fixture did not return its session cookie.');
  const staffHeaders = { cookie };
  const firstPage = await jsonRequest(`${origin}/api/v1/customers/page?limit=2`, { headers: staffHeaders });
  const firstPageData = dataOf(firstPage, 'first customer page');
  assert(firstPage.response.status === 200 && firstPageData.total === 12 && firstPageData.items.length === 2 && firstPageData.nextCursor, 'The Dew Edit customer page did not return the expected count and cursor.');
  const secondPage = await jsonRequest(`${origin}/api/v1/customers/page?limit=2&cursor=${encodeURIComponent(firstPageData.nextCursor)}`, { headers: staffHeaders });
  const secondPageData = dataOf(secondPage, 'second customer page');
  assert(secondPage.response.status === 200 && secondPageData.total === 12 && secondPageData.items.length === 2 && secondPageData.nextCursor, 'The Dew Edit customer cursor did not advance.');
  const allCustomerIds = [...firstPageData.items, ...secondPageData.items].map(item => item.id);
  let remainingCursor = secondPageData.nextCursor;
  while (remainingCursor) {
    assert(allCustomerIds.length < 12, 'The customer cursor did not terminate.');
    const next = dataOf(await jsonRequest(`${origin}/api/v1/customers/page?limit=2&cursor=${encodeURIComponent(remainingCursor)}`, { headers: staffHeaders }), 'Dew Edit customer traversal');
    allCustomerIds.push(...next.items.map(item => item.id));
    remainingCursor = next.nextCursor;
  }
  assert(allCustomerIds.length === 12 && new Set(allCustomerIds).size === 12, 'The customer cursor pages repeated or omitted a Dew Edit profile.');
  const casesPage = await jsonRequest(`${origin}/api/v1/cases/page?limit=2`, { headers: staffHeaders });
  const playbooksPage = await jsonRequest(`${origin}/api/v1/playbooks/page?limit=2`, { headers: staffHeaders });
  const casesData = dataOf(casesPage, 'staff cases page');
  const playbooksData = dataOf(playbooksPage, 'staff playbooks page');
  assert(casesData.total === 0, 'The seeded cases page was not empty.');
  assert(playbooksData.total === 0, 'The seeded playbooks page was not empty.');
  const operations = await verifyOperationsHttp({ origin, jsonRequest, dataOf, staffHeaders, sql, quoteLiteral, agentToken, ownedDatabase: database, postgresPort: Number(pgPort), sharedEnv, launch, freePort, waitFor });
  operations.teamAccess = await verifyTeamAccessHttp({ sql, quoteLiteral, sharedEnv, launch, freePort, waitFor, jsonRequest, dataOf, jwtSecret, proxyOrigin, ownedDatabase: database, postgresPort: Number(pgPort) });
  let capacity = null;
  let capacitySessionIssues = 0;
  if (capacitySeconds !== null) {
    const staffSessions = [];
    const seenCookies = new Set();
    for (let attempt = 0; staffSessions.length < 100 && attempt < 300; attempt += 1) {
      const actor = staffSessions.length % 2 ? 'manager_demo' : 'operator_demo';
      const session = await jsonRequest(`${origin}/api/v1/demo/session`, { method: 'POST', headers: { origin }, json: { persona: actor } });
      const principal = dataOf(session, 'capacity staff session');
      capacitySessionIssues += 1;
      const cookie = session.response.headers.get('set-cookie')?.split(';', 1)[0];
      assert(principal.actorId === actor && cookie?.startsWith('ambassadors_demo_session='), 'A capacity staff session could not be verified.');
      if (!seenCookies.has(cookie)) { seenCookies.add(cookie); staffSessions.push({ actor, cookie }); }
      else await new Promise(resolve => setTimeout(resolve, 2));
    }
    assert(staffSessions.length === 100, 'The capacity workload did not obtain 100 distinct signed staff sessions.');
    const runWorker = async (batchId, maximum, signal) => {
      assert(createdDatabase && !stopRequested, 'The capacity worker requires its newly owned database.');
      const worker = spawn(process.execPath, ['scripts/campaign-batch-worker.mjs', batchId], { cwd: projectRoot, env: baseEnv({
        PGHOST: '127.0.0.1', PGPORT: pgPort, PGUSER: pgUser, PGDATABASE: database,
        SUPABASE_URL: proxyOrigin, AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
        AMBASSADORS_CAMPAIGN_FAKE_TRANSPORT: 'true', AMBASSADORS_CAMPAIGN_REHEARSAL_DATABASE: database,
        AMBASSADORS_CAMPAIGN_WORKER_MAX: String(maximum),
      }), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      worker.__ownedProcessGroup = true;
      worker.__label = 'capacity campaign worker';
      // Worker stderr is deliberately discarded. Failure reports retain only
      // bounded progress/count evidence, never command output or identifiers.
      worker.__stderr = () => '';
      children.push(worker);
      worker.once('error', error => { worker.__spawnError = error; });
      worker.stdout?.setEncoding('utf8');
      let stdoutBuffer = '';
      let latestWorkerProgress = null;
      worker.stdout?.on('data', chunk => {
        stdoutBuffer = `${stdoutBuffer}${chunk}`.slice(-2_000);
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
          try {
            const value = JSON.parse(line);
            if (Number.isSafeInteger(value?.processed) && value.processed >= 0 && value.processed <= 10_000) latestWorkerProgress = value.processed;
          } catch {}
        }
      });
      worker.stderr?.on('data', () => {});
      const countsSql = `select jsonb_build_object('admitted',count(*),'accepted',count(*) filter(where state='accepted'),'queued',count(*) filter(where state='queued'),'running',count(*) filter(where state='running'),'attention',count(*) filter(where state='needs_attention'),'distinctReceipts',count(distinct provider_receipt_id)) from ambassadors_local_campaign_batches.recipients where batch_id=${quoteLiteral(batchId)}::uuid;`;
      try {
        await awaitOwnedChild(worker, signal, 20 * 60_000);
      } catch {
        let counts = null;
        try {
          const parsed = JSON.parse(sql(countsSql));
          const fields = ['admitted', 'accepted', 'queued', 'running', 'attention', 'distinctReceipts'];
          if (fields.every(field => Number.isSafeInteger(parsed?.[field]) && parsed[field] >= 0)) {
            counts = Object.fromEntries(fields.map(field => [field, parsed[field]]));
          }
        } catch {}
        const failure = new Error('The capacity campaign worker failed before its target.');
        failure.capacityFailure = {
          phase: maximum === 5_000 ? 'checkpoint_worker' : 'drain_worker',
          target: maximum,
          latestWorkerProgress,
          counts,
        };
        throw failure;
      }
    };
    const restartDatabase = async signal => {
      assert(restartDrill && createdCluster && createdDatabase, 'Capacity may only restart its own isolated cluster.');
      const fingerprintSql = `select jsonb_build_object('customers',(select count(*) from public.customers),'orders',(select count(*) from public.orders),'events',(select count(*) from public.agent_events),'recipients',(select count(*) from ambassadors_local_campaign_batches.recipients),'accepted',(select count(*) from ambassadors_local_campaign_batches.recipients where state='accepted'),'playbookState',${playbookStateSql},'teamAccessState',${teamAccessStateSql});`;
      const before = sql(fingerprintSql);
      const started = Date.now();
      const startedAt = new Date(started).toISOString();
      const stop = launch(pgBin('pg_ctl'), ['-w', '-D', clusterPath, '-m', 'immediate', 'stop'], pgEnvironment('postgres'), 'capacity database stop');
      await awaitOwnedChild(stop, signal);
      const start = launch(pgBin('pg_ctl'), ['-w', '-D', clusterPath, '-l', join(tempHome, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${pgPort} -k ${tempHome}`, 'start'], pgEnvironment('postgres'), 'capacity database restart');
      await awaitOwnedChild(start, signal);
      await waitFor(`${postgrestOrigin}/organizations?select=id`, { authorization: `Bearer ${serviceToken}` }, 30_000, signal);
      assert(sql(fingerprintSql) === before, 'Capacity restart changed persisted fixture counts.');
      const recovered = await jsonRequest(`${origin}/api/v1/customers/page?limit=1`, { headers: staffHeaders, signal });
      assert(dataOf(recovered, 'capacity recovered staff API').total === 10012, 'The capacity staff API did not recover its complete customer count.');
      const finished = Date.now();
      return { apiRecovered: true, recoveryMs: finished - started, startedAt, finishedAt: new Date(finished).toISOString(), mode: 'immediate', realMoney: false, liveDelivery: false };
    };
    const controller = new AbortController();
    activeCapacityController = controller;
    const deadline = setTimeout(() => controller.abort(), (capacitySeconds + 60) * 1000);
    try {
      activeCapacityRun = runRoadmapCapacityHttp({ origin, sql, ownedDatabase: database, staffSessions,
        fixtureProvenance: { sourceHash: buildEvidence.trackedFilesSha256, sourceCommit: buildEvidence.sourceCommit, migrationVersion: migrations.at(-1) },
        durationMs: capacitySeconds * 1000, signal: controller.signal,
        resourceProfile: capacityResourceProfile,
        observeConnections: ({ signal }) => observeOwnedConnections(signal),
        ...(capacitySeconds === 1800 ? { runAdjoin: ({ signal }) => verifyCapacityOperations({ origin, jsonRequest, dataOf, sql, quoteLiteral, staffSessions, runWorker, restartDatabase, signal }) } : {}),
      });
      capacity = await activeCapacityRun;
      await new Promise(resolve => setImmediate(resolve));
      capacity.databaseTransportErrors = postgrestDiagnostics.flush();
      mkdirSync(join(projectRoot, 'output', 'release'), { recursive: true });
      const capacityArchive = join(projectRoot, 'output', 'release', 'capacity-http');
      mkdirSync(capacityArchive, { recursive: true });
      writeFileSync(join(capacityArchive, `${database}.json`), `${JSON.stringify(capacity, null, 2)}\n`, { mode: 0o600 });
      writeFileSync(join(projectRoot, 'output', 'release', 'capacity-http.json'), `${JSON.stringify(capacity, null, 2)}\n`, { mode: 0o600 });
      assert(!capacity.failure && capacity.status !== 'CANCELLED', 'The capacity workload failed; see retained capacity-http.json.');
      if (capacitySeconds < 1800) assert(capacity.requests.total > 0 && capacity.requests.errors === 0, 'The capacity HTTP smoke had unexpected failures; see retained report.');
      if (capacitySeconds === 1800) {
        assert(capacity.gates.steadyThirtyMinutes === 'MEASURED_DURATION_ONLY', 'The full HTTP component run did not sustain the required 30-minute steady duration.');
        for (const key of ['searchDetailLatency', 'unexpectedErrorRate']) assert(capacity.gates[key] === 'PASS', `Capacity ${key} missed its target; see retained report.`);
        assert(capacity.adjoin.status === 'MEASURED' && capacity.restart.status === 'MEASURED', 'The full HTTP component run did not verify its transactional and restart proof.');
        assert(capacity.activeClients.peak === 100 && capacity.burst.roundsCompleted === 2 && capacity.burst.windows.every(window => window.completed && window.observedMs >= 60_000), 'The full HTTP component run missed its sustained burst target.');
        assert(capacity.gates.databaseConnections === 'MEASURED' && capacity.gates.osResourceProfile === 'MEASURED_LINUX_PROC_SAMPLES', 'The full HTTP component run requires measured owned-database connections and Linux process resource samples.');
      }
    } finally { clearTimeout(deadline); controller.abort(); activeCapacityController = undefined; activeCapacityRun = undefined; }
  }
  const smsOutboxRows = Number(sql('select count(*) from ambassadors_sms_private.outbox;'));
  assert(smsOutboxRows === 0, 'The operations rehearsal unexpectedly admitted SMS work.');

  let recoveryDrill = null;
  if (restartDrill) {
    const recoveredAt = Date.now();
    const fingerprintSql = `select jsonb_build_object('customers',(select count(*) from public.customers),'orders',(select count(*) from public.orders),'events',(select count(*) from public.agent_events),'merchantFacts',(select count(*) from ambassadors_local_merchant.facts),'merchantEvents',(select count(*) from ambassadors_local_merchant.events),'merchantNotifications',(select count(*) from ambassadors_local_merchant.notifications),'smsOutbox',(select count(*) from ambassadors_sms_private.outbox),'playbookState',${playbookStateSql},'teamAccessState',${teamAccessStateSql});`;
    const beforeRestart = sql(fingerprintSql);
    clusterCommand('pg_ctl', ['-w', '-D', clusterPath, '-m', 'immediate', 'stop']);
    startCluster();
    await waitFor(`${postgrestOrigin}/organizations?select=id`, { authorization: `Bearer ${serviceToken}` });
    assert(sql(fingerprintSql) === beforeRestart, 'The owned database restart changed persisted fixture facts.');
    const recoveredPage = await jsonRequest(`${origin}/api/v1/customers/page?limit=2`, { headers: staffHeaders });
    assert(recoveredPage.response.status === 200 && dataOf(recoveredPage, 'recovered customer page').total === (capacity ? 10012 : 12), 'The staff API did not recover after the owned database restart.');
    const recoveredOrder = await jsonRequest(`${origin}/api/integrations/mock/order-events`, { method: 'POST', headers: integrationHeaders, json: event });
    assert(JSON.stringify(dataOf(recoveredOrder, 'recovered mock replay')) === JSON.stringify(firstReceipt), 'A restart changed the idempotent mock-order receipt.');
    const restartRecoveryMs = Date.now() - recoveredAt;

    const backupFile = join(tempHome, 'fictional-backup.dump');
    clusterCommand('pg_dump', ['--format=custom', '--no-owner', '--file', backupFile], database);
    assert(sql(`select exists(select 1 from pg_database where datname=${quoteLiteral(restoreDatabase)});`, 'postgres') === 'f', 'Refusing to overwrite an existing restore database.');
    sql(`create database ${quoteIdentifier(restoreDatabase)};`, 'postgres');
    createdRestoreDatabase = true;
    const restoreAt = Date.now();
    clusterCommand('pg_restore', ['--exit-on-error', '--no-owner', '--dbname', restoreDatabase, backupFile], restoreDatabase);
    assert(sql(fingerprintSql, restoreDatabase) === sql(fingerprintSql), 'The fictional backup restore changed persisted fixture counts.');
    const originalReceipt = sql(`select result_json::text from ambassadors_local_merchant.events where event_id=${quoteLiteral(event.eventId)};`);
    assert(sql(`select result_json::text from ambassadors_local_merchant.events where event_id=${quoteLiteral(event.eventId)};`, restoreDatabase) === originalReceipt, 'The fictional restore changed the idempotency receipt.');
    recoveryDrill = { isolatedCluster: true, postgresPort: Number(pgPort), restartMode: 'immediate', restartRecoveryMs, apiRecovered: true, exactMockReplayPreserved: true, backupFormat: 'custom', restoredIntoSeparateOwnedDatabase: true, restoreMs: Date.now() - restoreAt, fixtureCountsAndReceiptPreserved: true, hostedRecoveryClaim: false };
  }

  assertBuildEvidence(projectRoot, buildEvidence.buildId);
  const report = {
    status: 'PASS_PROVIDER_FREE_HTTP_REHEARSAL', scenario: 'dew-edit-skincare', database, postgresVersion, postgrest: String(postgrestVersion.stdout).trim(), ports, builtNext: true,
    sourceCommit: buildEvidence.sourceCommit, sourceEvidence: buildEvidence,
    buildId: buildEvidence.buildId,
    authFixture: { databaseUsers: Number(sql('select count(*) from auth.users;')), databaseSessionRows: Number(sql('select count(*) from auth.sessions;')), localPersonaSessionsCreated: 4 + capacitySessionIssues + (capacitySeconds === 1800 ? 1 : 0), distinctCapacityStaffSessions: capacity ? 100 : 0, sessionNotAfter: 'future fixture timestamps' },
    mockOrderReplay: { first: firstReceipt.status, second: secondReceipt.status, onePurchaseFact: true, samePurchaseFactId: true, exactReplayIsIdempotent: true },
    databaseInvariants: { baseline, afterEvent, eventState },
    pagedStaffApis: { unauthorizedStatus: unauthorizedCustomers.response.status, customers: { firstCount: firstPageData.items.length, secondCount: secondPageData.items.length, total: firstPageData.total, cursorAdvanced: true }, casesTotal: casesData.total, playbooksTotal: playbooksData.total },
    providerProof: { mockCapabilitiesEnabled: sharedEnv.AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED === 'true' ? ['zapier_order_events'] : [], liveProviderFlagsEnabled, liveProviderTransportConfigured, smsOutboxRows, liveOutboundCallsIndependentlyInstrumented: false, note: 'The mock Zapier boundary uses a random local token. Live SMS, Telegram and model flags/credentials are disabled in the sanitized child environment; this is configuration/outbox evidence, not an independent network-call counter.' },
    recoveryDrill,
    operations,
    capacity,
  };
  mkdirSync(join(projectRoot, 'output', 'release'), { recursive: true });
  writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ ...report, artifactPath }, null, 2));
  if (args.has('--hold')) {
    console.log(`HTTP rehearsal server is ready at ${origin}; send SIGINT/SIGTERM to clean up the owned database and processes.`);
    await new Promise(resolve => { releaseHold = resolve; });
  }
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => {
  if (stopRequested) return;
  stopRequested = true;
  const held = Boolean(releaseHold);
  releaseHold?.();
  activeCapacityController?.abort();
  void Promise.resolve(activeCapacityRun).catch(() => {}).then(() => cleanup()).then(() => {
    removeTemporaryFiles();
    process.exit(process.exitCode || (held ? 0 : code));
  }).catch(() => { process.exit(1); });
});

try { await main(); }
catch (error) { if (!stopRequested) { console.error(error instanceof Error ? error.message : 'Roadmap HTTP rehearsal failed.'); process.exitCode = 1; } }
finally {
  await cleanup();
  removeTemporaryFiles();
}
