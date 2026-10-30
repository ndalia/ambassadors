// Canonical local SQL only; this script owns one absent disposable database.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_workflow_activations_test';
const baseline = '5d92ef398b5fbda360e9fb94273f6da2d17ff05e';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const scratch = mkdtempSync(`${tmpdir()}/ambassadors-workflow-activations-`);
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
const owner = 'ambassadors_local_workflow_proposals.activations';
const activate = (revision = 2, key = 'activation-test-key', id = 'purchase_confirmation', actor = 'manager_demo', org = 'northline') =>
  `public.ambassadors_local_workflow_proposal_activate(${q(org)},${q(actor)},${id === null ? 'null' : q(id)},${revision ?? 'null'},${key === null ? 'null' : q(key)})`;
const manual = (revision, enabled, key, id = 'purchase_confirmation') => `public.ambassadors_local_workflow_update('northline','manager_demo',${q(id)},${revision},${enabled},${q(key)})`;
const keep = (revision, key, id = 'purchase_confirmation') => `public.ambassadors_local_workflow_proposal_decide('northline','manager_demo',${q(id)},${revision},${q(key)})`;
const read = revisions => JSON.parse(sql(`select public.ambassadors_local_workflow_proposal_activations('northline',${q(JSON.stringify(revisions))});`));
const outcomeSql = (revision=2,key='activation-test-key',id='purchase_confirmation') => `public.ambassadors_local_workflow_proposal_activation_outcome('northline',${q(id)},${revision},${q(key)})`;
const outcome = (revision,key,id) => JSON.parse(sql(`select ${outcomeSql(revision,key,id)};`));
const command = expression => JSON.parse(sql(`select ${expression};`));
const commands = result => result.output.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
function functions() {
  return JSON.parse(sql("select coalesce(jsonb_object_agg(p.oid::regprocedure::text,pg_get_functiondef(p.oid)),'{}'::jsonb) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prokind in ('f','p','w') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_%';"));
}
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
  const newName = 'local-workflow-proposal-activations.sql';
  assert.deepEqual(currentInstallers.filter(n => n !== newName), oldInstallers, 'Existing installer sequence unchanged');
  assert.ok(currentInstallers.indexOf(newName) > currentInstallers.indexOf('local-workflow-proposal-decisions.sql'));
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
  sql("update ambassadors_local_context.profiles set message_preference='proactive' where customer_id='maya';");
  const oldDecision = command(keep(2,'old-c44-receipt','personalized_followup'));
  sql("update ambassadors_local_context.profiles set message_preference='transactional' where customer_id='maya';");
  const oldFunctions = functions();
  assert.equal(readFileSync(`${root}/scripts/local-workflow-proposal-decisions.sql`,'utf8'),old('scripts/local-workflow-proposal-decisions.sql'));
  const beforeInstall = snapshot();install(source);install(source);
  const installed = snapshot();delete installed[owner];assert.deepEqual(installed, beforeInstall, 'Upgrade and repeated install preserve every old row');
  assert.equal(sql(`select count(*) from ${owner};`), '0', 'Upgrade adds no historical decisions');
  const upgradedFunctions=functions();
  for(const [name,body] of Object.entries(oldFunctions)) assert.equal(upgradedFunctions[name],body,`Old function ${name} unchanged`);
  const excluded=[owner,'public.mutation_receipts','public.agent_events','ambassadors_local_workflows.rules'];
  const protectedBefore=snapshot(excluded);
  const first=JSON.parse(sql(`set role service_role;select ${activate()};`));
  assert.equal(first.status,'activated');assert.equal(first.reasonCode,null);assert.equal(first.idempotencyKey,'activation-test-key');
  const receipt=first.activation;
  assert.deepEqual(receipt.before,{enabled:false,revision:2});assert.deepEqual(receipt.after,{enabled:true,revision:3});
  assert.deepEqual(receipt.evidence,{asOf:receipt.createdAt,periodHours:24,completedPurchases:1,permittingCustomers:1});
  assert.equal(sql("select enabled and revision=3 from ambassadors_local_workflows.rules where id='purchase_confirmation';"),'t');
  const afterFirst=snapshot();assert.deepEqual(command(activate()),first);assert.deepEqual(snapshot(),afterFirst,'Exact replay creates no command/event/rule write');
  const recovered=command(activate(2,'second-key-same-activation'));assert.notEqual(recovered.id,first.id);assert.equal(recovered.idempotencyKey,'second-key-same-activation');assert.deepEqual(recovered.activation,receipt);
  assert.equal(sql("select count(*) from public.agent_events where event_type='workflow_updated' and redacted_data->>'action'='activated';"),'1');
  assert.deepEqual(snapshot(excluded),protectedBefore,'Activation changes only its positive receipt, command/event and intended rule');
  command(manual(3,false,'later-manual-pause'));
  sql("update public.action_receipts set created_at=clock_timestamp()-interval '25 hours';");
  assert.deepEqual(JSON.parse(sql(`begin isolation level repeatable read;select ${activate()};commit;`)),first,'Exact replay survives later pause, evidence decay and repeatable read');
  const insufficient=command(activate(4,'delayed-original-key'));
  assert.equal(insufficient.status,'not_applied');assert.equal(insufficient.reasonCode,'INSUFFICIENT_EVIDENCE');assert.equal(insufficient.activation,null);
  assert.deepEqual(outcome(4,'delayed-original-key').command,insufficient);
  sql("update public.action_receipts set created_at=clock_timestamp();");
  assert.deepEqual(command(activate(4,'delayed-original-key')),insufficient,'Late original dispatch cannot apply after retry committed denial');
  assert.equal(sql("select not enabled and revision=4 from ambassadors_local_workflows.rules where id='purchase_confirmation';"),'t');
  assert.equal(command(activate(4,'new-explicit-key')).status,'activated','A new explicit command may use newly available evidence');
  assert.deepEqual(command(activate(4,'delayed-original-key')),insufficient,'An existing positive receipt cannot replace an earlier command denial');
  assert.deepEqual(outcome(4,'delayed-original-key').command,insufficient,'Exact-key outcome preserves denial after another key activated the same source');
  const changed=command(activate(6,'wrong-current-revision'));assert.equal(changed.reasonCode,'RULE_CHANGED');
  const kept=command(activate(2,'kept-paused-command','personalized_followup'));assert.equal(kept.reasonCode,'KEPT_PAUSED');
  assert.deepEqual(command(keep(2,'old-c44-receipt','personalized_followup')),oldDecision,'C44 wire and receipt unchanged');
  command(manual(2,true,'manual-after-kept','personalized_followup'));
  assert.equal(sql("select enabled and revision=3 from ambassadors_local_workflows.rules where id='personalized_followup';"),'t','Manual activation remains allowed after keep-paused');
  const beforeInvalid=snapshot();
  denied(activate(2,'activation-test-key','personalized_followup'));
  denied(activate(3,'activation-test-key'));
  for(const actor of ['operator_demo','maya','']) denied(activate(2,'invalid-actor-key','purchase_confirmation',actor),'UNAUTHORIZED');
  denied(activate(2,'invalid-org-key','purchase_confirmation','manager_demo','other'),'UNAUTHORIZED');
  for(const [rev,key,id] of [[null,'valid-key','purchase_confirmation'],[0,'valid-key','purchase_confirmation'],[2147483647,'valid-key','purchase_confirmation'],[2,null,'purchase_confirmation'],[2,'short','purchase_confirmation'],[2,'x'.repeat(161),'purchase_confirmation'],[2,'valid-key',null],[2,'valid-key','other']]) denied(activate(rev,key,id),'INVALID_INPUT');
  denied(activate(5,'repeatable-read-new'),'CONFLICT','begin isolation level repeatable read;');
  denied(activate(5,'serializable-new'),'CONFLICT','begin isolation level serializable;');
  assert.deepEqual(snapshot(),beforeInvalid,'Validation/isolation denials leave no command');
  assert.deepEqual(outcome(2,'missing-outcome'),{command:null});
  denied(outcomeSql(3,'activation-test-key'));
  denied(outcomeSql(2,'activation-test-key','personalized_followup'));
  const beforeRead=snapshot();
  const readOnly=JSON.parse(sql(`begin read only;set local role service_role;select ${outcomeSql()};commit;`));
  assert.deepEqual(readOnly.command,first);
  const readOnlyHistory=JSON.parse(sql("begin read only;set local role service_role;select public.ambassadors_local_workflow_proposal_activations('northline','[{\"id\":\"purchase_confirmation\",\"revision\":2.0}]');commit;"));
  assert.deepEqual(readOnlyHistory.matching,[receipt]);assert.deepEqual(snapshot(),beforeRead,'Both projection RPCs are READ ONLY');
  for(const input of [null,{},[null],[{id:'other',revision:2}],[{id:'purchase_confirmation',revision:0}],[{id:'purchase_confirmation',revision:1.5}],[{id:'purchase_confirmation',revision:'2'}],[{id:'purchase_confirmation',revision:2147483648}],[{id:'purchase_confirmation',revision:2,extra:true}],[{id:'purchase_confirmation',revision:2},{id:'purchase_confirmation',revision:3}],[{id:'purchase_confirmation',revision:2},{id:'personalized_followup',revision:2},{id:'other',revision:2}]]) denied(`public.ambassadors_local_workflow_proposal_activations('northline',${q(JSON.stringify(input))})`,'INVALID_INPUT');
  assert.deepEqual(read([{id:'purchase_confirmation',revision:2147483647}]).matching,[],'Read bound includes the maximum observed rule revision');
  // A committed rule or another positive receipt never proves this exact command key.
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=10 where id='purchase_confirmation';");
  const pending=connection('activation-uncommitted-command');
  try {
    pending.child.stdin.write(`begin;select ${activate(10,'uncommitted-command-key')};select 'LOCKED';\n`);
    await until(()=>pending.output.includes('LOCKED')||pending.exited,'Uncommitted command barrier');assert.ok(pending.output.includes('LOCKED'));
    assert.deepEqual(outcome(10,'uncommitted-command-key'),{command:null},'Uncommitted command remains unknown without waiting or taking an advisory lock');
    pending.child.stdin.end('commit;\n');const done=await pending.done;assert.equal(done.code,0,done.errors);
    assert.equal(outcome(10,'uncommitted-command-key').command.status,'activated');
  } finally { if(!pending.exited) pending.child.kill('SIGKILL');await pending.done; }
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=20 where id='purchase_confirmation';");
  const [sameA,sameB]=await race(`select ${activate(20,'race-same-key')};`,`select ${activate(20,'race-same-key')};`);
  assert.deepEqual(commands(sameA)[0],commands(sameB)[0],'Concurrent same key returns one immutable command');
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=30 where id='purchase_confirmation';");
  const [distinctA,distinctB]=await race(`select ${activate(30,'race-distinct-a')};`,`select ${activate(30,'race-distinct-b')};`);
  assert.deepEqual(commands(distinctA)[0].activation,commands(distinctB)[0].activation,'Distinct keys share one positive receipt');
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=40 where id='purchase_confirmation';");
  await race(`select ${activate(40,'race-proposal-first')};`,`select ${manual(40,true,'race-manual-second')};`,{expectFailure:true});
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=50 where id='purchase_confirmation';");
  const [,manualFirst]=await race(`select ${manual(50,true,'race-manual-first')};`,`select ${activate(50,'race-proposal-second')};`);
  assert.equal(commands(manualFirst)[0].reasonCode,'RULE_CHANGED');
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=60 where id='purchase_confirmation';");
  const [,keepFirst]=await race(`select ${keep(60,'race-keep-first')};`,`select ${activate(60,'race-activate-second')};`);
  assert.equal(commands(keepFirst)[0].reasonCode,'KEPT_PAUSED');
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=70 where id='purchase_confirmation';");
  await race(`select ${activate(70,'race-activate-first')};`,`select ${keep(70,'race-keep-second')};`,{expectFailure:true});
  sql("update ambassadors_local_workflows.rules set enabled=false,revision=80 where id='purchase_confirmation';");
  const [,expired]=await race("select id from ambassadors_local_workflows.rules where id='purchase_confirmation' for update;",`select ${activate(80,'race-fresh-clock')};`,{duringWait:"update public.action_receipts set created_at=clock_timestamp()-interval '24 hours'+interval '300 milliseconds';select pg_sleep(0.6);\n"});
  assert.equal(commands(expired)[0].reasonCode,'INSUFFICIENT_EVIDENCE');
  sql("update public.action_receipts set created_at=clock_timestamp();update ambassadors_local_workflows.rules set enabled=false,revision=90 where id='purchase_confirmation';");
  const beforeFailure=snapshot();
  sql("create function public.activation_test_fail_event() returns trigger language plpgsql as $$begin if new.redacted_data->>'action'='activated' then raise exception 'FORCED_AUDIT_FAILURE';end if;return new;end $$;create trigger activation_test_fail before insert on public.agent_events for each row execute function public.activation_test_fail_event();");
  denied(activate(90,'forced-audit-failure'),'FORCED_AUDIT_FAILURE');assert.deepEqual(snapshot(),beforeFailure,'Audit failure rolls rule/positive receipt/command back together');
  denied(activate(89,'forced-denial-audit-failure'),'FORCED_AUDIT_FAILURE');assert.deepEqual(snapshot(),beforeFailure,'Denial audit failure rolls terminal denial command back');
  sql('drop trigger activation_test_fail on public.agent_events;drop function public.activation_test_fail_event();');
  sql("create function public.activation_test_fail_command() returns trigger language plpgsql as $$begin if new.action='workflow_proposal_activate' then raise exception 'FORCED_COMMAND_FAILURE';end if;return new;end $$;create trigger activation_test_fail before insert on public.mutation_receipts for each row execute function public.activation_test_fail_command();");
  denied(activate(90,'forced-command-failure'),'FORCED_COMMAND_FAILURE');assert.deepEqual(snapshot(),beforeFailure,'Command save failure rolls rule and positive receipt back');
  sql('drop trigger activation_test_fail on public.mutation_receipts;drop function public.activation_test_fail_command();');
  for(let revision=100;revision<=123;revision++) {
    sql(`update ambassadors_local_workflows.rules set enabled=false,revision=${revision} where id='purchase_confirmation';select ${activate(revision,`history-activation-${revision}`)};`);
  }
  const bounded=read([{id:'purchase_confirmation',revision:2}]);assert.equal(bounded.history.length,20);assert.deepEqual(bounded.matching,[receipt]);assert.ok(!bounded.history.some(a=>a.id===receipt.id));
  const beforeReinstall=snapshot();install(source);install(source);assert.deepEqual(snapshot(),beforeReinstall,'Reinstall preserves every command, receipt, C44 decision and rule');
  const oldAfter=functions();for(const [name,body] of Object.entries(oldFunctions)) assert.equal(oldAfter[name],body);
  for(const signature of ['public.ambassadors_local_workflow_proposal_activate(text,text,text,integer,text)','public.ambassadors_local_workflow_proposal_activations(text,jsonb)','public.ambassadors_local_workflow_proposal_activation_outcome(text,text,integer,text)','ambassadors_local_workflow_proposals.activation_json(ambassadors_local_workflow_proposals.activations)']) assert.equal(sql(`select not has_function_privilege('anon',${q(signature)},'execute') and not has_function_privilege('authenticated',${q(signature)},'execute') and has_function_privilege('service_role',${q(signature)},'execute');`),'t');
  assert.equal(sql(`select relrowsecurity from pg_class where oid=${q(owner)}::regclass;`),'t');
  for(const role of ['anon','authenticated']) { denied(activate(),'permission denied',`set role ${role};`);denied(outcomeSql(),'permission denied',`set role ${role};`);denied(`count(*) from ${owner}`,'permission denied',`set role ${role};`); }
  assert.throws(()=>sql(`set role service_role;update ${owner} set actor_id='manager_demo';`),/permission denied/);
  assert.throws(()=>sql(`set role service_role;delete from ${owner};`),/permission denied/);
  assert.throws(()=>sql(`update ${owner} set actor_id='manager_demo';`),/CONFLICT/);
  assert.throws(()=>sql(`delete from ${owner};`),/CONFLICT/);
  const reset=readFileSync(`${root}/scripts/seed.sql`,'utf8').replace(/^begin;$/m,'').replace(/^commit;$/m,'');
  assert.equal(sql(`begin;${reset}select not exists(select 1 from ${owner});rollback;`),'t');assert.deepEqual(snapshot(),beforeReinstall,'Reset rollback restores all rows');
  assert.equal(sql('select count(*) from ambassadors_local_reasoning.receipts;'),'0');
  console.log(JSON.stringify({verified:true,disposableDatabase:database,pinnedBaseline:baseline,canonicalCheckoutComposer:true,oldFunctionsUnchanged:true,C44WireUnchanged:true,
    disjointCohorts:true,terminalDenialFencesLateRequest:true,exactRevisionBeyondHistory:true,twoConnectionRaces:races,uncommittedOutcomeUnknown:true,readOnly:true,
    atomicAuditRollback:true,atomicCommandRollback:true,serviceOnly:true,protectedBusinessRowsUnchanged:true,reinstall:true,resetRollback:true,providers:0,models:0}));
} finally {
  for(const child of children) child.kill('SIGKILL');
  if(created) sql(`drop database ${database} with(force);`,'postgres');
  rmSync(scratch,{recursive:true,force:true});
}
