// Canonical SQL in one explicitly disposable database; no server or providers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_zapier_delay_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-merchant-delay-verifier-`);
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

async function concurrent(first, second, expectedError, mustWait = true) {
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
  if (mustWait) assert.ok(Date.now() - started >= 150, 'Second connection must wait for the held transaction.');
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
  assert.equal(installers.filter(name => name === 'local-zapier-order-events.sql').length, 1);
  assert.ok(installers.indexOf('local-recommendation-preview.sql') > installers.indexOf('local-customer-context.sql'));
  assert.ok(installers.indexOf('local-recommendation-preview.sql') > installers.indexOf('checkout-bundle'));
  const install = name => {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database))); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  };
  const baselineMerchantSql = execFileSync('git', ['show', 'c5ef57d221f36697d92f01de0ed700a1751bd706:scripts/local-zapier-order-events.sql'], { cwd: root, encoding: 'utf8', timeout: 10000 });
  for (const name of installers) {
    if (name === 'local-zapier-order-events.sql') sql(baselineMerchantSql.replaceAll("'ambassadors_demo_20261028'", q(database)));
    else install(name);
  }
  const oldPurchaseAt = new Date(Date.now() - 120000).toISOString();
  const oldPurchase = JSON.parse(sql(`update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
    update ambassadors_local_workflows.rules set enabled=true;
    insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values('md-upgrade','northline','Upgrade Customer','new','M',50000,true);
    insert into ambassadors_local_context.profiles(customer_id,org_id,source,message_preference) values('md-upgrade','northline','fixture','transactional');
    insert into public.customer_agents(org_id,customer_id,brain_revision) values('northline','md-upgrade',5);
    insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
      values('northline','md-upgrade',repeat('b',64),'399999999','399999999','customer_linked','active','transactional',1,clock_timestamp());
    select public.ambassadors_local_zapier_order_event('northline','purchase-upgrade-fixed','upgrade-order-fixed','md-upgrade','tee-black-01',1,3200,'USD',${q(oldPurchaseAt)},true,repeat('b',64));`));
  const oldReservation = JSON.parse(sql("update ambassadors_local_merchant.notifications set state='running',owner='00000000-0000-4000-8000-000000000001',fence=1,lease_until=clock_timestamp()+interval '120 seconds' where customer_id='md-upgrade' and workflow_id='purchase_confirmation';select public.ambassadors_local_merchant_order_confirmation_reserve(id,owner,fence) from ambassadors_local_merchant.notifications where customer_id='md-upgrade' and workflow_id='purchase_confirmation';"));
  assert.equal(oldReservation.newlyReserved, true);
  sql(`select public.ambassadors_local_merchant_order_confirmation_settle(${q(oldReservation.notification.id)},${q(oldReservation.owner)},${oldReservation.fence},${q(oldReservation.reservationId)},'accepted','8501',null);
    select public.ambassadors_local_merchant_order_finish(${q(oldReservation.notification.id)},${q(oldReservation.owner)},${oldReservation.fence},'accepted',null);`);
  const oldEvidence = sql("select jsonb_build_object('reservations',(select jsonb_agg(to_jsonb(q) order by id) from ambassadors_local_merchant.reservations q),'evidence',(select jsonb_agg(to_jsonb(e) order by reservation_id,status) from ambassadors_local_merchant.evidence e));");
  install('local-zapier-order-events.sql');
  assert.equal(sql("select jsonb_build_object('reservations',(select jsonb_agg(to_jsonb(q) order by id) from ambassadors_local_merchant.reservations q),'evidence',(select jsonb_agg(to_jsonb(e) order by reservation_id,status) from ambassadors_local_merchant.evidence e));"), oldEvidence, 'Old reservation hashes/evidence stay exact.');
  assert.equal(sql("select ambassadors_local_merchant.delivery_proven(n) from ambassadors_local_merchant.notifications n where customer_id='md-upgrade' and workflow_id='purchase_confirmation';"), 't');
  const oldSources = JSON.parse(sql("select public.ambassadors_local_merchant_order_reply_sources(repeat('b',64),encode(public.digest('399999999','sha256'),'hex'),'8501');"));
  assert.equal(oldSources.length, 1);assert.equal(oldSources[0].kind, 'merchant_order_confirmation');assert.equal(oldSources[0].id, oldReservation.reservationId);
  assert.deepEqual(JSON.parse(sql(`select public.ambassadors_local_zapier_order_event('northline','purchase-upgrade-fixed','upgrade-order-fixed','md-upgrade','tee-black-01',1,3200,'USD',${q(oldPurchaseAt)},false,null);`)), oldPurchase);
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delays;"), '0', 'Upgrade never backfills delays.');
  const oldReply = JSON.parse(sql("select public.ambassadors_local_customer_reply_intake(repeat('b',64),9851,'399999999','399999999','8502','8501',true,true,'Historical confirmation reply.');"));
  assert.equal(oldReply.disposition, 'accepted');
  let socketGuard = false;
  try {
    execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      input: readFileSync(`${root}/scripts/local-zapier-order-events.sql`, 'utf8').replaceAll("'ambassadors_demo_20261028'", q(database)),
      env: { ...env, PGHOST: '/tmp' }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    const detail = error.stderr?.toString() || '';
    if (detail.includes('Merchant order storage requires the isolated loopback database on port 54329')) socketGuard = true;
    else if (!detail.includes('No such file or directory')) throw error;
  }
  assert.ok(socketGuard, 'Local Unix-socket installation must be rejected.');
  const fixture = readFileSync(`${root}/tests/server/fixtures/zapier-shipment-delay-regression.sql`, 'utf8');
  sql(fixture);
  install('local-zapier-order-events.sql');
  sql(fixture);
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delays;"), '0', 'Fixture rollback and reinstall never backfill delays.');
  sql("update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);");
  const raceLabels = ['purchase-arrival','delay-arrival','event-race','different-race','reserve-race','evidence-race','contact-race','preference-race','old-snapshot','reset','service'];
  for (const label of raceLabels) sql(`select public.md_test_customer(${q(label)});`);
  const purchaseTime = new Date(Date.now() - 120000).toISOString();
  const delayTime = new Date(Date.parse(purchaseTime) + 60000).toISOString();
  const ingest = label => `select public.ambassadors_local_zapier_shipment_delay_event('northline','delay-arrival-event-${label}','md-order-${label}',${q(delayTime)},true,repeat('b',64));`;
  await concurrent(`begin;select public.md_test_purchase('purchase-arrival',${q(purchaseTime)});select 'LOCKED';select pg_sleep(0.3);commit;`, ingest('purchase-arrival'));
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delays where customer_id='md-purchase-arrival';"), '1');
  await concurrent(`begin;${ingest('delay-arrival')}select 'LOCKED';select pg_sleep(0.3);commit;`, `select public.md_test_purchase('delay-arrival',${q(purchaseTime)});`);
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delay_events where event_id='delay-arrival-event-delay-arrival';"), '0', 'Missing fact leaves no consumed event.');
  assert.equal(JSON.parse(sql(ingest('delay-arrival'))).status, 'recorded', 'Same event retries after purchase arrival.');
  for (const label of raceLabels.slice(2)) sql(`select public.md_test_purchase(${q(label)});`);
  await concurrent("begin;select public.md_test_delay('event-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.md_test_delay('event-race');");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delay_events where customer_id='md-event-race';"), '1');
  await concurrent("begin;select public.md_test_delay('different-race','one');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.md_test_delay('different-race','two');");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delays where customer_id='md-different-race';"), '1');
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delay_events where customer_id='md-different-race';"), '2');
  for (const label of ['reserve-race','evidence-race','contact-race','preference-race','old-snapshot','reset']) sql(`select public.md_test_delay(${q(label)});select public.md_test_start(${q(label)});`);
  await concurrent("begin;select public.md_test_reserve('reserve-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.md_test_reserve('reserve-race');");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.notifications n on n.id=q.notification_id where n.customer_id='md-reserve-race';"), '1');
  sql("select public.md_test_reserve('evidence-race');");
  await concurrent("begin;select public.md_test_settle('evidence-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.md_test_settle('evidence-race');");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.evidence e join ambassadors_local_merchant.reservations q on q.id=e.reservation_id join ambassadors_local_merchant.notifications n on n.id=q.notification_id where n.customer_id='md-evidence-race' and e.status='accepted';"), '1');
  await concurrent("begin;update ambassadors_local_contacts.contacts set revision=2 where customer_id='md-contact-race';select 'LOCKED';select pg_sleep(0.3);commit;", "select public.md_test_reserve('contact-race');");
  await concurrent("begin;select public.ambassadors_local_context_preference('northline','md-preference-race','none','merchant-delay-preference-race');select 'LOCKED';select pg_sleep(0.3);commit;", "select public.md_test_reserve('preference-race');");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.notifications n on n.id=q.notification_id where n.customer_id in('md-contact-race','md-preference-race');"), '0');
  sql("begin isolation level repeatable read;select public.md_test_denied('select public.md_test_reserve(''old-snapshot'')','CONFLICT');select public.md_test_denied('select public.ambassadors_local_merchant_order_guard(id,owner,fence) from ambassadors_local_merchant.notifications where customer_id=''md-old-snapshot'' and workflow_id=''shipment_delay_update''','CONFLICT');rollback;");
  sql("set role service_role;select public.md_test_delay('service');");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delays where customer_id='md-service';"), '1');
  sql('begin;' + readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, '') + "select public.md_test_assert(not exists(select 1 from ambassadors_local_merchant.delays) and not exists(select 1 from ambassadors_local_merchant.delay_events),'reset clears private delay data');rollback;");
  assert.equal(sql("select count(*) from ambassadors_local_merchant.delays where customer_id='md-service';"), '1');
  assert.equal(sql("select count(*) from public.orders;"), '0', 'Merchant delays create no canonical order.');
  assert.equal(sql("select count(*) from public.agent_tasks;"), '0', 'Merchant delays create no task.');
  assert.equal(sql("select count(*) from ambassadors_local_reasoning.receipts;"), '0', 'Merchant delays create no model receipt.');
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, canonicalMigrations: true,
    truePreC38Upgrade: true, historicalHashEvidenceReplayReply: true, noBackfill: true, reinstall: true,
    atomicRollback: true, lateAcceptanceAndUnknown: true, acceptedReplyAndOperatorThread: true,
    twoConnectionRaces: 8, missingFactRetry: true, oldSnapshotDenied: true, serviceRole: true, canonicalReset: true, providers: 0 }));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir, { recursive: true, force: true });
}
