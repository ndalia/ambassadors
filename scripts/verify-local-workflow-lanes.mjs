// Canonical local SQL only. This verifier owns one absent, fixed disposable DB.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const database = 'ambassadors_workflow_lanes_test';
const baseline = '37a6dfdd9924b96c09dd531bd5c72e1f4825e617';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database]);
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-workflow-lanes-`);
const emptyConfig = `${privateDir}/empty`;
writeFileSync(emptyConfig, '', { mode: 0o600 });
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: emptyConfig, PGSERVICEFILE: emptyConfig };
const q = value => `'${String(value).replaceAll("'", "''")}'`;
const ownerA = '42000000-0000-4000-8000-000000000001';
const ownerB = '42000000-0000-4000-8000-000000000002';
function sql(input, target = database) {
  try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input,
    env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch (error) { throw new Error(`Disposable SQL failed: ${error.stderr?.toString().slice(-2500) || 'psql unavailable'}`); }
}
const families = {
  canonical: { table: 'ambassadors_local_workflow_jobs.jobs', claim: 'ambassadors_local_workflow_jobs_claim', shape: 'job', owner: 'lease_owner', fixture: 'wl_test_canonical', maximumLease: 180 },
  merchant: { table: 'ambassadors_local_merchant.notifications', claim: 'ambassadors_local_merchant_order_claim', shape: 'notification', owner: 'owner', fixture: 'wl_test_merchant', maximumLease: 600 },
};
const predicate = lane => lane === 'transactional' ? "workflow_id in ('purchase_confirmation','shipment_delay_update')" : "workflow_id in ('personalized_followup','shipment_recovery_offer')";
const claim = (family, lane, owner = ownerA) => lane === 'all'
  ? `public.${families[family].claim}(${q(owner)})` : `public.${families[family].claim}_lane(${q(owner)},120,${q(lane)})`;
