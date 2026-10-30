// Canonical local SQL only; this script owns one absent disposable database.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_workflow_proposals_test';
const baseline = '21be3dc69b4d08594a8c5164b0acc13c4037985a';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const scratch = mkdtempSync(`${tmpdir()}/ambassadors-workflow-proposals-`);
const empty = `${scratch}/empty`;writeFileSync(empty, '', { mode: 0o600 });
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: empty, PGSERVICEFILE: empty };
const q = value => `'${String(value).replaceAll("'", "''")}'`;
function sql(input, target = database) {
  try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input,
    env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: ['pipe','pipe','pipe'] }).trim(); }
  catch (error) { throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(-2000) || 'psql unavailable'}`); }
}
function old(path) { return execFileSync('git', ['show', `${baseline}:${path}`], { cwd: root, encoding: 'utf8', timeout: 10000 }); }
const installers = source => [...source.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(m => m[1] || 'checkout-bundle');
const install = body => sql(body.replaceAll("'ambassadors_demo_20261028'", q(database)));
const owner = 'ambassadors_local_workflow_proposals.decisions';
const decide = (id = 'purchase_confirmation', revision = 2, key = 'proposal-test-key', actor = 'manager_demo', org = 'northline') =>
  `public.ambassadors_local_workflow_proposal_decide(${q(org)},${q(actor)},${id === null ? 'null' : q(id)},${revision ?? 'null'},${key === null ? 'null' : q(key)})`;
const update = (revision, key) => `public.ambassadors_local_workflow_update('northline','manager_demo','purchase_confirmation',${revision},true,${q(key)})`;
const read = revisions => JSON.parse(sql(`select public.ambassadors_local_workflow_proposal_decisions('northline',${q(JSON.stringify(revisions))});`));
function denied(expression, code = 'CONFLICT', prefix = '') {
  assert.throws(() => sql(`${prefix}select ${expression};`), new RegExp(code));
}
function snapshot(exclude = []) {
  const tables = JSON.parse(sql("select jsonb_agg(format('%I.%I',schemaname,tablename) order by schemaname,tablename) from pg_tables where schemaname not in ('pg_catalog','information_schema') and schemaname not like 'pg_%';"));
  return Object.fromEntries(tables.filter(t => !exclude.includes(t)).map(t => [t, sql(`select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from ${t} x;`)]));
}
const children = new Set();
function connection(label) {
  const child = spawn('psql', ['-X','-qAt','-w','-v','ON_ERROR_STOP=1'], { env: { ...env, PGAPPNAME: label }, stdio: ['pipe','pipe','pipe'] });
  children.add(child);let output = '';let errors = '';let exited = false;
  child.stdout.on('data', d => { output += d; });child.stderr.on('data', d => { errors += d; });
  const done = new Promise((resolve, reject) => { child.on('error', reject);child.on('exit', code => { exited = true;children.delete(child);resolve({ code, output, errors }); }); });
  return { child, done, get output() { return output; }, get exited() { return exited; } };
}
async function until(predicate, label) {
  const deadline = Date.now() + 10000;
  while (!predicate()) { assert.ok(Date.now() < deadline, label);await new Promise(resolve => setTimeout(resolve, 15)); }
}
let races = 0;
async function race(first, second, { expectFailure = false, duringWait = '' } = {}) {
  const label = `workflow-proposal-race-${++races}`;const a = connection(`${label}-a`);const b = connection(`${label}-b`);
  try {
    a.child.stdin.write(`begin;set statement_timeout='10s';${first}select 'LOCKED';\n`);
    await until(() => a.output.includes('LOCKED') || a.exited, 'First connection reaches transaction barrier');
    assert.ok(a.output.includes('LOCKED'));
    b.child.stdin.end(`set statement_timeout='10s';${second}`);
    await until(() => b.exited || sql(`select exists(select 1 from pg_stat_activity where datname=current_database() and application_name=${q(`${label}-b`)} and wait_event_type='Lock');`) === 't', 'Second connection actually waits on the rule lock');
    assert.equal(b.exited, false, 'Second operation must reach the held lock');
    if (duringWait) a.child.stdin.write(duringWait);
    a.child.stdin.end('commit;\n');
    const [firstResult, secondResult] = await Promise.all([a.done,b.done]);
    assert.equal(firstResult.code, 0, firstResult.errors);
    assert.equal(secondResult.code, expectFailure ? 3 : 0, secondResult.errors);
    if (expectFailure) assert.match(secondResult.errors, /CONFLICT/);
    return [firstResult, secondResult];
  } finally { if (!a.exited) a.child.kill('SIGKILL');if (!b.exited) b.child.kill('SIGKILL');await Promise.all([a.done,b.done]); }
}
let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable database must be absent');
  sql(`create database ${database};`, 'postgres');created = true;
  const migrationNames = execFileSync('git', ['ls-tree','-r','--name-only',baseline,'supabase/migrations'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(n => n.endsWith('.sql')).sort();
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));' + migrationNames.map(old).join('\n'));
  sql(old('scripts/seed.sql'));
  mkdirSync(`${scratch}/scripts`);
  for (const name of ['local-portal-order-outcomes.sql','local-shipment-recovery.sql']) writeFileSync(`${scratch}/scripts/${name}`, old(`scripts/${name}`));
  assert.equal(old('scripts/local-checkout-install.mjs'), readFileSync(`${root}/scripts/local-checkout-install.mjs`, 'utf8'), 'Canonical checkout composer matches pinned baseline');
  const oldInstallers = installers(old('scripts/start-local-demo.mjs'));
  assert.equal(oldInstallers.filter(n => n === 'checkout-bundle').length, 1);
  for (const name of oldInstallers) install(name === 'checkout-bundle' ? composeLocalCheckoutInstall(scratch) : old(`scripts/${name}`));
  const currentInstallers = installers(readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8'));
  const newName = 'local-workflow-proposal-decisions.sql';
  assert.deepEqual(currentInstallers.filter(n => n !== newName), oldInstallers, 'Existing installer sequence unchanged');
  assert.ok(currentInstallers.indexOf(newName) > currentInstallers.indexOf('local-relationship-outcomes.sql'));
  const source = readFileSync(`${root}/scripts/${newName}`, 'utf8');
  // Purchases and permissions intentionally come from different customers.
  sql(`update ambassadors_local_workflows.rules set enabled=false,revision=2;
    update public.customers set consented=(id='maya');
    insert into ambassadors_local_context.profiles(org_id,customer_id,message_preference,source) values('northline','maya','transactional','Disposable fixture') on conflict(customer_id) do update set message_preference='transactional';
    do $$declare run_id uuid:=gen_random_uuid();order_id uuid:=gen_random_uuid();receipt_id uuid:=gen_random_uuid();begin
      insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(run_id,'northline','jordan','Disposable proposal evidence','customer','completed');
      insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
        values(order_id,'northline','jordan','tee-black-01',run_id,1,3200,3200,'simulated_completed','proposal-evidence-order');
      insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values(receipt_id,'northline',run_id,order_id,'simulated_order',jsonb_build_object('id',receipt_id,'runId',run_id,'productId','tee-black-01','totalCents',3200));
    end $$;`);
  const beforeInstall = snapshot();install(source);install(source);
  const installed = snapshot();delete installed[owner];assert.deepEqual(installed, beforeInstall, 'Upgrade and repeated install preserve every old row');
  assert.equal(sql(`select count(*) from ${owner};`), '0', 'Upgrade adds no historical decisions');
  const excluded = [owner,'public.mutation_receipts','public.agent_events'];
  const protectedBefore = snapshot(excluded);
  const first = JSON.parse(sql(`set role service_role;select ${decide()};`));
  assert.deepEqual(first.evidence, { asOf: first.createdAt, periodHours: 24, completedPurchases: 1, permittingCustomers: 1 });
  assert.equal(first.proposalId, 'purchase_confirmation-enable-r2');assert.equal(first.decision, 'kept_paused');
  assert.deepEqual(snapshot(excluded), protectedBefore, 'Decision changes no rule/job/commerce/consent/contact/provider/model row');
  assert.deepEqual(JSON.parse(sql(`select ${decide('purchase_confirmation',2,'proposal-second-key')};`)), first);
  assert.equal(sql("select count(*) from public.agent_events where event_type='workflow_proposal_kept_paused';"), '1');
  denied(decide('personalized_followup',2,'proposal-test-key'));
  denied(decide('purchase_confirmation',3,'proposal-test-key'));
  for (const actor of ['operator_demo','maya','']) denied(decide('purchase_confirmation',2,'denied-actor-key',actor), 'UNAUTHORIZED');
  denied(decide('purchase_confirmation',2,'denied-org-key','manager_demo','other'), 'UNAUTHORIZED');
  for (const [id, revision, key] of [[null,2,'valid-key'],['other',2,'valid-key'],['purchase_confirmation',0,'valid-key'],['purchase_confirmation',-1,'valid-key'],['purchase_confirmation',null,'valid-key'],['purchase_confirmation',2,null],['purchase_confirmation',2,'short'],['purchase_confirmation',2,'x'.repeat(161)]]) denied(decide(id,revision,key), 'INVALID_INPUT');
  denied(decide('personalized_followup',2,'no-proactive-key'));
  sql("update public.action_receipts set created_at=clock_timestamp()-interval '25 hours';");
  assert.deepEqual(JSON.parse(sql(`begin isolation level repeatable read;select ${decide()};commit;`)), first, 'Exact replay precedes isolation and decayed evidence');
  sql(`select ${update(2,'proposal-activation-key')};`);
  assert.deepEqual(JSON.parse(sql(`select ${decide()};`)), first, 'Replay survives activation');
  assert.deepEqual(JSON.parse(sql(`select ${decide('purchase_confirmation',2,'third-key-after-activation')};`)), first, 'Same decided revision with another key returns original receipt');
  denied(decide('purchase_confirmation',3,'enabled-rule-key'));
  denied(decide('personalized_followup',1,'stale-revision-key'));
  sql("update ambassadors_local_context.profiles set message_preference='proactive' where customer_id='maya';");
  denied(decide('personalized_followup',2,'expired-evidence-key'));
  sql("update public.action_receipts set created_at=clock_timestamp();");
  denied(decide('personalized_followup',2,'old-isolation-key'), 'CONFLICT', 'begin isolation level repeatable read;');
  denied(decide('personalized_followup',2,'serializable-key'), 'CONFLICT', 'begin isolation level serializable;');
  const followup = JSON.parse(sql(`select ${decide('personalized_followup',2,'proactive-followup-key')};`));
  assert.equal(followup.evidence.permittingCustomers, 1);
  const historyBefore = read([{ id: 'purchase_confirmation', revision: 2 }]);assert.deepEqual(historyBefore.matching, [first]);
  assert.deepEqual(read([{ id: 'purchase_confirmation', revision: 3 }]).matching, []);
  for (const input of [null, {}, [null], [{id:'other',revision:2}], [{id:'purchase_confirmation',revision:0}], [{id:'purchase_confirmation',revision:1.5}], [{id:'purchase_confirmation',revision:'2'}], [{id:'purchase_confirmation',revision:2147483648}], [{id:'purchase_confirmation',revision:2,extra:true}], [{id:'purchase_confirmation',revision:2},{id:'purchase_confirmation',revision:3}], [{id:'purchase_confirmation',revision:2},{id:'personalized_followup',revision:2},{id:'other',revision:2}]]) {
    denied(`public.ambassadors_local_workflow_proposal_decisions('northline',${q(JSON.stringify(input))})`, 'INVALID_INPUT');
  }
  denied("public.ambassadors_local_workflow_proposal_decisions('other','[]')", 'UNAUTHORIZED');
  denied("public.ambassadors_local_workflow_proposal_decisions('northline',null)", 'INVALID_INPUT');
  const beforeRead = snapshot();
  const readOnly = JSON.parse(sql("begin read only;set local role service_role;select public.ambassadors_local_workflow_proposal_decisions('northline','[{\"id\":\"purchase_confirmation\",\"revision\":2.0}]');commit;"));
  assert.deepEqual(readOnly.matching,[first]);
  assert.deepEqual(snapshot(),beforeRead,'Service-only read RPC works READ ONLY and changes no table');
  for (let revision = 3; revision <= 25; revision++) {
    sql(`update ambassadors_local_workflows.rules set revision=${revision},enabled=false where id='personalized_followup';select ${decide('personalized_followup',revision,`history-proposal-${revision}`)};`);
  }
  const bounded = read([{ id: 'purchase_confirmation', revision: 2 }, { id:'personalized_followup', revision:2 }]);
  assert.equal(bounded.history.length,20);assert.equal(bounded.matching.length,2);
  assert.deepEqual(bounded.matching.find(d => d.workflowId==='purchase_confirmation'),first);
  assert.ok(!bounded.history.some(d => d.id===first.id), 'Exact requested revision survives history truncation independently of current DB rule revision');
  assert.deepEqual(read([]).matching,[]);
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=100 where id='purchase_confirmation';");
  await race(`select ${decide('purchase_confirmation',100,'race-decision-first')};`, `select ${update(100,'race-activation-second')};`);
  assert.equal(sql("select enabled and revision=101 from ambassadors_local_workflows.rules where id='purchase_confirmation';"),'t');
  assert.equal(read([{id:'purchase_confirmation',revision:100}]).matching.length,1);
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=110 where id='purchase_confirmation';");
  await race(`select ${update(110,'race-activation-first')};`, `select ${decide('purchase_confirmation',110,'race-decision-second')};`, {expectFailure:true});
  assert.equal(read([{id:'purchase_confirmation',revision:110}]).matching.length,0);
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=120 where id='purchase_confirmation';");
  const [a,b] = await race(`select ${decide('purchase_confirmation',120,'race-same-revision-a')};`, `select ${decide('purchase_confirmation',120,'race-same-revision-b')};`);
  assert.deepEqual(JSON.parse(a.output.split('\n').find(s=>s.startsWith('{'))),JSON.parse(b.output));
  assert.equal(sql(`select count(*) from ${owner} where workflow_id='purchase_confirmation' and expected_revision=120;`),'1');
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=130 where id='purchase_confirmation';");
  await race("select id from ambassadors_local_workflows.rules where id='purchase_confirmation' for update;",
    `select ${decide('purchase_confirmation',130,'race-fresh-purchase-clock')};`, {expectFailure:true,duringWait:"update public.action_receipts set created_at=clock_timestamp()-interval '24 hours'+interval '300 milliseconds';select pg_sleep(0.6);\n"});
  sql("update public.action_receipts set created_at=clock_timestamp();update ambassadors_local_workflows.rules set revision=140 where id='purchase_confirmation';");
  const beforeFailure=snapshot();
  sql("create function public.proposal_test_fail_event() returns trigger language plpgsql as $$begin if new.event_type='workflow_proposal_kept_paused' then raise exception 'FORCED_AUDIT_FAILURE';end if;return new;end $$;create trigger proposal_test_fail before insert on public.agent_events for each row execute function public.proposal_test_fail_event();");
  denied(decide('purchase_confirmation',140,'forced-audit-failure'),'FORCED_AUDIT_FAILURE');
  assert.deepEqual(snapshot(),beforeFailure,'Failed audit rolls decision and mutation replay back together');
  sql('drop trigger proposal_test_fail on public.agent_events;drop function public.proposal_test_fail_event();');
  for (const signature of ['public.ambassadors_local_workflow_proposal_decide(text,text,text,integer,text)','public.ambassadors_local_workflow_proposal_decisions(text,jsonb)','ambassadors_local_workflow_proposals.decision_json(ambassadors_local_workflow_proposals.decisions)']) {
    assert.equal(sql(`select not has_function_privilege('anon',${q(signature)},'execute') and not has_function_privilege('authenticated',${q(signature)},'execute') and has_function_privilege('service_role',${q(signature)},'execute');`),'t');
  }
  assert.equal(sql(`select relrowsecurity from pg_class where oid=${q(owner)}::regclass;`),'t');
  for (const role of ['anon','authenticated']) {
    denied(`count(*) from ${owner}`, 'permission denied', `set role ${role};`);
    denied(decide(), 'permission denied', `set role ${role};`);
  }
  assert.throws(()=>sql(`set role service_role;update ${owner} set actor_id='manager_demo';`),/permission denied/);
  assert.throws(()=>sql(`set role service_role;delete from ${owner};`),/permission denied/);
  assert.throws(()=>sql(`update ${owner} set actor_id='manager_demo';`),/CONFLICT/);
  assert.throws(()=>sql(`delete from ${owner};`),/CONFLICT/);
  const beforeReinstall=snapshot();install(source);install(source);assert.deepEqual(snapshot(),beforeReinstall,'Reinstall preserves all receipts, timestamps and fingerprints');
  const reset=readFileSync(`${root}/scripts/seed.sql`,'utf8').replace(/^begin;$/m,'').replace(/^commit;$/m,'');
  assert.equal(sql(`begin;${reset}select not exists(select 1 from ${owner});rollback;`),'t');
  assert.deepEqual(snapshot(),beforeReinstall,'Reset rollback restores all rows');
  assert.equal(sql("select count(*) from ambassadors_local_reasoning.receipts;"),'0');
  console.log(JSON.stringify({verified:true,disposableDatabase:database,pinnedBaseline:baseline,canonicalCheckoutComposer:true,
    disjointCohorts:true,exactRevisionBeyondHistory:true,twoConnectionRaces:races,atomicAuditRollback:true,
    serviceOnly:true,protectedBusinessRowsUnchanged:true,reinstall:true,resetRollback:true,providers:0,models:0}));
} finally {
  for (const child of children) child.kill('SIGKILL');
  if (created) sql(`drop database ${database} with(force);`,'postgres');
  rmSync(scratch,{recursive:true,force:true});
}
