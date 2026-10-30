// Canonical storage and two-connection checks in a new disposable database; no providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_blocked_requests_test';
const baseline = '6e3cbe2d530bd82434ff37a2546f5b01aa51ff10';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-blocked-verifier-`);
const empty = `${privateDir}/empty`; writeFileSync(empty, '', { mode: 0o600 });
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: empty, PGSERVICEFILE: empty };
const args = ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'];
const q = value => `'${String(value).replaceAll("'", "''")}'`;
function sql(input, target = database) {
  try { return execFileSync('psql', args, { input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch (error) { throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(-2400) || 'psql unavailable'}`); }
}
const sessions = [];
function session(label) {
  const child = spawn('psql', args, { env: { ...env, PGAPPNAME: label }, stdio: ['pipe', 'pipe', 'pipe'] });
  const s = { child, out: '', err: '', exited: false };
  s.done = new Promise(resolve => { child.on('exit', code => { s.exited = true; resolve(code); }); child.on('error', error => { s.err += error.message; s.exited = true; resolve(-1); }); });
  child.stdout.on('data', chunk => { s.out += chunk; }); child.stderr.on('data', chunk => { s.err += chunk; }); sessions.push(s); return s;
}
async function until(test, message) {
  const deadline = Date.now() + 12000;
  while (!test()) { assert.ok(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 15)); }
}
async function held(s) { await until(() => s.out.includes('HELD') || s.exited, 'First transaction barrier'); assert.ok(!s.exited, s.err); }
let round = 0;
async function race(first, second, { error, nonblocking = false, holdMs = 0 } = {}) {
  const label = `c40-race-${++round}`;
  const a = session(label + '-first');
  a.child.stdin.write(`begin;set local statement_timeout='10s';${first}select 'HELD';\n`); await held(a);
  const b = session(label);
  b.child.stdin.end(`begin;set local statement_timeout='10s';${second}commit;\n`);
  if (nonblocking) {
    assert.equal(await b.done, 0, b.err); assert.ok(!a.exited, 'Admission completed while request row was held.');
  } else {
    await until(() => b.exited || sql(`select exists(select 1 from pg_stat_activity where datname=current_database() and application_name=${q(label)} and wait_event_type='Lock');`) === 't', 'Second transaction actual lock wait');
    assert.ok(!b.exited, b.err || 'Second connection bypassed expected serialization.');
    if (holdMs) await new Promise(resolve => setTimeout(resolve, holdMs));
  }
  a.child.stdin.end('commit;\n'); assert.equal(await a.done, 0, a.err);
  if (!nonblocking) {
    const code = await b.done;
    if (error) { assert.notEqual(code, 0); assert.match(b.err, new RegExp(error)); }
    else assert.equal(code, 0, b.err);
  }
  return b.out;
}
const fingerprint = table => sql(`select md5(coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text)::text,'[]')) from ${table} x;`);
const json = value => JSON.parse(value.split('\n').find(line => line.startsWith('{')));
const list = (filter = 'blocked_requests', actor = 'manager_demo', customer = null) => json(sql(`select public.ambassadors_local_automation_reviews_list('northline',${q(actor)},${customer ? q(customer) : 'null'},${q(filter)});`));
const get = (label, actor = 'manager_demo') => json(sql(`select public.br_test_get(${q(label)},${q(actor)});`));
const blocked = label => sql(`select public.br_test_blocked(${q(label)});`);
const tables = ['ambassadors_local_automation_reviews.reviews', 'ambassadors_local_automation_reviews.commands',
  'ambassadors_local_telegram_feedback.refreshes', 'ambassadors_local_telegram_feedback.callbacks', 'ambassadors_local_telegram_feedback.consumed_handles',
  'ambassadors_local_telegram_feedback.dispositions', 'ambassadors_local_telegram.receipts', 'ambassadors_local_telegram.children',
  'ambassadors_local_reasoning.receipts', 'public.agent_tasks', 'public.agent_events'];
let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable database must not already exist.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in('anon','authenticated','service_role');", 'postgres'), 't');
  const oldSource = execFileSync('git', ['show', `${baseline}:scripts/local-automation-reviews.sql`], { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] });
  assert.ok(!oldSource.includes('blocked_requests'), 'Pinned source genuinely precedes C40.');
  sql(`create database ${database};`, 'postgres'); created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const launcher = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...launcher.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'local-automation-reviews.sql').length, 1);
  function install(name, old = false) {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : old && name === 'local-automation-reviews.sql' ? oldSource : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); } catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  for (const name of installers) install(name, true);
  const helpers = readFileSync(`${root}/tests/server/fixtures/telegram-fresh-request-regression.sql`, 'utf8').split('\nbegin;')[0]
    .replaceAll("'ambassadors_telegram_fresh_test'", q(database));
  sql(helpers); sql(readFileSync(`${root}/tests/server/fixtures/automation-blocked-requests.sql`, 'utf8'));
  sql("update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);");
  blocked('upgrade');
  const oldReceipt = json(sql("select public.br_test_ack('upgrade');"));
  const oldCounts = list('all').counts;
  const oldViews = ['all','unreviewed','reviewed'].map(filter => list(filter));
  const rawBeforeUpgrade = sql("select public.ambassadors_local_worker_health()->'queues';");
  const beforeUpgrade = tables.map(fingerprint);
  install('local-automation-reviews.sql');
  assert.deepEqual(tables.map(fingerprint), beforeUpgrade, 'C40 upgrade changes no receipts, work or evidence.');
  assert.equal(sql("select public.ambassadors_local_worker_health()->'queues';"), rawBeforeUpgrade, 'Upgrade preserves raw queue counts.');
  const priorFields = value => JSON.parse(JSON.stringify(value, (key, entry) => ['freshRequest','blockedRequests'].includes(key) ? undefined : entry));
  for (const oldView of oldViews) assert.deepEqual(priorFields(list(oldView.filter)), oldView, 'All original filters preserve their complete projection.');
  assert.deepEqual(json(sql("select public.br_test_ack('upgrade');")), oldReceipt, 'Historical review replay is exact.');
  for (const key of ['needsReview','reviewedAttention','activity']) assert.equal(list('all').counts[key], oldCounts[key]);
  assert.equal(get('upgrade').freshRequest.canRelease, true, 'Investigation acknowledgment never releases the request.');

  // Older unrelated activity fills the old all-view bound, but never hides blocked work.
  sql(`do $$ begin for n in 1..55 loop perform public.fr_test_seed('activity-'||n);perform public.br_test_legacy('activity-'||n);
    update ambassadors_local_telegram_feedback.refreshes set created_at='2000-01-01',updated_at='2000-01-01' where customer_id='fr-activity-'||n;
    end loop;end $$;`);
  blocked('unknown'); blocked('acknowledged'); sql("select public.br_test_ack('acknowledged');");
  sql("select public.fr_test_seed('failed');select public.fr_test_request('failed');select public.fr_test_prepare_proof('failed');");
  sql(`do $$ declare r ambassadors_local_telegram_feedback.refreshes%rowtype;c ambassadors_local_telegram.children%rowtype;begin
    select * into strict r from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-failed';
    select * into strict c from ambassadors_local_telegram.children where idempotency_key='fr-proof-child-'||r.id;
    perform public.ambassadors_local_telegram_child_settle('northline',r.customer_id,c.task_id,c.id,'failed',null,'TELEGRAM_REFUSED',r.contact_id,r.contact_revision,r.contact_purpose);
    end $$;select public.fr_test_attention('failed');`);
  blocked('live-lease'); sql("update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()+interval '1 minute' where customer_id='fr-live-lease';");
  blocked('released'); sql("select public.fr_test_release('released');");
  sql("select public.fr_test_seed('accepted');select public.fr_test_request('accepted');select public.fr_test_prepare_proof('accepted');select public.fr_test_attention('accepted');");
  sql("select public.fr_test_seed('late');select public.fr_test_request('late');select public.fr_test_prepare_proof('late');select public.fr_test_attention('late');select public.fr_test_release('late');select public.fr_test_complete_proof('accepted');select public.fr_test_complete_proof('late');update ambassadors_local_telegram_feedback.refreshes set created_at='2020-01-01' where customer_id in('fr-failed','fr-accepted','fr-late');");
  const rows = list();
  assert.equal(rows.total, 5); assert.equal(rows.counts.blockedRequests, 5);
  assert.deepEqual(new Set(rows.items.map(row => row.customerId)), new Set(['fr-upgrade','fr-unknown','fr-acknowledged','fr-failed','fr-live-lease']));
  assert.equal(list('all').items.length, 50); assert.ok(list('all').items.every(row => row.customerId.startsWith('fr-activity-')));
  assert.equal(get('failed').effectiveOutcome, 'failed'); assert.equal(get('failed').freshRequest.canRelease, true);
  assert.equal(get('acknowledged').review.status, 'acknowledged'); assert.equal(get('acknowledged').freshRequest.canRelease, true);
  assert.equal(get('live-lease').freshRequest.releaseBlockedReason, 'LIVE_LEASE');
  assert.equal(get('released').freshRequest.releaseBlockedReason, 'ALREADY_RELEASED');
  for (const label of ['accepted','late']) { const item = get(label); assert.equal(item.state, 'needs_attention'); assert.equal(item.effectiveOutcome, 'accepted'); assert.equal(item.freshRequest.releaseBlockedReason, 'OUTCOME_ACCEPTED'); }
  assert.ok(get('late').freshRequest.disposition, 'Accepted truth retains historical disposition.');
  const legacy = json(sql("select public.ambassadors_local_automation_reviews_list('northline','manager_demo','fr-activity-1','all');"));
  assert.equal(legacy.items[0].freshRequest, null, 'Legacy requests never gain release authority metadata.');
  assert.deepEqual(list().counts, list('blocked_requests','operator_demo').counts);
  assert.ok(list('blocked_requests','operator_demo').items.every(row => !row.freshRequest.canRelease && row.freshRequest.releaseBlockedReason === 'MANAGER_REQUIRED'));
  assert.equal(list('blocked_requests','manager_demo','fr-unknown').total, 1);
  assert.equal(list('blocked_requests','manager_demo','fr-released').total, 0);
  assert.equal(rows.counts.needsReview, 3, 'Unknown released requests retain original uncertainty accounting.');
  assert.equal(rows.counts.reviewedAttention, 2);

  assert.equal(get('accepted','operator_demo').freshRequest.releaseBlockedReason, 'OUTCOME_ACCEPTED');
  assert.equal(get('released','operator_demo').freshRequest.releaseBlockedReason, 'ALREADY_RELEASED');
  assert.deepEqual(Object.keys(get('unknown').freshRequest).sort(), ['canRelease','disposition','expiresAt','releaseBlockedReason']);
  const failedVersion = get('failed').sourceVersion; const uncertaintyBeforeRelease = list('all').counts;
  const failedRelease = json(sql("select public.fr_test_release('failed');"));
  assert.equal(failedRelease.disposition.originalVersion, failedVersion);
  assert.deepEqual(json(sql("select public.fr_test_release('failed');")), failedRelease);
  assert.equal(get('failed').effectiveOutcome, 'failed'); assert.equal(get('failed').freshRequest.releaseBlockedReason, 'ALREADY_RELEASED');
  assert.equal(list('blocked_requests','manager_demo','fr-failed').total, 0);
  for (const key of ['needsReview','reviewedAttention','activity']) assert.equal(list('all').counts[key], uncertaintyBeforeRelease[key]);

  // Deliberately malformed fixture rows fail closed, and every corruption is rolled back.
  for (const patch of ["'foreign','fr-unknown',r.version-1", "'northline','fr-upgrade',r.version-1", "'northline','fr-unknown',r.version"]) {
    sql(`begin;insert into ambassadors_local_telegram_feedback.dispositions(command_id,org_id,customer_id,original_version,actor_id,original_step)
      select r.id,${patch},'manager_demo','delivery' from ambassadors_local_telegram_feedback.refreshes r where r.customer_id='fr-unknown';
      select public.fr_test_denied($q$select public.ambassadors_local_automation_reviews_list('northline','manager_demo',null,'blocked_requests')$q$,'Invalid fresh request disposition');rollback;`);
  }

  // Existing acknowledgment and C39 release have distinct, serialized effects.
  blocked('ack-first');
  const ackVersion = get('ack-first').sourceVersion;
  await race("select public.br_test_ack('ack-first');", "select public.fr_test_release('ack-first');");
  assert.equal(get('ack-first').review.status, 'acknowledged'); assert.ok(get('ack-first').freshRequest.disposition);
  const ackReplay = `select public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',${q(get('ack-first').sourceId)},${ackVersion},0,'Reviewed original provider uncertainty.','br-ack-ack-first');`;
  assert.equal(json(sql(ackReplay)).sourceVersion, ackVersion);
  blocked('release-first'); const oldVersion = get('release-first').sourceVersion; const oldId = get('release-first').sourceId;
  await race("select public.fr_test_release('release-first');", `select public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',${q(oldId)},${oldVersion},0,'Reviewed original provider uncertainty.','br-old-version-release-first');`, { error:'CONFLICT' });
  assert.equal(get('release-first').review.status, 'unreviewed');
  sql(`select public.fr_test_denied($q$select public.ambassadors_local_automation_reviews_list('northline','fr-unknown',null,'blocked_requests')$q$,'UNAUTHORIZED');
    select public.fr_test_denied($q$select public.ambassadors_local_automation_reviews_list('foreign','manager_demo',null,'blocked_requests')$q$,'UNAUTHORIZED');
    select public.fr_test_denied($q$select public.ambassadors_local_automation_reviews_list('northline','manager_demo','missing-customer','blocked_requests')$q$,'NOT_FOUND');`);
  for (const role of ['anon','authenticated']) assert.equal(sql(`select has_function_privilege(${q(role)},'public.ambassadors_local_automation_reviews_list(text,text,text,text)','execute');`), 'f');
  const beforeReads = tables.map(fingerprint); const rawBefore = sql("select public.ambassadors_local_worker_health()->'queues';");
  sql("begin read only;set local role service_role;select public.ambassadors_local_automation_reviews_list('northline','manager_demo',null,'blocked_requests');select public.br_test_get('late');commit;");
  assert.deepEqual(tables.map(fingerprint), beforeReads, 'Blocked reads write no business state.');
  assert.equal(sql("select public.ambassadors_local_worker_health()->'queues';"), rawBefore, 'Raw worker health is unchanged.');
  install('local-automation-reviews.sql'); install('local-automation-reviews.sql');
  assert.deepEqual(tables.map(fingerprint), beforeReads, 'Double installation preserves investigations, dispositions and evidence.');
  assert.equal(list().total, 4);
  console.log(JSON.stringify({verified:true,disposableDatabase:database,baseline,preC40Upgrade:true,receiptReplayUnchanged:true,
    olderUnrelatedRows:55,blockedCount:5,independentUncertaintyCounts:true,knownFailedRelease:true,acceptedEvidenceBeforeReconcile:true,
    legacyMetadataAbsent:true,twoConnectionRaces:round,readOnly:true,rawWorkerHealthUnchanged:true,immutableReinstall:true,corruptionFailsClosed:true,providers:0}));
} finally {
  for (const s of sessions) if (!s.exited) { s.child.kill('SIGKILL'); await s.done; }
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir,{recursive:true,force:true});
}
