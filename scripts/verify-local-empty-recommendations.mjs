// Canonical local SQL only; this script owns one absent disposable database.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_empty_recommendations_test';
const baseline = 'd72ac8eaa40d2ac7d5c626e346a6e691662aab2e';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const scratch = mkdtempSync(`${tmpdir()}/ambassadors-empty-recommendations-`);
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
const owner='ambassadors_local_telegram_feedback.refreshes';
const finish=(id,leaseOwner,fence,state='skipped',reason='NO_RECOMMENDATIONS')=>`public.ambassadors_local_telegram_feedback_refresh_finish(${q(id)},${q(leaseOwner)},${fence},${q(state)},${reason===null?'null':q(reason)})`;
const command=expression=>JSON.parse(sql(`select ${expression};`));
const commands=result=>result.output.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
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
  const fixture=readFileSync(`${root}/tests/server/fixtures/telegram-fresh-request-regression.sql`,'utf8').split('\nbegin;')[0];
  sql(fixture.replaceAll("'ambassadors_telegram_fresh_test'",q(database)));
  sql(readFileSync(`${root}/tests/server/fixtures/empty-recommendations.sql`,'utf8').replaceAll("'ambassadors_empty_recommendations_test'",q(database)));
  sql("update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);update public.inventory set qty=0 where product_id='tank-cream-01';");
  const prepare=label=>command(`public.er_test_prepare(${q(label)})`);
  const doFinish=r=>finish(r.id,r.owner,r.fence);
  const existing=prepare('upgrade-clean');
  const uncertain=prepare('upgrade-uncertain');
  sql(`update ${owner} set checkpoint=checkpoint||'{"deliveryStarted":true}',state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null where id=${q(uncertain.id)};`);
  const oldFunctions=functions();const beforeUpgrade=snapshot();
  const source=readFileSync(`${root}/scripts/local-telegram-feedback.sql`,'utf8');install(source);install(source);
  assert.deepEqual(snapshot(),beforeUpgrade,'Upgrade/reinstall preserve every old row and uncertainty');
  const afterFunctions=functions();
  const changed=Object.keys(oldFunctions).filter(name=>oldFunctions[name]!==afterFunctions[name]);
  assert.deepEqual(changed,['ambassadors_local_telegram_feedback_refresh_finish(uuid,uuid,bigint,text,text)'],'Only finish function definition changes');
  const excluded=[owner];const protectedBefore=snapshot(excluded);
  const empty=JSON.parse(sql(`set role service_role;select ${doFinish(existing)};`));
  assert.equal(empty.state,'skipped');assert.equal(empty.reasonCode,'NO_RECOMMENDATIONS');
  assert.deepEqual(snapshot(excluded),protectedBefore,'Clean empty finish changes only its refresh outcome');
  denied(doFinish(existing));
  assert.equal(sql(`select state='needs_attention' and reason_code='PROVIDER_OUTCOME_UNKNOWN' from ${owner} where id=${q(uncertain.id)};`),'t');
  function rejectEmpty(r) {
    try { const result=command(doFinish(r));assert.notEqual(result.reasonCode,'NO_RECOMMENDATIONS','Invalid state must not become an empty recommendation outcome'); }
    catch(error) { assert.match(error.message,/CONFLICT/); }
  }
  for(const [label,change] of [
    ['missing',"checkpoint_json=checkpoint_json#-'{proposals,proposals}'"],
    ['null',"checkpoint_json=jsonb_set(checkpoint_json,'{proposals,proposals}','null')"],
    ['object',"checkpoint_json=jsonb_set(checkpoint_json,'{proposals,proposals}','{}')"],
    ['nonempty',"checkpoint_json=jsonb_set(checkpoint_json,'{proposals,proposals}','[{}]')"],
    ['wrong-version','version=version+1'],['wrong-key',"idempotency_key='incorrect-canonical-key'"],
    ['wrong-brain','brain_revision=brain_revision+1'],
    ['wrong-state',"state='running'"],
    ['wrong-step',"checkpoint_json=jsonb_set(checkpoint_json,'{step}','\"profile_loaded\"')"],
  ]) {
    const r=prepare(label);sql(`update public.agent_tasks set ${change} where id=${q(r.taskId)};`);rejectEmpty(r);
  }
  for(const [label,change] of [
    ['wrong-memory','memory_consent_id=gen_random_uuid()'],
    ['missing-task','task_id=null,task_version=null,checkpoint=\'{}\''],
    ['wrong-request-version',"task_version=99"],['wrong-checkpoint-id',"checkpoint=checkpoint||jsonb_build_object('taskId',gen_random_uuid())"],
    ['wrong-checkpoint-version',"checkpoint=checkpoint||'{\"taskVersion\":99}'"],
    ['prior-reasoning-step',"step='reasoning'"],['prior-delivery-step',"step='delivery'"],['prior-unknown-reason',"reason_code='PROVIDER_OUTCOME_UNKNOWN'"],
    ['model-started',"checkpoint=checkpoint||'{\"modelStarted\":true}'"],
    ['delivery-started',"checkpoint=checkpoint||'{\"deliveryStarted\":true}'"],
    ['required-products',"checkpoint=checkpoint||'{\"requiredProductIds\":[]}'"],
    ['reasoning-checkpoint',"checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',gen_random_uuid())"],
    ['delivery-checkpoint',"checkpoint=checkpoint||jsonb_build_object('deliveryReceiptId',gen_random_uuid())"],
    ['reasoning-column','reasoning_receipt_id=gen_random_uuid()'],['delivery-column','delivery_receipt_id=gen_random_uuid()'],
  ]) {
    const r=prepare(label);sql(`update ${owner} set ${change} where id=${q(r.id)};`);rejectEmpty(r);
  }
  const foreign=prepare('foreign-task');const wrongCustomer=prepare('wrong-customer');
  sql(`update ${owner} set task_id=${q(foreign.taskId)},checkpoint=checkpoint||jsonb_build_object('taskId',${q(foreign.taskId)}) where id=${q(wrongCustomer.id)};`);rejectEmpty(wrongCustomer);
  const reserved=prepare('hidden-model-reservation');
  sql(`insert into ambassadors_local_reasoning.receipts(org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status)
    select org_id,customer_id,task_id,task_version,brain_revision,'telegram-feedback-model-'||id,repeat('a',64),'generating' from ${owner} where id=${q(reserved.id)};`);
  denied(doFinish(reserved));
  const delivery=prepare('hidden-delivery-reservation');
  sql(`insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status)
    select org_id,customer_id,task_id,task_version,'telegram-feedback-send-'||id,repeat('a',64),repeat('b',64),'unknown' from ${owner} where id=${q(delivery.id)};`);
  denied(doFinish(delivery));
  const child=prepare('hidden-child');
  sql(`insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,status)
    select p.id,r.org_id,r.customer_id,r.task_id,r.task_version,'tank-cream-01',p.chat_hash,'hidden-child-'||r.id,repeat('a',64),'unknown'
    from ${owner} r join ambassadors_local_telegram.receipts p on p.customer_id=r.customer_id and p.idempotency_key='fr-parent-hidden-child-one' where r.id=${q(child.id)};`);
  denied(doFinish(child));
  const isolation=prepare('old-isolation');
  denied(doFinish(isolation),'CONFLICT','begin isolation level repeatable read;');
  denied(doFinish(isolation),'CONFLICT','begin isolation level serializable;');
  const consent=prepare('consent-race');
  const [,withdrawn]=await race(`select id from public.customers where id=${q(consent.customerId)} for update;`,
    `select ${doFinish(consent)};`,{duringWait:`update public.customers set consented=false where id=${q(consent.customerId)};`});
  assert.equal(commands(withdrawn)[0].reasonCode,'CONSENT_REQUIRED');assert.equal(commands(withdrawn)[0].state,'skipped');
  const changedTask=prepare('task-race');
  const [,stale]=await race(`select id from public.customers where id=${q(changedTask.customerId)} for update;`,
    `select ${doFinish(changedTask)};`,{duringWait:`select public.ambassadors_cancel_agent_task('northline',${q(changedTask.customerId)},${q(changedTask.taskId)},'{"expectedVersion":2,"idempotencyKey":"canonical-cancel-during-wait"}');`});
  assert.equal(commands(stale)[0].reasonCode,'STALE_RECOMMENDATION');
  const uncertainty=prepare('uncertainty-policy');
  sql(`update ${owner} set checkpoint=checkpoint||'{"modelStarted":true}' where id=${q(uncertainty.id)};update public.customers set consented=false where id=${q(uncertainty.customerId)};`);
  const held=command(doFinish(uncertainty));assert.equal(held.state,'needs_attention');assert.equal(held.reasonCode,'CONSENT_REQUIRED');
  sql("select public.fr_test_seed('accepted-proof');select public.fr_test_request('accepted-proof');");
  const proof=command("public.fr_test_prepare_proof('accepted-proof',true)");
  sql(`update public.customers set consented=false where id='fr-accepted-proof';update public.agent_tasks set checkpoint_json=jsonb_set(checkpoint_json,'{proposals,proposals}','[]') where id=${q(proof.taskId)};`);
  const accepted=JSON.parse(sql(`begin isolation level repeatable read;select ${finish(proof.commandId,proof.owner,proof.fence)};commit;`));
  assert.equal(accepted.state,'accepted');assert.equal(accepted.reasonCode,null,'Complete accepted evidence precedes empty classification and policy/isolation');
  const beforeRegression=snapshot();
  const legacy=readFileSync(`${root}/tests/server/telegram-feedback-regression.sql`,'utf8').replaceAll("'ambassadors_demo_20261028'",q(database));
  sql(legacy);assert.deepEqual(snapshot(),beforeRegression,'Existing nonempty feedback regression preserves every row');
  const beforeReinstall=snapshot();install(source);install(source);assert.deepEqual(snapshot(),beforeReinstall,'Reinstall changes no outcomes, leases or historical uncertainty');
  const finalFunctions=functions();for(const [name,body] of Object.entries(oldFunctions)) if(!name.startsWith('ambassadors_local_telegram_feedback_refresh_finish(')) assert.equal(finalFunctions[name],body,`Old function ${name} unchanged`);
  const signature='public.ambassadors_local_telegram_feedback_refresh_finish(uuid,uuid,bigint,text,text)';
  assert.equal(sql(`select not has_function_privilege('anon',${q(signature)},'execute') and not has_function_privilege('authenticated',${q(signature)},'execute') and has_function_privilege('service_role',${q(signature)},'execute');`),'t');
  const reset=readFileSync(`${root}/scripts/seed.sql`,'utf8').replace(/^begin;$/m,'').replace(/^commit;$/m,'');
  assert.equal(sql(`begin;${reset}select not exists(select 1 from ${owner});rollback;`),'t');assert.deepEqual(snapshot(),beforeReinstall,'Reset rollback preserves all original rows');
  console.log(JSON.stringify({verified:true,disposableDatabase:database,pinnedBaseline:baseline,canonicalCheckoutComposer:true,onlyFinishFunctionChanged:true,
    genuineExclusionToEmpty:true,explicitArrayValidation:true,priorEvidenceCannotDowngrade:true,acceptedProofFirst:true,twoConnectionRaces:races,
    freshPolicyAndTaskAfterCustomerWait:true,oldUncertaintyPreserved:true,existingFeedbackRegression:true,ACLs:true,reinstall:true,resetRollback:true,providers:0,models:0,syntheticAcceptedProofReceipts:true}));
} finally {
  for(const child of children) child.kill('SIGKILL');
  if(created) sql(`drop database ${database} with(force);`,'postgres');
  rmSync(scratch,{recursive:true,force:true});
}
