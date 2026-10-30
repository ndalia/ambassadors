// Owns one absent disposable loopback database; never reads application secrets.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_worker_observations_test';
const baseline = '26164021e9ae59b78d63dd01ad4e3d09e2905def';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const directory = mkdtempSync(`${tmpdir()}/ambassadors-worker-observations-`);
const empty = `${directory}/empty`;
writeFileSync(empty, '', { mode: 0o600 });
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: empty, PGSERVICEFILE: empty };
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const json = value => `${q(JSON.stringify(value))}::jsonb`;
const id = n => `43000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const entry = (queue, sequence, outcome = 'idle', errorCode = null) => ({ queue, sequence, outcome, errorCode });
const last = entries => {
  if (!entries.length) return null;
  const { sequence, ...value } = entries.reduce((a, b) => a.sequence > b.sequence ? a : b);
  return value;
};
const heartbeat = (process, sequence, entries, stopped = false, counter = Math.max(0, ...entries.map(x => x.sequence)), dispatch = last(entries)) =>
  `public.ambassadors_local_worker_heartbeat_v2(${q(process)},${sequence},${stopped},${counter},${dispatch === null ? 'null' : json(dispatch)},${json(entries)})`;
function sql(input, target = database) {
  try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input, env: { ...env, PGDATABASE: target },
    encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch (error) { throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(-2000) || 'psql unavailable'}`); }
}
function denied(expression, reason = 'CONFLICT') {
  sql(`do $denied$ begin begin perform ${expression}; exception when raise_exception then if sqlerrm=${q(reason)} then return; else raise; end if; end; raise exception 'Expected rejection'; end $denied$;`);
}
function row(process) { return JSON.parse(sql(`select to_jsonb(p) from ambassadors_local_worker_health.processes p where id=${q(process)};`)); }
function health() { return JSON.parse(sql('select public.ambassadors_local_worker_health_v2();')); }
function business() {
  const tables = JSON.parse(sql("select jsonb_agg(format('%I.%I',schemaname,tablename) order by schemaname,tablename) from pg_tables where schemaname not in ('pg_catalog','information_schema','ambassadors_local_worker_health') and schemaname not like 'pg_%';"));
  return Object.fromEntries(tables.map(table => [table, sql(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) from ${table} t;`)]));
}
const install = body => sql(body.replaceAll("'ambassadors_demo_20261028'", q(database)));
let created = false;
let races = 0;
async function race(process, first, second, expected, rejectSecond = false) {
  const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let error = '';
  const barrier = new Promise((resolve, reject) => {
    child.stdout.on('data', data => { output += data; if (output.includes('LOCKED')) resolve(); });
    child.stderr.on('data', data => { error += data; });
    child.on('error', reject);
    child.on('exit', code => { if (!output.includes('LOCKED')) reject(new Error(`No heartbeat lock barrier: ${code} ${error}`)); });
  });
  const done = new Promise((resolve, reject) => child.on('exit', code => code === 0 ? resolve() : reject(new Error(error))));
  child.stdin.end(`begin;select ${first};select 'LOCKED';select pg_sleep(0.7);commit;`);
  await barrier;
  try { if (rejectSecond) denied(second); else sql(`select ${second};`); }
  finally { await done; }
  assert.equal(row(process).sequence, expected);
  races++;
}
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable DB must be absent.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role');", 'postgres'), 't');
  sql(`create database ${database};`, 'postgres'); created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  assert.equal(installers.filter(name => name === 'local-worker-health.sql').length, 1);
  const oldHealth = execFileSync('git', ['show', `${baseline}:scripts/local-worker-health.sql`], { cwd: root, encoding: 'utf8' });
  for (const name of installers) install(name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : name === 'local-worker-health.sql' ? oldHealth : readFileSync(`${root}/scripts/${name}`, 'utf8'));
  const legacyDispatch = { queue: 'purchase_workflow', outcome: 'error', errorCode: 'HTTP_ERROR' };
  const legacy = `public.ambassadors_local_worker_heartbeat(${q(id(1))},1,false,1,${json(legacyDispatch)})`;
  sql(`select ${legacy};`);
  const oldRow = row(id(1)); const before = business();
  const legacyHealth = JSON.parse(sql('select public.ambassadors_local_worker_health();'));
  const current = readFileSync(`${root}/scripts/local-worker-health.sql`, 'utf8');
  for (let round = 0; round < 2; round++) {
    install(current); assert.deepEqual(business(), before);
    const { dispatch_observations, ...upgraded } = row(id(1));
    assert.equal(dispatch_observations, null); assert.deepEqual(upgraded, oldRow);
    const { asOf, ...oldShape } = JSON.parse(sql('select public.ambassadors_local_worker_health();'));
    const { asOf: previousTime, ...previousShape } = legacyHealth;
    assert.deepEqual(oldShape, previousShape);
  }
  sql(`select ${legacy};`); assert.equal(row(id(1)).last_seen_at, oldRow.last_seen_at);
  assert.equal(health().selectedProcess.observationMode, 'legacy');
  assert.equal(health().selectedProcess.observations, null);
  denied(heartbeat(id(1), 2, []));
  sql(readFileSync(`${root}/tests/server/fixtures/worker-health-regression.sql`, 'utf8'));
  console.log('Pinned pre-C43 upgrade/reinstall preserves legacy rows, replay, health shape and all business tables.');

  const a = entry('purchase_transactional', 1, 'error', 'HTTP_ERROR');
  const b = entry('merchant_recommendation', 2);
  sql(`select ${heartbeat(id(2), 1, [])};`);
  assert.deepEqual(health().selectedProcess.observations, []);
  sql(`select ${heartbeat(id(2), 2, [b, a])};`);
  const completed = row(id(2));
  assert.deepEqual(completed.dispatch_observations.map(x => x.queue), ['merchant_recommendation', 'purchase_transactional']);
  assert.deepEqual(health().selectedProcess.observations.map(x => x.outcome), ['idle', 'error']);
  sql(`select ${heartbeat(id(2), 2, [a, b])};`);
  assert.deepEqual(row(id(2)), completed, 'Canonical exact replay does not refresh any timestamp.');
  sql(`select ${heartbeat(id(2), 3, [a, b])};`);
  const heartbeatOnly = row(id(2));
  assert.deepEqual(heartbeatOnly.dispatch_observations, completed.dispatch_observations);
  assert.equal(heartbeatOnly.dispatch_observed_at, completed.dispatch_observed_at);
  assert.notEqual(heartbeatOnly.last_seen_at, completed.last_seen_at);
  const c = entry('manual_experience', 3, 'processed');
  sql(`select ${heartbeat(id(2), 4, [a, b, c])};`);
  const progressed = row(id(2));
  assert.deepEqual(progressed.dispatch_observations.filter(x => x.queue !== 'manual_experience'), completed.dispatch_observations);
  denied(heartbeat(id(2), 5, [a, b]));
  denied(heartbeat(id(2), 5, [{ ...a, outcome: 'processed', errorCode: null }, b, c]));
  denied(heartbeat(id(2), 5, [a, b, c, entry('customer_reply', 2)]), 'INVALID_INPUT');
  denied(heartbeat(id(2), 5, [a, b, c, entry('customer_reply', 1)]), 'INVALID_INPUT');
  const retro = entry('recommendation_refresh', 2);
  const replaced = entry('merchant_recommendation', 4);
  denied(heartbeat(id(2), 5, [a, replaced, c, retro]));
  denied(heartbeat(id(2), 3, [a, b, c]));
  denied(heartbeat(id(2), 4, [a, b, entry('manual_experience', 4)]));
  denied(`public.ambassadors_local_worker_heartbeat(${q(id(2))},5,false,3,${json(last([a, b, c]))})`);
  const bad = [
    heartbeat(id(3), 1, [a, a]), heartbeat(id(3), 1, [a, { ...b, sequence: 1 }]),
    heartbeat(id(3), 1, [entry('unsupported', 1)]), heartbeat(id(3), 1, [entry('manual_experience', 0)]),
    heartbeat(id(3), 1, [entry('manual_experience', 1.5)], false, 2), heartbeat(id(3), 1, [entry('manual_experience', 9007199254740992)]),
    heartbeat(id(3), 1, [{ ...a, extra: 'private' }]), heartbeat(id(3), 1, [a], false, 2),
    heartbeat(id(3), 1, [a], false, 1, { queue: a.queue, outcome: 'idle', errorCode: null }),
    heartbeat(id(3), 1, [entry('manual_experience', 1, 'idle', 'HTTP_ERROR')]),
    heartbeat(id(3), 1, [entry('manual_experience', 1, 'error')]),
    heartbeat(id(3), 1, Array.from({ length: 10 }, (_, n) => entry('manual_experience', n + 1))),
    `public.ambassadors_local_worker_heartbeat_v2(${q(id(3))},1,false,0,null,'{}')`,
  ];
  for (const expression of bad) denied(expression, 'INVALID_INPUT');
  assert.deepEqual(row(id(2)), progressed, 'Rejected payloads cannot alter existing observations.');
  sql(`select ${heartbeat(id(10), 1, [a, b])};`);
  const priorLane = row(id(10));
  const advanced = entry('purchase_transactional', 4, 'processed');
  sql(`select ${heartbeat(id(10), 2, [advanced, b])};`);
  const replacedLane = row(id(10));
  assert.deepEqual(replacedLane.dispatch_observations.find(x => x.queue === b.queue), priorLane.dispatch_observations.find(x => x.queue === b.queue));
  assert.notEqual(replacedLane.dispatch_observations.find(x => x.queue === a.queue).observedAt, priorLane.dispatch_observations.find(x => x.queue === a.queue).observedAt);
  assert.equal(replacedLane.dispatch_sequence, 4);
  assert.equal(replacedLane.dispatch.outcome, 'processed');
  sql(`select ${heartbeat(id(10), 2, [b, advanced])};`); assert.deepEqual(row(id(10)), replacedLane);
  sql(`select ${heartbeat(id(2), 5, [a, b, c], true)};`);
  const stopped = row(id(2));
  sql(`select ${heartbeat(id(2), 5, [a, b, c], true)};`); assert.deepEqual(row(id(2)), stopped);
  denied(heartbeat(id(2), 6, [a, b, c]));
  assert.ok(health().activeProcesses > 0); assert.equal(health().selectedProcess.stopped, true);
  sql(`select ${heartbeat(id(4), 1, [])};`);
  assert.equal(health().selectedProcess.id, id(4)); assert.deepEqual(health().selectedProcess.observations, []);
  assert.equal(health().lastDispatch, null, 'Restart does not inherit another process observations.');
  const labels = ['purchase_workflow', 'customer_reply', 'recommendation_refresh', 'merchant_order', 'manual_experience', 'purchase_transactional', 'purchase_recommendation', 'merchant_transactional', 'merchant_recommendation'];
  const all = labels.map((queue, n) => entry(queue, n + 1));
  sql(`select ${heartbeat(id(5), 1, all)};`);
  assert.equal(health().selectedProcess.observations.length, 9); assert.equal(health().queues.length, 5);
  assert.deepEqual(health().queues, legacyHealth.queues);
  console.log('Per-lane errors survive later idle; timestamps, unknown restart, strict validation and stopped/aggregate scopes pass.');

  for (const n of [6, 7, 8]) sql(`select ${heartbeat(id(n), 1, [])};`);
  await race(id(6), heartbeat(id(6), 2, [a]), heartbeat(id(6), 3, [a, b]), 3);
  await race(id(7), heartbeat(id(7), 3, [a, b]), heartbeat(id(7), 2, [a]), 3, true);
  await race(id(8), heartbeat(id(8), 2, [a], true), heartbeat(id(8), 3, [a, b]), 2, true);
  for (const signature of ['ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb)', 'ambassadors_local_worker_heartbeat_v2(uuid,bigint,boolean,bigint,jsonb,jsonb)', 'ambassadors_local_worker_health()', 'ambassadors_local_worker_health_v2()']) {
    assert.equal(sql(`select has_function_privilege('service_role',${q(`public.${signature}`)},'execute') and not has_function_privilege('anon',${q(`public.${signature}`)},'execute') and not has_function_privilege('authenticated',${q(`public.${signature}`)},'execute');`), 't');
  }
  assert.equal(sql("select count(*)=2 and bool_and(pronargdefaults=0) from pg_proc where pronamespace='public'::regnamespace and proname in ('ambassadors_local_worker_heartbeat','ambassadors_local_worker_heartbeat_v2');"), 't');
  sql(`begin;set local role service_role;select ${heartbeat(id(9), 1, [])};select public.ambassadors_local_worker_health_v2();rollback;`);
  assert.deepEqual(business(), before, 'All observation and race operations leave every original business row unchanged.');
  const beforeReinstall = business(); const processes = sql('select jsonb_agg(to_jsonb(p) order by id) from ambassadors_local_worker_health.processes p;');
  install(current); assert.deepEqual(business(), beforeReinstall);
  assert.equal(sql('select jsonb_agg(to_jsonb(p) order by id) from ambassadors_local_worker_health.processes p;'), processes);
  sql('begin;' + readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, '') + 'rollback;');
  assert.deepEqual(business(), beforeReinstall);
  assert.equal(sql('select jsonb_agg(to_jsonb(p) order by id) from ambassadors_local_worker_health.processes p;'), processes);
  console.log(JSON.stringify({ verified: true, baseline, disposableDatabase: database, twoConnectionRaces: races, dispatchIdentities: 9, rawQueues: 5,
    upgradeReplay: true, legacyCompatibility: true, timestampRetention: true, immutableProcessMode: true, serviceRole: true, reinstall: true, resetRollback: true, providers: 0 }));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(directory, { recursive: true, force: true });
}
