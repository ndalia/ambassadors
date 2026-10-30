// Canonical SQL in one explicitly disposable database; no server or providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_shipment_delay_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-delay-verifier-`);
const emptyConfig = `${privateDir}/empty`;
writeFileSync(emptyConfig, '', { mode: 0o600 });
// Do not inherit connection credentials, service definitions or a password file.
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329',
  PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3',
  PGGSSENCMODE: 'disable', PGPASSFILE: emptyConfig, PGSERVICEFILE: emptyConfig };
const q = value => `'${String(value).replaceAll("'", "''")}'`;
function sql(input, target = database) {
  try {
    return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(-1800) || 'psql unavailable'}`);
  }
}

async function concurrent(first, second, expectedError) {
  const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let errors = '';
  const locked = new Promise((resolve, reject) => {
    child.stdout.on('data', data => { output += data; if (output.includes('LOCKED')) resolve(); });
    child.stderr.on('data', data => { errors += data; });
    child.on('error', reject);
    child.on('exit', code => { if (!output.includes('LOCKED')) reject(new Error(`No barrier: ${code} ${errors}`)); });
  });
  const done = new Promise((resolve, reject) => child.on('exit', code => code === 0 ? resolve() : reject(new Error(errors))));
  child.stdin.end(first);
  await locked;
  const started = Date.now();
  let failure;
  try { sql(second); } catch (error) { failure = error; }
  if (expectedError) assert.ok(failure?.message.includes(expectedError), `Expected ${expectedError}; got ${failure?.message || 'success'}`);
  else if (failure) throw failure;
  assert.ok(Date.now() - started >= 150, 'Second connection must wait for the held transaction.');
  await done;
}

let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable target must not already exist.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in('anon','authenticated','service_role');", 'postgres'), 't', 'Requires existing canonical local roles.');
  sql(`create database ${database};`, 'postgres');
  created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort()
      .map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)]
    .map(match => match[1] || 'checkout-bundle');
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  assert.equal(installers.filter(name => name === 'local-workflow-jobs.sql').length, 1);
  assert.ok(installers.indexOf('local-workflow-jobs.sql') > installers.indexOf('checkout-bundle'));
  assert.ok(installers.indexOf('local-customer-replies.sql') > installers.indexOf('local-workflow-jobs.sql'));
  const install = name => {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  };
  for (const name of installers) {
    if (name === 'local-workflow-jobs.sql') {
      sql(`insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values('36000000-0000-4000-8000-000000000001','northline','maya','Historical delay fixture','customer','completed');
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
          values('36000000-0000-4000-8000-000000000002','northline','maya','tee-black-01','36000000-0000-4000-8000-000000000001',1,3200,3200,'simulated_completed','delay-history-order');
        insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values('36000000-0000-4000-8000-000000000003','northline','36000000-0000-4000-8000-000000000001','36000000-0000-4000-8000-000000000002','simulated_order',
          '{"id":"36000000-0000-4000-8000-000000000003","runId":"36000000-0000-4000-8000-000000000001","productId":"tee-black-01","totalCents":3200}');
        select public.ambassadors_local_recovery_case_report('northline','operator_demo','36000000-0000-4000-8000-000000000002','Historical private delay evidence','delay-history-report');`);
    }
    install(name);
  }
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.jobs where source_case_id is not null;"), '0', 'No historical backfill.');
  let socketGuard = false;
  try {
    execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      input: readFileSync(`${root}/scripts/local-workflow-jobs.sql`, 'utf8').replaceAll("'ambassadors_demo_20261028'", q(database)),
      env: { ...env, PGHOST: '/tmp' }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error.stderr?.toString() || '';
    if (detail.includes('Workflow jobs require the isolated loopback demo database')) socketGuard = true;
    else if (!detail.includes('No such file or directory')) throw error;
  }
  assert.ok(socketGuard, 'Local Unix-socket installation must be rejected.');
  const fixture = readFileSync(`${root}/tests/server/fixtures/shipment-delay-regression.sql`, 'utf8');
  sql(fixture);
  const currentJobsSql = readFileSync(`${root}/scripts/local-workflow-jobs.sql`, 'utf8');
  const brokenJobsSql = currentJobsSql.replace("if exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id\n      and not(status='sending' and reservation_owner=p_owner and reservation_fence=p_fence)) then", "if exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id) then");
  assert.notEqual(brokenJobsSql, currentJobsSql, 'The disposable red variant must remove only same-attempt authorization.');
  sql(brokenJobsSql.replaceAll("'ambassadors_demo_20261028'", q(database)));
  assert.throws(() => sql(fixture), /own sending reservation passes beforeEffect guard/);
  console.log('REPRODUCED: the prior guard blocked its own fresh sending reservation.');
  install('local-workflow-jobs.sql');
  sql(fixture);
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.jobs where source_case_id is not null;"), '0', 'Reinstall does not backfill.');
  sql("update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);");
  for (const label of ['report-race','exact-report-race','reserve-race','settle-race','cancel-race','contact-race','preference-race','old-snapshot','reset']) sql(`select public.delay_test_order(${q(label)});`);
  await concurrent("begin;select public.delay_test_report('report-race','race-report-first');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_report('report-race','race-report-second');");
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.jobs where customer_id='sd-report-race';"), '1');
  assert.equal(sql("select count(*) from ambassadors_local_recovery.audit a join ambassadors_local_recovery.cases c on c.id=a.case_id where c.customer_id='sd-report-race' and a.action='reported';"), '1');
  sql("select public.delay_test_report('report-race','race-report-first');");
  assert.equal(sql("select count(*) from public.mutation_receipts where action='recovery_report' and idempotency_key in('race-report-first','race-report-second');"), '2');
  await concurrent("begin;select public.delay_test_report('exact-report-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_report('exact-report-race');");
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.jobs where customer_id='sd-exact-report-race';"), '1');
  assert.equal(sql("select count(*) from public.mutation_receipts where action='recovery_report' and idempotency_key='delay-report-exact-report-race';"), '1');
  for (const label of ['reserve-race','settle-race','cancel-race','contact-race','preference-race','old-snapshot','reset']) sql(`select public.delay_test_report(${q(label)});select public.delay_test_start(${q(label)});`);
  await concurrent("begin;select public.delay_test_reserve('reserve-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_reserve('reserve-race');");
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.delay_deliveries where customer_id='sd-reserve-race';"), '1');
  sql("select public.delay_test_reserve('settle-race');select public.delay_test_reserve('cancel-race');");
  await concurrent("begin;select public.delay_test_settle('settle-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_reserve('settle-race');");
  assert.equal(sql("select status from ambassadors_local_workflow_jobs.delay_deliveries where customer_id='sd-settle-race';"), 'accepted');
  await concurrent("begin;update ambassadors_local_workflow_jobs.jobs set state='cancelled',fence=fence+1,lease_owner=null,lease_until=null where customer_id='sd-cancel-race';select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_settle('cancel-race');");
  assert.equal(sql("select status from ambassadors_local_workflow_jobs.delay_deliveries where customer_id='sd-cancel-race';"), 'accepted');
  await concurrent("begin;update ambassadors_local_contacts.contacts set revision=2 where customer_id='sd-contact-race';select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_reserve('contact-race');", 'CONSENT_REQUIRED');
  await concurrent("begin;select public.ambassadors_local_context_preference('northline','sd-preference-race','none','delay-preference-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.delay_test_reserve('preference-race');", 'CONSENT_REQUIRED');
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.delay_deliveries where customer_id in('sd-contact-race','sd-preference-race');"), '0');
  sql("begin isolation level repeatable read;select public.delay_test_denied('select public.delay_test_reserve(''old-snapshot'')','CONFLICT');select public.delay_test_denied('select public.ambassadors_local_workflow_job_guard(id,lease_owner,fence,''policy'') from ambassadors_local_workflow_jobs.jobs where customer_id=''sd-old-snapshot''','CONFLICT');rollback;");
  sql("select public.delay_test_reserve('reset');");
  sql('begin;' + readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, '') + "select public.delay_test_assert(not exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries),'reset clears private deliveries');rollback;");
  assert.equal(sql("select count(*) from ambassadors_local_workflow_jobs.delay_deliveries where customer_id='sd-reset';"), '1');
  assert.equal(sql("select count(*) from public.agent_tasks;"), '0', 'Delay processing creates no agent task.');
  assert.equal(sql("select count(*) from ambassadors_local_reasoning.receipts;"), '0', 'Delay processing creates no model receipt.');
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, canonicalMigrations: true,
    canonicalLauncherOrder: true, noBackfill: true, reinstall: true, transactionalAndPromotionalBoundaries: true,
    twoConnectionRaces: 7, beforeEffectRedGreen: true, oldSnapshotDenied: true, acceptedReplyAndOperatorThread: true, canonicalReset: true, providers: 0 }));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir, { recursive: true, force: true });
}
