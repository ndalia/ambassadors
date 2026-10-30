// Canonical storage and two-connection checks in a new disposable database; no providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_telegram_fresh_test';
const baseline = '35457697816abe10ccd2194caf11c6e7124bbab4';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-fresh-verifier-`);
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
  const label = `c39-race-${++round}`;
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
const request = (label, suffix = 'one', callback) => `select public.fr_test_request(${q(label)},${q(suffix)}${callback ? `,${q(callback)}` : ''});`;
const seed = (label, two = false) => sql(`select public.fr_test_seed(${q(label)});${two ? `select public.fr_test_card(${q(label)},'two');` : ''}`);
const count = (table, label) => Number(sql(`select count(*) from ${table} where customer_id=${q('fr-' + label)};`));
const json = value => JSON.parse(value.split('\n').find(line => line.startsWith('{')));
const fingerprint = table => sql(`select md5(coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text)::text,'[]')) from ${table} x;`);
let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable database must not already exist.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in('anon','authenticated','service_role');", 'postgres'), 't');
  const oldSources = Object.fromEntries(['local-telegram-shopping.sql', 'local-telegram-feedback.sql'].map(name => [name,
    execFileSync('git', ['show', `${baseline}:scripts/${name}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })]));
  sql(`create database ${database};`, 'postgres'); created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const launcher = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...launcher.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  for (const name of ['checkout-bundle', 'local-telegram-shopping.sql', 'local-telegram-feedback.sql']) assert.equal(installers.filter(item => item === name).length, 1);
  function install(name, old = false) {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : old && oldSources[name] ? oldSources[name] : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); } catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  for (const name of installers) install(name, true);
  assert.equal(sql("select exists(select 1 from information_schema.columns where table_schema='ambassadors_local_telegram_feedback' and table_name='refreshes' and column_name='origin');"), 'f', 'True baseline must precede C39 schema.');
  sql(`update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
    do $$ declare a uuid;t uuid;p uuid;c uuid;contact uuid;begin
      insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values('fr-upgrade','northline','Upgrade Customer','new','M',50000,true);
      insert into public.customer_agents(org_id,customer_id,brain_revision) values('northline','fr-upgrade',3) returning id into a;
      insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
        values('northline','fr-upgrade',repeat('b',64),'499999999','499999999','customer_linked','active','transactional_and_proactive',1,clock_timestamp()) returning id into contact;
      insert into public.agent_tasks(org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,checkpoint_json,receipt_json,idempotency_key)
        values('northline',a,'fr-upgrade','prepare_recommendations','input_required',2,3,'{"step":"proposals_ready"}','{}','fr-old-source') returning id into t;
      insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status)
        values('northline','fr-upgrade',t,2,'fr-old-parent',repeat('a',64),encode(public.digest('499999999','sha256'),'hex'),contact,1,'transactional_and_proactive','unknown') returning id into p;
      insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id,feedback_revision,brain_revision)
        values(p,'northline','fr-upgrade',t,2,'tee-black-01',encode(public.digest('499999999','sha256'),'hex'),'fr-old-child',repeat('c',64),contact,1,'transactional_and_proactive','accepted','5001',0,3) returning id into c;
      insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose,expected_feedback_revision)
        values(repeat('d',64),c,'feedback-refresh-0','show_updated_picks',clock_timestamp()+interval '10 minutes',contact,1,'transactional_and_proactive',0);
    end $$;`);
  const legacyCall = callback => `select public.ambassadors_local_telegram_feedback_refresh_request('northline',repeat('b',64),encode(public.digest('499999999','sha256'),'hex'),repeat('d',64),'5001',${q(callback)},${callback === 'fr-upgrade-callback' ? 11 : 12});`;
  const oldResult = json(sql(legacyCall('fr-upgrade-callback')));
  const oldRows = sql("select md5((to_jsonb(r)-array['origin','source_handle_hash'])::text) from ambassadors_local_telegram_feedback.refreshes r where customer_id='fr-upgrade';");
  const oldCallbackHash = fingerprint('ambassadors_local_telegram_feedback.callbacks');
  install('local-telegram-shopping.sql'); install('local-telegram-feedback.sql');
  assert.equal(sql("select md5((to_jsonb(r)-array['origin','source_handle_hash'])::text) from ambassadors_local_telegram_feedback.refreshes r where customer_id='fr-upgrade';"), oldRows, 'Upgrade preserves all prior command fields.');
  assert.equal(fingerprint('ambassadors_local_telegram_feedback.callbacks'), oldCallbackHash, 'Upgrade preserves callback receipt JSON exactly.');
  assert.deepEqual(json(sql(legacyCall('fr-upgrade-callback'))), oldResult, 'Exact old callback result survives upgrade.');
  assert.equal(json(sql(legacyCall('fr-upgrade-second'))).id, oldResult.id, 'Legacy lookup remains scoped to legacy origin.');
  sql("insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose) select repeat('e',64),id,'fresh-recommendations-0','request_fresh_recommendations',clock_timestamp()+interval '29 days',contact_id,contact_revision,contact_purpose from ambassadors_local_telegram.children where customer_id='fr-upgrade';");
  const upgradedFresh = json(sql("select public.ambassadors_local_telegram_feedback_fresh_request('northline',repeat('b',64),encode(public.digest('499999999','sha256'),'hex'),repeat('e',64),'5001','fr-upgraded-fresh',13);"));
  assert.equal(upgradedFresh.outcome, 'requested'); assert.notEqual(upgradedFresh.command.id, oldResult.id);
  assert.equal(count('ambassadors_local_telegram_feedback.refreshes', 'upgrade'), 2, 'Fresh and legacy same source/revisions coexist.');
  assert.equal(json(sql(legacyCall('fr-upgrade-second'))).id, oldResult.id);
  const fixture = readFileSync(`${root}/tests/server/fixtures/telegram-fresh-request-regression.sql`, 'utf8');
  sql(fixture); console.log('True pre-C39 upgrade and rollback regression passed.');

  // Same handle, distinct callbacks: one command; each original transport receipt remains exact.
  seed('same');
  const same = await race(request('same', 'one', 'same-first'), request('same', 'one', 'same-second'));
  assert.equal(json(same).outcome, 'already_requested'); assert.equal(count('ambassadors_local_telegram_feedback.refreshes', 'same'), 1);
  assert.equal(count('ambassadors_local_telegram_feedback.consumed_handles', 'same'), 1);
  sql("select public.fr_test_denied($q$select public.fr_test_request('same','one','same-first',999999)$q$,'CONFLICT');");
  seed('update-conflict', true);
  await race("select public.fr_test_request('update-conflict','one','update-first',70001);", "select public.fr_test_request('update-conflict','two','update-other',70001);", { error: 'CONFLICT' });
  seed('callback-conflict', true);
  await race("select public.fr_test_request('callback-conflict','one','callback-same',70002);", "select public.fr_test_request('callback-conflict','two','callback-same',70003);", { error: 'CONFLICT' });
  seed('two-handles', true);
  const two = await race(request('two-handles'), request('two-handles', 'two'));
  assert.equal(json(two).outcome, 'request_in_progress'); assert.equal(count('ambassadors_local_telegram_feedback.refreshes', 'two-handles'), 1);
  assert.equal(count('ambassadors_local_telegram_feedback.consumed_handles', 'two-handles'), 1);

  // Release serializes through the customer without acquiring request rows from admission.
  seed('release-first', true); sql(request('release-first') + "select public.fr_test_attention('release-first');");
  const afterRelease = await race("select public.fr_test_release('release-first');", request('release-first', 'two'));
  assert.equal(json(afterRelease).outcome, 'requested');
  seed('admission-first', true); sql(request('admission-first') + "select public.fr_test_attention('admission-first');");
  await race(request('admission-first', 'two'), "select public.fr_test_release('admission-first');");
  assert.equal(json(sql(request('admission-first', 'two'))).outcome, 'request_in_progress', 'Blocked callback replay is immutable after release.');
  assert.equal(json(sql(request('admission-first', 'two', 'admission-later-distinct'))).outcome, 'requested', 'Distinct tap can use an unconsumed handle.');
  seed('worker-held', true); sql(request('worker-held') + "select public.fr_test_attention('worker-held');");
  const withoutRequestLock = await race("select id from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-worker-held' for no key update;", request('worker-held', 'two'), { nonblocking: true });
  assert.equal(json(withoutRequestLock).outcome, 'request_in_progress');

  // Admission timestamps are captured after a real customer-row wait.
  seed('clock-wait');
  const waited = await race("select id from public.customers where id='fr-clock-wait' for update;", request('clock-wait'), { holdMs: 350 });
  const waitCommand = json(waited).command;
  assert.ok(Date.parse(waitCommand.expiresAt) - Date.parse(waitCommand.createdAt) > 899000, 'A lock wait cannot consume the new request processing window.');
  seed('source-expiry');
  sql("update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()+interval '500 milliseconds' where handle_hash=encode(public.digest('source-expiry:one:fresh','sha256'),'hex');");
  await race("select id from public.customers where id='fr-source-expiry' for update;", request('source-expiry'), { error: 'NOT_FOUND', holdMs: 650 });
  assert.equal(count('ambassadors_local_telegram_feedback.refreshes', 'source-expiry'), 0);
  seed('isolation');
  sql("begin isolation level repeatable read;select public.fr_test_denied($q$select public.fr_test_request('isolation')$q$,'CONFLICT');rollback;");
  assert.equal(count('ambassadors_local_telegram_feedback.refreshes', 'isolation'), 0);

  // Use canonical child registration, not direct inserts, to exercise purpose-specific expiry caps.
  seed('registration'); sql(request('registration'));
  const registration = (action, duration, source) => `select public.fr_test_prepare_proof('registration',false,jsonb_build_array(jsonb_build_object(
    'handleHash',repeat('f',64),'sourceComponentId',${q(source)},'actionName',${q(action)},'expiresAt',clock_timestamp()+${q(duration)}::interval,'expectedFeedbackRevision',0)));`;
  for (const [action, duration, source] of [['request_fresh_recommendations', '31 days', 'fresh-recommendations-0'], ['show_updated_picks', '2 hours', 'feedback-refresh-0']]) {
    sql(`select public.fr_test_denied(${q(registration(action, duration, source))},'INVALID_INPUT');`);
  }
  sql(registration('request_fresh_recommendations', '29 days', 'fresh-recommendations-0'));
  sql("select public.fr_test_complete_proof('registration');");
  const resolvedRegistration = json(sql("begin read only;set local role service_role;select public.ambassadors_local_telegram_feedback_fresh_resolve('northline',repeat('b',64),c.chat_hash,b.handle_hash) from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children c on c.id=b.child_id where b.handle_hash=repeat('f',64);commit;"));
  assert.equal(resolvedRegistration.actionName, 'request_fresh_recommendations');
  assert.ok(!('expectedFeedbackRevision' in resolvedRegistration));
  sql("select public.fr_test_denied($q$select public.ambassadors_local_telegram_product_resolve_callback('northline',(select chat_hash from ambassadors_local_telegram.children where id=(select child_id from ambassadors_local_telegram.product_callbacks where handle_hash=repeat('f',64))),repeat('f',64))$q$,'NOT_FOUND');");

  // Canonical task/model/parent/child receipts prove completion, never arbitrary counters.
  seed('proof-present'); sql(request('proof-present'));
  sql("select public.fr_test_prepare_proof('proof-present',true);select public.fr_test_attention('proof-present');select public.fr_test_denied($q$select public.fr_test_release('proof-present')$q$,'CONFLICT');");
  assert.equal(count('ambassadors_local_telegram_feedback.dispositions', 'proof-present'), 0);
  seed('late-proof');
  sql("update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()+interval '2 seconds' where handle_hash=encode(public.digest('late-proof:one:fresh','sha256'),'hex');");
  sql(request('late-proof'));
  const late = json(sql("select public.fr_test_prepare_proof('late-proof',false);select public.fr_test_attention('late-proof');"));
  const release = json(sql("select public.fr_test_release('late-proof');"));
  const taskHash = fingerprint('public.agent_tasks'); const modelHash = fingerprint('ambassadors_local_reasoning.receipts');
  await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(release.command.expiresAt) - Date.now() + 30)));
  sql("update ambassadors_local_context.profiles set message_preference='none' where customer_id='fr-late-proof';update ambassadors_local_contacts.contacts set status='revoked',revision=2 where customer_id='fr-late-proof';select public.fr_test_complete_proof('late-proof');select public.ambassadors_local_telegram_feedback_refresh_claim(gen_random_uuid());");
  assert.equal(sql("select state from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-late-proof' and origin='fresh_request';"), 'accepted');
  assert.equal(count('ambassadors_local_telegram_feedback.dispositions', 'late-proof'), 1);
  assert.equal(fingerprint('public.agent_tasks'), taskHash); assert.equal(fingerprint('ambassadors_local_reasoning.receipts'), modelHash);
  assert.deepEqual(json(sql(`begin isolation level repeatable read;select public.ambassadors_local_telegram_feedback_refresh_release('northline','manager_demo','fr-late-proof',${q(release.command.id)}::uuid,${release.disposition.originalVersion},'fr-release-late-proof');commit;`)), release, 'Historical Manager replay remains exact under RR and after accepted proof.');
  assert.equal(sql(`select count(*) from ambassadors_local_telegram_feedback.refreshes where id=${q(late.commandId)}::uuid;`), '1');

  // A repeatable-read snapshot predating accepted evidence must not authorize a fresh release.
  seed('old-proof'); sql(request('old-proof')); sql("select public.fr_test_prepare_proof('old-proof',false);select public.fr_test_attention('old-proof');");
  const oldSnapshot = session('c39-old-proof');
  oldSnapshot.child.stdin.write("begin isolation level repeatable read;select count(*) from ambassadors_local_telegram.children;select 'HELD';\n"); await held(oldSnapshot);
  sql("select public.fr_test_complete_proof('old-proof');");
  oldSnapshot.child.stdin.end("select public.fr_test_denied($q$select public.fr_test_release('old-proof')$q$,'CONFLICT');commit;\n");
  assert.equal(await oldSnapshot.done, 0, oldSnapshot.err);
  assert.equal(count('ambassadors_local_telegram_feedback.dispositions', 'old-proof'), 0);

  seed('worker-release'); sql(request('worker-release'));
  sql("update ambassadors_local_telegram_feedback.refreshes set created_at='1980-01-01' where customer_id='fr-worker-release';");
  await race("select public.ambassadors_local_telegram_feedback_refresh_claim('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');", "select public.fr_test_release('worker-release');", { error: 'CONFLICT' });
  assert.equal(count('ambassadors_local_telegram_feedback.dispositions', 'worker-release'), 0);

  // Role/version/live-lease checks and service-only ACLs.
  seed('manager-check'); sql(request('manager-check') + "select public.fr_test_attention('manager-check');");
  sql(`do $$ declare r ambassadors_local_telegram_feedback.refreshes%rowtype;begin select * into r from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-manager-check';
    perform public.fr_test_denied(format('select public.ambassadors_local_telegram_feedback_refresh_release(%L,%L,%L,%L,%s,%L)','northline','fr-manager-check','fr-manager-check',r.id,r.version,'manager-denied-customer'),'UNAUTHORIZED');
    perform public.fr_test_denied(format('select public.ambassadors_local_telegram_feedback_refresh_release(%L,%L,%L,%L,%s,%L)','northline','manager_demo','other-customer',r.id,r.version,'manager-denied-scope'),'NOT_FOUND');
    perform public.fr_test_denied(format('select public.ambassadors_local_telegram_feedback_refresh_release(%L,%L,%L,%L,%s,%L)','northline','manager_demo','fr-manager-check',r.id,r.version+1,'manager-denied-version'),'CONFLICT');
    update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()+interval '1 minute' where id=r.id;
    perform public.fr_test_denied($q$select public.fr_test_release('manager-check')$q$,'CONFLICT');
    update ambassadors_local_telegram_feedback.refreshes set lease_until=null where id=r.id;end $$;select public.fr_test_release('manager-check');select public.fr_test_denied($q$select public.fr_test_release('manager-check','different-release-key')$q$,'CONFLICT');`);
  sql("set role service_role;select public.fr_test_seed('service-role');select public.fr_test_request('service-role');reset role;");
  for (const role of ['anon', 'authenticated']) {
    assert.equal(sql(`select has_function_privilege(${q(role)},'public.ambassadors_local_telegram_feedback_fresh_resolve(text,text,text,text)','execute') or has_function_privilege(${q(role)},'public.ambassadors_local_telegram_feedback_fresh_request(text,text,text,text,text,text,bigint)','execute') or has_function_privilege(${q(role)},'public.ambassadors_local_telegram_feedback_refresh_release(text,text,text,uuid,integer,text)','execute');`), 'f');
  }
  for (const table of ['consumed_handles', 'dispositions']) assert.equal(sql(`select has_table_privilege('service_role',${q('ambassadors_local_telegram_feedback.' + table)},'update') or has_table_privilege('service_role',${q('ambassadors_local_telegram_feedback.' + table)},'delete');`), 'f');
  const tables = ['ambassadors_local_telegram_feedback.refreshes', 'ambassadors_local_telegram_feedback.callbacks', 'ambassadors_local_telegram_feedback.consumed_handles', 'ambassadors_local_telegram_feedback.dispositions'];
  const beforeReinstall = tables.map(fingerprint); install('local-telegram-shopping.sql'); install('local-telegram-feedback.sql');
  assert.deepEqual(tables.map(fingerprint), beforeReinstall, 'Reinstall preserves all private receipts and original deadlines.');
  sql(fixture);
  sql('begin;' + readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, '')
    + "select public.fr_test_assert(not exists(select 1 from ambassadors_local_telegram_feedback.consumed_handles) and not exists(select 1 from ambassadors_local_telegram_feedback.dispositions),'canonical reset owns all fresh private rows');rollback;");
  assert.deepEqual(tables.map(fingerprint), beforeReinstall, 'Reset verification rolls back.');
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, baseline, canonicalLauncherOrder: true,
    preC39Upgrade: true, legacyReceiptUnchanged: true, partialLegacyUniqueness: true, twoConnectionRaces: round,
    oldSnapshotReleaseRejected: true, acceptedEvidenceBeforePolicy: true, managerHistoricalReplayUnderRR: true,
    canonicalProofReceipts: true, immutableReinstall: true, resetRollback: true, providers: 0 }));
} finally {
  for (const s of sessions) if (!s.exited) { s.child.kill('SIGKILL'); await s.done; }
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir, { recursive: true, force: true });
}