const seed = (family, label, unbound = false) => `select public.${families[family].fixture}(${q(label)},${unbound});`;
const quiet = 'select public.wl_test_quiet();';
function snapshot() {
  const tables = JSON.parse(sql("select jsonb_agg(format('%I.%I',schemaname,tablename) order by schemaname,tablename) from pg_tables where schemaname not in ('pg_catalog','information_schema') and schemaname not like 'pg_%';"));
  return Object.fromEntries(tables.map(table => [table, sql(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) from ${table} t;`)]));
}
let races = 0;
async function concurrent(first, second) {
  const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let errors = '';
  const barrier = new Promise((resolve, reject) => {
    child.stdout.on('data', data => { output += data; if (output.includes('LOCKED')) resolve(); });
    child.stderr.on('data', data => { errors += data; }); child.on('error', reject);
    child.on('exit', code => { if (!output.includes('LOCKED')) reject(new Error(`No transaction barrier: ${code} ${errors}`)); });
  });
  const done = new Promise((resolve, reject) => child.on('exit', code => code === 0 ? resolve() : reject(new Error(errors))));
  child.stdin.end(first); await barrier;
  const started = Date.now();
  let secondResult;
  try {
    secondResult = sql(`set statement_timeout='250ms';${second}`);
    assert.ok(Date.now() - started < 600, 'Independent/skip-locked claim must not wait for the held transaction.');
  } finally { await done; }
  races++;
  const firstResult = JSON.parse(output.split('\n').find(line => line.startsWith('CLAIM:')).slice(6));
  return [firstResult, JSON.parse(secondResult || 'null')];
}
let created = false;
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable DB must not already exist.');
  assert.equal(sql("select count(*)=3 from pg_roles where rolname in ('anon','authenticated','service_role');", 'postgres'), 't');
  sql(`create database ${database};`, 'postgres'); created = true;
  sql('create schema auth;create table auth.users(id uuid primary key);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id));'
    + readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n'));
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/sql\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|sql\(composeLocalCheckoutInstall\(root\)\);/g)].map(match => match[1] || 'checkout-bundle');
  const affected = ['local-workflow-jobs.sql', 'local-zapier-order-events.sql', 'local-worker-health.sql'];
  assert.equal(installers.filter(name => name === 'checkout-bundle').length, 1);
  for (const name of affected) assert.equal(installers.filter(item => item === name).length, 1);
  const old = Object.fromEntries(affected.map(name => [name, execFileSync('git', ['show', `${baseline}:scripts/${name}`], { cwd: root, encoding: 'utf8', timeout: 10000 })]));
  const install = (name, body) => sql((body ?? (name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8'))).replaceAll("'ambassadors_demo_20261028'", q(database)));
  for (const name of installers) install(name, old[name]);
  for (const [name, originalDatabase] of [['shipment-delay-regression.sql', 'ambassadors_shipment_delay_test'], ['zapier-shipment-delay-regression.sql', 'ambassadors_zapier_delay_test']]) {
    const source = readFileSync(`${root}/tests/server/fixtures/${name}`, 'utf8'); const parts = source.split('\nbegin;');
    assert.ok(parts.length > 1, 'Only the safe helper prefix may be reused.');
    sql(parts[0].replaceAll(originalDatabase, database));
  }
  sql(readFileSync(`${root}/tests/server/fixtures/workflow-lanes.sql`, 'utf8'));
  sql("update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);update ambassadors_local_workflows.rules set enabled=true;");
  const oldReport = sql("select public.delay_test_order('upgrade-proof');select public.delay_test_report('upgrade-proof');").split('\n').at(-1);
  const canonicalProofClaim = JSON.parse(sql(`select public.ambassadors_local_workflow_jobs_claim(${q(ownerA)});`));
  assert.equal(canonicalProofClaim.job.workflowId, 'shipment_delay_update');
  sql("select public.delay_test_reserve('upgrade-proof');select public.delay_test_settle('upgrade-proof');");
  const oldPurchase = JSON.parse(sql("select public.md_test_customer('upgrade-proof','proactive');select public.md_test_purchase('upgrade-proof',clock_timestamp()-interval '2 minutes');").split('\n').at(-1));
  sql("select public.md_test_delay('upgrade-proof','first',interval '1 minute');select public.md_test_start('upgrade-proof');select public.md_test_reserve('upgrade-proof');select public.md_test_settle('upgrade-proof');");
  sql(seed('canonical', 'upgrade-active'));
  const activeCanonical = JSON.parse(sql(`select public.ambassadors_local_workflow_jobs_claim(${q(ownerB)});`));
  const activeMerchant = JSON.parse(sql(`select public.ambassadors_local_merchant_order_claim(${q(ownerB)});`));
  assert.equal(activeCanonical.job.workflowId, 'purchase_confirmation'); assert.ok(activeMerchant.notification.id);
  sql(`select public.ambassadors_local_worker_heartbeat(${q(ownerA)},1,false,1,'{"queue":"purchase_workflow","outcome":"processed","errorCode":null}');`);
  const beforeUpgrade = snapshot();
  for (let round = 0; round < 2; round++) {
    for (const name of affected) install(name);
    assert.deepEqual(snapshot(), beforeUpgrade, 'Upgrade/reinstall preserves every business row, active lease, receipt and evidence byte.');
  }
  assert.deepEqual(JSON.parse(sql(`select ambassadors_local_workflow_jobs.context(j) from ambassadors_local_workflow_jobs.jobs j where id=${q(activeCanonical.job.id)};`)), activeCanonical);
  assert.deepEqual(JSON.parse(sql(`select ambassadors_local_merchant.claim_dto(n,n.owner) from ambassadors_local_merchant.notifications n where id=${q(activeMerchant.notification.id)};`)), activeMerchant);
  assert.equal(sql("select public.delay_test_report('upgrade-proof');"), oldReport);
  assert.deepEqual(JSON.parse(sql(`select public.md_test_purchase('upgrade-proof',${q(oldPurchase.occurredAt)});`)), oldPurchase);
  assert.equal(sql("select ambassadors_local_workflow_jobs.delivery_proven(j) from ambassadors_local_workflow_jobs.jobs j where customer_id='sd-upgrade-proof';"), 't');
  assert.equal(sql("select ambassadors_local_merchant.delivery_proven(n) from ambassadors_local_merchant.notifications n where customer_id='md-upgrade-proof' and workflow_id='shipment_delay_update';"), 't');
  console.log('Pinned pre-C42 upgrade and second install preserve active leases, canonical/merchant proof, and exact source replay.');

  for (const family of Object.keys(families)) {
    const config = families[family];
    for (const lane of ['transactional', 'recommendation']) {
      sql(`begin;${quiet}${seed(family, `class-${family}-${lane}`)}do $$declare r jsonb;seen text[]:='{}';begin
        loop r:=${claim(family, lane)};exit when r is null;seen:=array_append(seen,r->${q(config.shape)}->>'workflowId');end loop;
        perform public.wl_test_assert((select array_agg(x order by x) from unnest(seen) x)=array[${(lane === 'transactional' ? ['purchase_confirmation', 'shipment_delay_update'] : family === 'canonical' ? ['personalized_followup', 'shipment_recovery_offer'] : ['personalized_followup']).map(q).join(',')}], 'each kind belongs to exactly one lane');end $$;rollback;`);
      const other = lane === 'transactional' ? 'recommendation' : 'transactional';
      for (const state of ['queued', 'unbound', 'expired', 'expired-ambiguous', 'attention-ambiguous']) {
        const shape = state === 'queued' ? '' : state === 'unbound' ? `state='queued'` : family === 'canonical'
          ? `state=${q(state === 'attention-ambiguous' ? 'needs_attention' : 'running')},lease_owner=${q(ownerB)},lease_until=clock_timestamp()-interval '1 second',fence=1,attempt=1,delivery_started=${state.includes('ambiguous')},reason_code=${state === 'attention-ambiguous' ? "'EXPIRED_PROVIDER_STEP'" : 'null'}`
          : `state=${q(state === 'attention-ambiguous' ? 'needs_attention' : 'running')},owner=${q(ownerB)},lease_until=clock_timestamp()-interval '1 second',fence=1,attempt=1,checkpoint=checkpoint||jsonb_build_object('deliveryStarted',${state.includes('ambiguous')}),reason_code=${state === 'attention-ambiguous' ? "'PROVIDER_OUTCOME_UNKNOWN'" : 'null'}`;
        sql(`begin;${quiet}${seed(family, `isolate-${family}-${lane}-${state}`)}${state === 'unbound' ? seed(family, `unbound-${family}-${lane}`, true) : ''}${shape ? `update ${config.table} set ${shape} where ${predicate(other)}${state === 'unbound' ? ' and contact_id is null' : ''};` : ''}
          do $$declare before jsonb;r jsonb;begin before:=public.wl_test_snapshot(${q(family)},${q(other)});r:=${claim(family, lane)};
          perform public.wl_test_assert(r is not null,'requested lane claims real work');perform public.wl_test_assert(public.wl_test_snapshot(${q(family)},${q(other)})=before,'opposite rows/events/proof/recovery timestamps unchanged');end $$;rollback;`);
      }
    }
    for (const lane of [null, '', 'all', 'unsupported']) sql(`select public.wl_test_denied(${q(`select public.${config.claim}_lane('${ownerA}',120,${lane === null ? 'null' : q(lane)})`)},'INVALID_INPUT');`);
    for (const lease of ['null', '29', String(config.maximumLease + 1)]) {
      sql(`select public.wl_test_denied(${q(`select public.${config.claim}_lane('${ownerA}',${lease},'transactional')`)},'INVALID_INPUT');`);
      sql(`select public.wl_test_denied(${q(`select public.${config.claim}('${ownerA}',${lease})`)},'INVALID_INPUT');`);
    }
    sql(`select public.wl_test_denied(${q(`select public.${config.claim}_lane(null,120,'transactional')`)},'INVALID_INPUT');`);
    sql(`begin;${quiet}${seed(family, `generic-${family}`)}do $$declare r jsonb;begin r:=${claim(family, 'all')};
      perform public.wl_test_assert(r is not null,'legacy default-lease generic claim remains available');
      perform public.wl_test_assert((select lease_until between clock_timestamp()+interval '119 seconds' and clock_timestamp()+interval '121 seconds' from ${config.table} where id=(r->${q(config.shape)}->>'id')::uuid),'legacy lease remains 120 seconds');end $$;rollback;`);
  }
  console.log('All seven workflow kinds, both lane directions, twenty opposite-state snapshots, generic defaults and invalid inputs pass.');

  // Real accepted receipts, not accepted wrapper flags, drive recovery after permission withdrawal.
  for (const family of Object.keys(families)) {
    const config = families[family];
    const prepare = family === 'canonical' ? "select public.delay_test_order('late-proof');select public.delay_test_report('late-proof');select public.delay_test_start('late-proof');select public.delay_test_reserve('late-proof');select public.delay_test_settle('late-proof');"
      : "select public.md_test_customer('late-proof');select public.md_test_purchase('late-proof');select public.md_test_delay('late-proof');select public.md_test_start('late-proof');select public.md_test_reserve('late-proof');select public.md_test_settle('late-proof');";
    const customer = family === 'canonical' ? 'sd-late-proof' : 'md-late-proof';
    for (const recoveryLane of ['transactional', 'all']) sql(`begin;${quiet}${prepare}update ${config.table} set state='needs_attention',${config.owner}=null,lease_until=null,${family === 'canonical' ? "delivery_started=true,reason_code='EXPIRED_PROVIDER_STEP'" : "checkpoint=checkpoint||'{\"deliveryStarted\":true}',reason_code='PROVIDER_OUTCOME_UNKNOWN'"} where customer_id=${q(customer)} and workflow_id='shipment_delay_update';
      update public.customers set consented=false where id=${q(customer)};update ambassadors_local_context.profiles set message_preference='none' where customer_id=${q(customer)};
      do $$declare before jsonb;r jsonb;begin before:=public.wl_test_snapshot(${q(family)},'transactional');r:=${claim(family, 'recommendation')};
      perform public.wl_test_assert(public.wl_test_snapshot(${q(family)},'transactional')=before,'opposite late proof is untouched');r:=${claim(family, recoveryLane)};
      perform public.wl_test_assert((select state='accepted' from ${config.table} where customer_id=${q(customer)} and workflow_id='shipment_delay_update'),'saved accepted proof reconciles before withdrawn policy');end $$;rollback;`);
    const unknown = prepare.replace(/select public\.(delay|md)_test_settle\('late-proof'\);/, family === 'canonical' ? "select public.delay_test_settle('late-proof','unknown',null);" : "select public.md_test_settle('late-proof','unknown',null);");
    sql(`begin;${quiet}${unknown}update ${config.table} set lease_until=clock_timestamp()-interval '1 second' where customer_id=${q(customer)} and workflow_id='shipment_delay_update';
      select ${claim(family, 'transactional')};do $$declare before jsonb;r jsonb;begin
      perform public.wl_test_assert((select state='needs_attention' from ${config.table} where customer_id=${q(customer)} and workflow_id='shipment_delay_update'),'unknown remains blocked');
      before:=${family === 'canonical' ? "(select to_jsonb(d) from ambassadors_local_workflow_jobs.delay_deliveries d where customer_id='sd-late-proof')" : "(select jsonb_build_object('reservation',to_jsonb(q),'evidence',(select jsonb_agg(to_jsonb(e)) from ambassadors_local_merchant.evidence e where e.reservation_id=q.id)) from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.notifications n on n.id=q.notification_id where n.customer_id='md-late-proof' and n.workflow_id='shipment_delay_update')"};
      r:=${claim(family, 'all')};perform public.wl_test_assert(before=${family === 'canonical' ? "(select to_jsonb(d) from ambassadors_local_workflow_jobs.delay_deliveries d where customer_id='sd-late-proof')" : "(select jsonb_build_object('reservation',to_jsonb(q),'evidence',(select jsonb_agg(to_jsonb(e)) from ambassadors_local_merchant.evidence e where e.reservation_id=q.id)) from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.notifications n on n.id=q.notification_id where n.customer_id='md-late-proof' and n.workflow_id='shipment_delay_update')"},'generic recovery preserves unknown reservation identity/evidence');end $$;rollback;`);
  }
  sql(`begin;${quiet}${seed('canonical', 'offer-proof')}update ambassadors_local_workflow_jobs.jobs set state='running',lease_owner=${q(ownerA)},fence=1,attempt=1,lease_until=clock_timestamp()+interval '120 seconds' where customer_id='wl-offer-proof' and workflow_id='shipment_recovery_offer';
    select public.wl_test_offer_reserve('wl-offer-proof');select public.wl_test_offer_settle('wl-offer-proof');update ambassadors_local_workflow_jobs.jobs set state='needs_attention',lease_owner=null,lease_until=null,reason_code='EXPIRED_PROVIDER_STEP' where customer_id='wl-offer-proof' and workflow_id='shipment_recovery_offer';
    update public.customers set consented=false where id='wl-offer-proof';do $$declare before jsonb;r jsonb;begin before:=public.wl_test_snapshot('canonical','recommendation');r:=${claim('canonical', 'transactional')};perform public.wl_test_assert(public.wl_test_snapshot('canonical','recommendation')=before,'transactional lane does not reconcile accepted recovery offer');r:=${claim('canonical', 'recommendation')};perform public.wl_test_assert((select state='accepted' from ambassadors_local_workflow_jobs.jobs where customer_id='wl-offer-proof' and workflow_id='shipment_recovery_offer'),'recovery offer proof recovered before consent');end $$;rollback;`);

  for (const family of Object.keys(families)) {
    const config = families[family];
    for (const heldLane of ['transactional', 'recommendation']) {
      const otherLane = heldLane === 'transactional' ? 'recommendation' : 'transactional';
      sql(quiet + seed(family, `race-opposite-${family}-${heldLane}`));
      const [first, second] = await concurrent(`begin;select 'CLAIM:'||${claim(family, heldLane)}::text;select 'LOCKED';select pg_sleep(0.8);commit;`, `select ${claim(family, otherLane, ownerB)};`);
      assert.ok(first[config.shape].id !== second[config.shape].id);
    }
    for (const [firstLane, secondLane] of [['transactional', 'all'], ['all', 'transactional'], ['transactional', 'transactional']]) {
      sql(quiet + seed(family, `race-${family}-${firstLane}-${secondLane}`) + `update ${config.table} set state='cancelled' where workflow_id<>'purchase_confirmation';`);
      const [reserved, skipped] = await concurrent(`begin;select 'CLAIM:'||${claim(family, firstLane)}::text;select 'LOCKED';select pg_sleep(0.8);commit;`, `select ${claim(family, secondLane, ownerB)};`);
      assert.ok(reserved[config.shape].id); assert.equal(skipped, null, 'Concurrent same/generic lane must skip the held only candidate.');
      const lease = JSON.parse(sql(`select jsonb_build_object('owner',${config.owner},'attempt',attempt,'fence',fence) from ${config.table} where id=${q(reserved[config.shape].id)};`));
      assert.deepEqual(lease, { owner: ownerA, attempt: 1, fence: 1 });
      assert.equal(sql(`select ${claim(family, 'all', ownerB)};`), '', 'An active lease cannot be claimed again.');
    }
  }
  console.log(`${races} real held-transaction claim races pass without blocking or double leasing.`);

  sql(`begin;${quiet}${seed('canonical', 'health')}${seed('merchant', 'health')}do $$declare before jsonb;h jsonb;p uuid:='42000000-0000-4000-8000-000000000009';n integer:=0;label text;row_before jsonb;begin
    before:=public.ambassadors_local_worker_health()->'queues';perform public.wl_test_assert(jsonb_array_length(before)=5,'five aggregate raw queues');
    perform public.wl_test_assert((select (x->>'queued')::integer=4 from jsonb_array_elements(before) x where x->>'id'='purchase_workflow'),'canonical four aggregate queued');
    perform public.wl_test_assert((select (x->>'queued')::integer=3 from jsonb_array_elements(before) x where x->>'id'='merchant_order'),'merchant three aggregate queued');
    foreach label in array array['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience','purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation'] loop
      n:=n+1;perform public.ambassadors_local_worker_heartbeat(p,n,false,n,jsonb_build_object('queue',label,'outcome','processed','errorCode',null));h:=public.ambassadors_local_worker_health();
      perform public.wl_test_assert(h->'lastDispatch'->>'queue'=label and h->'queues'=before,'new/legacy dispatch roundtrip leaves raw counts unchanged');
      select to_jsonb(r) into row_before from ambassadors_local_worker_health.processes r where id=p;
      perform public.ambassadors_local_worker_heartbeat(p,n,false,n,jsonb_build_object('queue',label,'outcome','processed','errorCode',null));
      perform public.wl_test_assert((select to_jsonb(r)=row_before from ambassadors_local_worker_health.processes r where id=p),'exact heartbeat replay does not renew timestamps');
    end loop;
    perform public.wl_test_denied(format('select public.ambassadors_local_worker_heartbeat(%L,10,false,10,%L)',p,'{"queue":"unsupported","outcome":"processed","errorCode":null}'),'INVALID_INPUT');end $$;rollback;`);
  for (const family of Object.keys(families)) {
    const signature = `public.${families[family].claim}_lane(uuid,integer,text)`;
    assert.equal(sql(`select not has_function_privilege('anon',${q(signature)},'execute') and not has_function_privilege('authenticated',${q(signature)},'execute') and has_function_privilege('service_role',${q(signature)},'execute');`), 't');
    sql(`begin;${quiet}${seed(family, `service-${family}`)}set local role service_role;select ${claim(family, 'transactional')};rollback;`);
  }
  const beforeReset = snapshot();
  sql('begin;' + readFileSync(`${root}/scripts/seed.sql`, 'utf8').replace(/^begin;$/m, '').replace(/^commit;$/m, '') + "select public.wl_test_assert(not exists(select 1 from ambassadors_local_workflow_jobs.jobs) and not exists(select 1 from ambassadors_local_merchant.notifications) and not exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries) and not exists(select 1 from ambassadors_local_merchant.evidence),'canonical reset cascades through lane-owned business state');rollback;");
  assert.deepEqual(snapshot(), beforeReset, 'Reset rollback restores every original table row.');
  for (const name of affected) install(name);
  assert.deepEqual(snapshot(), beforeReset, 'Reinstall preserves completed test facts and receipts.');
  assert.equal(sql('select count(*) from ambassadors_local_reasoning.receipts;'), '0', 'No model receipt is fabricated.');
  console.log(JSON.stringify({ verified: true, disposableDatabase: database, pinnedBaseline: baseline, canonicalCheckoutComposer: true,
    sevenWorkflowKinds: true, oppositeStateSnapshots: 20, genuineLateProof: true, unknownNoReplay: true,
    twoConnectionRaces: races, dispatchIdentities: 9, rawHealthRows: 5, serviceRole: true, reinstall: true, resetRollback: true, providers: 0 }));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir, { recursive: true, force: true });
}
