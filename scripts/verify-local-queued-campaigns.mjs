// Real concurrent canonical RPCs in one explicitly disposable database; no providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_queued_campaigns_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const env = { ...process.env }; for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
Object.assign(env, { PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable' });
const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1']; const q = value => `'${String(value).replaceAll("'", "''")}'`;
function sql(input, target = database) {
  try { return execFileSync('psql', args, { input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch (error) { throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(0, 900) || 'psql unavailable'}`); }
}
const sessions = [];
function session(label) {
  const child = spawn('psql', args, { env: { ...env, PGAPPNAME: label }, stdio: ['pipe', 'pipe', 'pipe'] });
  const s = { child, out: '', err: '', exited: false };
  s.done = new Promise(resolve => child.on('exit', code => { s.exited = true; resolve(code); }));
  child.stdout.on('data', value => { s.out += value; }); child.stderr.on('data', value => { s.err += value; }); sessions.push(s); return s;
}
async function until(test, label) {
  const deadline = Date.now() + 12000;
  while (!test()) { assert.ok(Date.now() < deadline, label); await new Promise(resolve => setTimeout(resolve, 15)); }
}
async function held(s) { await until(() => s.out.includes('HELD') || s.exited, 'First transaction barrier'); assert.ok(!s.exited, s.err); }
async function waiting(s, label) {
  await until(() => s.exited || sql(`select exists(select 1 from pg_stat_activity where datname=current_database() and application_name=${q(label)} and wait_event_type='Lock');`) === 't', 'Actual lock wait');
  assert.ok(!s.exited, s.err);
}
const jsonLine = output => JSON.parse(output.split('\n').find(line => line.startsWith('{')));
const enqueue = (key, customers, enabled = false, name = 'Disposable campaign') => `select public.ambassadors_local_queued_campaign_enqueue('northline','manager_demo',${q(name)},array[${customers.map(q).join(',')}],${q(key)},${enabled},${enabled ? "repeat('a',64)" : 'null'});`;
const count = table => Number(sql(`select count(*) from ${table};`));
function customers(ids, contact = true) {
  sql(`insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select id,'northline','Disposable campaign customer','new','M',10000,true from unnest(array[${ids.map(q).join(',')}]) id;
    ${contact ? `insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision) select 'northline',id,repeat('a',64),'929944','shared_demo','active','transactional_and_proactive',1 from unnest(array[${ids.map(q).join(',')}]) id;` : ''}`);
}
let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable target must not already exist.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in('anon','authenticated','service_role');", 'postgres'), 't', 'Requires existing canonical local demo roles.');
  sql(`create database ${database};`, 'postgres'); created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  assert.equal(installers.filter(name => name === 'local-queued-campaigns.sql').length, 1);
  assert.ok(installers.indexOf('local-queued-campaigns.sql') > installers.indexOf('local-customer-experiences.sql'));
  assert.ok(!installers.includes('local-portal-order-outcomes.sql') && !installers.includes('local-shipment-recovery.sql'));
  for (const name of installers) {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); } catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  sql(readFileSync(`${root}/tests/server/fixtures/queued-campaigns-regression.sql`, 'utf8'));
  console.log('Canonical rollback SQL passed.');
  sql("update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('a',64);");
  customers(['qc-replay-a', 'qc-replay-b', 'qc-overlap-a', 'qc-overlap-b', 'qc-late-a', 'qc-late-b', 'qc-invalid-a', 'qc-invalid-b', 'qc-worker']);
  // Two concurrent equivalent requests return the exact same immutable mapping.
  const replayKey = `qc-replay-${randomUUID()}`, replayLabel = `qc-replay-${randomUUID()}`;
  const a = session(replayLabel + '-first'); a.child.stdin.write(`begin;set local statement_timeout='10s';${enqueue(replayKey, ['qc-replay-b', 'qc-replay-a'])}select 'HELD';\n`); await held(a);
  const b = session(replayLabel); b.child.stdin.end(`begin;set local statement_timeout='10s';${enqueue(replayKey, ['qc-replay-a', 'qc-replay-b'])}commit;\n`); await waiting(b, replayLabel);
  a.child.stdin.end('commit;\n'); assert.equal(await a.done, 0, a.err); assert.equal(await b.done, 0, b.err);
  const receipt = jsonLine(a.out); assert.deepEqual(jsonLine(b.out), receipt);
  assert.equal(count('ambassadors_local_queued_campaigns.campaigns'), 1); assert.equal(count('ambassadors_local_queued_campaigns.members'), 2);
  // Sorted overlapping audiences serialize and both complete when children are policy skips.
  const overlapLabel = `qc-overlap-${randomUUID()}`;
  const c = session(overlapLabel + '-first'); c.child.stdin.write(`begin;set local statement_timeout='10s';${enqueue('overlap-first', ['qc-overlap-b', 'qc-overlap-a'])}select 'HELD';\n`); await held(c);
  const d = session(overlapLabel); d.child.stdin.end(`begin;set local statement_timeout='10s';${enqueue('overlap-second', ['qc-overlap-a', 'qc-overlap-b'])}commit;\n`); await waiting(d, overlapLabel);
  c.child.stdin.end('commit;\n'); assert.equal(await c.done, 0, c.err); assert.equal(await d.done, 0, d.err);
  for (const output of [c.out, d.out]) assert.deepEqual(jsonLine(output).recipients.map(row => row.customerId), ['qc-overlap-a', 'qc-overlap-b']);
  // A newly committed active final member rolls back all earlier child/event writes.
  const lateLabel = `qc-late-${randomUUID()}`;
  const e = session(lateLabel + '-first'); e.child.stdin.write("begin;select public.ambassadors_local_customer_experience_enqueue('northline','manager_demo','qc-late-b','qc-late-canonical',true,repeat('a',64));select 'HELD';\n"); await held(e);
  const beforeEvents = count('public.agent_events');
  const f = session(lateLabel); f.child.stdin.end(`begin;set local statement_timeout='10s';${enqueue('late-active-campaign', ['qc-late-a', 'qc-late-b'], true)}commit;\n`); await waiting(f, lateLabel);
  e.child.stdin.end('commit;\n'); assert.equal(await e.done, 0, e.err); assert.notEqual(await f.done, 0); assert.match(f.err, /CONFLICT/);
  assert.equal(sql("select count(*) from ambassadors_local_customer_experiences.commands where customer_id='qc-late-a';"), '0');
  assert.equal(sql("select count(*) from ambassadors_local_queued_campaigns.campaigns where idempotency_key='late-active-campaign';"), '0');
  const canonicalEvents = Number(sql("select count(*) from public.agent_events where redacted_data->>'customerId'='qc-late-b';"));
  assert.equal(count('public.agent_events'), beforeEvents + canonicalEvents);
  // Deletion after upfront validation is observed under the canonical customer lock.
  const invalidLabel = `qc-invalid-${randomUUID()}`; const beforeInvalid = count('public.agent_events');
  const g = session(invalidLabel + '-first'); g.child.stdin.write("begin;delete from public.customers where id='qc-invalid-b';select 'HELD';\n"); await held(g);
  const h = session(invalidLabel); h.child.stdin.end(`begin;set local statement_timeout='10s';${enqueue('late-invalid-campaign', ['qc-invalid-a', 'qc-invalid-b'], true)}commit;\n`); await waiting(h, invalidLabel);
  g.child.stdin.end('commit;\n'); assert.equal(await g.done, 0, g.err); assert.notEqual(await h.done, 0); assert.match(h.err, /NOT_FOUND/);
  assert.equal(sql("select count(*) from ambassadors_local_customer_experiences.commands where customer_id='qc-invalid-a';"), '0');
  assert.equal(count('public.agent_events'), beforeInvalid);
  // Canonical workers lock command -> customer; enqueue must never lock that command.
  const workerCommand = JSON.parse(sql("select public.ambassadors_local_customer_experience_enqueue('northline','manager_demo','qc-worker','qc-worker-command',true,repeat('a',64));"));
  const owner = randomUUID(); sql(`update ambassadors_local_customer_experiences.commands set state='running',owner=${q(owner)}::uuid,fence=1,lease_until=clock_timestamp()+interval '2 minutes' where id=${q(workerCommand.id)}::uuid;`);
  const workerLabel = `qc-worker-${randomUUID()}`;
  const customerLock = session(workerLabel + '-customer'); customerLock.child.stdin.write("begin;select id from public.customers where id='qc-worker' for update;select 'HELD';\n"); await held(customerLock);
  const worker = session(workerLabel); worker.child.stdin.write(`begin;set local statement_timeout='10s';select public.ambassadors_local_customer_experience_guard(${q(workerCommand.id)}::uuid,${q(owner)}::uuid,1);select 'GUARDED';\n`); await waiting(worker, workerLabel);
  customerLock.child.stdin.end(`${enqueue('worker-overlap-campaign', ['qc-worker'], true)}commit;\n`);
  assert.notEqual(await customerLock.done, 0); assert.match(customerLock.err, /CONFLICT/); assert.doesNotMatch(customerLock.err, /deadlock detected/i);
  await until(() => worker.out.includes('GUARDED') || worker.exited, 'Canonical worker completes after enqueue rollback'); assert.ok(!worker.exited, worker.err);
  worker.child.stdin.end('rollback;\n'); assert.equal(await worker.done, 0, worker.err);
  // Reinstall cannot rewrite creation receipts or children; canonical seed clears the FK graph.
  const storedBefore = sql(`select public.ambassadors_local_queued_campaign_get('northline','manager_demo',${q(receipt.id)}::uuid)-'asOf';`);
  sql(readFileSync(`${root}/scripts/local-queued-campaigns.sql`, 'utf8').replaceAll("'ambassadors_demo_20261028'", q(database)));
  assert.equal(sql(`select public.ambassadors_local_queued_campaign_get('northline','manager_demo',${q(receipt.id)}::uuid)-'asOf';`), storedBefore);
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  for (const table of ['ambassadors_local_queued_campaigns.campaigns', 'ambassadors_local_queued_campaigns.members', 'ambassadors_local_customer_experiences.commands']) assert.equal(count(table), 0);
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, canonicalTwoConnectionRaces: 5, rollbackRegression: true, immutableReplay: true, sortedOverlap: true,
    lateActiveAtomicRollback: true, lateInvalidAtomicRollback: true, canonicalWorkerLockCompatibility: true, reinstall: true, canonicalReset: true, providers: 0 }));
} finally {
  for (const s of sessions) if (!s.exited) { s.child.kill('SIGKILL'); await s.done; }
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
}
