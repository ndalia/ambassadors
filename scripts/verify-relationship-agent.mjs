// Actual canonical SQL + the real worker, only in a newly created disposable DB.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { userInfo, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { composeLocalCheckoutInstall } from './local-checkout-install.mjs';
import { managedMigrations } from './hosted-compatibility-fixture.mjs';

const database = 'ambassadors_relationship_agent_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database],
  'Usage: node scripts/verify-relationship-agent.mjs --confirm-disposable-db ambassadors_relationship_agent_test');
const root = fileURLToPath(new URL('../', import.meta.url));
const privateDir = mkdtempSync(`${tmpdir()}/ambassadors-relationship-test-`);
const emptyConfig = `${privateDir}/empty`;
writeFileSync(emptyConfig, '', { mode: 0o600 });
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: emptyConfig, PGSERVICEFILE: emptyConfig };
const q = value => value === null || value === undefined ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const j = value => `${q(JSON.stringify(value))}::jsonb`;
const customer = n => `customer-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const report = { status: 'PASSED', database, trials: [], providers: 0, modelCalls: 0,
  transport: 'Real worker over isolated HTTP-to-canonical-SQL test adapter; not Next route authentication proof.' };
let created = false;
let serial = 0;
function sql(input, target = database) {
  try {
    return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (error) { throw new Error(`Disposable SQL: ${error.stderr?.toString().slice(-1600) || 'psql unavailable'}`); }
}
const value = input => JSON.parse(sql(input));
const rpc = (name, args) => value(`set role service_role;select to_jsonb(public.${name}(${args}));`);
const key = name => `relationship-test-${name}-${++serial}`;
const workspace = id => rpc('ambassadors_relationship_workspace', `'northline','operator_demo',${q(id)}`);
function command(id, action, objective = null, proposalId = null, requestKey = key(action), actor = 'operator_demo') {
  const before = effects();
  try {
    const receipt = rpc('ambassadors_relationship_command', `'northline',${q(actor)},${q(id)},${q(action)},${q(objective?.id)}::uuid,${objective?.version ?? 'null'},${q(proposalId)}::uuid,${q(requestKey)}`);
    assert.equal(receipt.actorId, actor); assert.equal(receipt.idempotencyKey, requestKey);
    return receipt;
  } finally { assert.deepEqual(effects(), before, `${action} must not change commerce or launch effects.`); }
}
function check(id) { const w = workspace(id); command(id, 'check', w.objective); return workspace(id); }
function buy(id, product = 'dew-lip-clear') {
  const k = key('purchase');
  return value(`set role service_role;do $$declare a jsonb;r jsonb;begin
    a:=public.ambassadors_consent('northline',${q(id)},jsonb_build_object('customerId',${q(id)},'productId',${q(product)},'maxPriceCents',(select price_cents from public.products where id=${q(product)}),'idempotencyKey',${q(k + '-consent')}));
    r:=public.ambassadors_order('northline',${q(id)},jsonb_build_object('customerId',${q(id)},'productId',${q(product)},'qty',1,'authorizationToken',a->>'authorizationToken','idempotencyKey',${q(k + '-order')}),false);
    perform set_config('relationship_test.result',r::text,false);end $$;select current_setting('relationship_test.result')::jsonb;`);
}
function effects() {
  return value(`select jsonb_build_object('orders',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.orders t),
    'receipts',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.action_receipts t),
    'inventory',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.inventory t),
    'profiles',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.customers t),
    'context',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by customer_id)::text,'')) from ambassadors_local_context.profiles t),
    'consents',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.demo_consents t),
    'memory',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.agent_memories t),
    'fulfillment',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.human_cases t),
    'recovery',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from ambassadors_local_recovery.cases t),
    'offers',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from ambassadors_local_recovery.offers t),
    'playbooks',(select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.playbooks t),
    'tasks',(select count(*) from public.agent_tasks),'modelReceipts',(select count(*) from ambassadors_local_reasoning.receipts),
    'workflowJobs',(select count(*) from ambassadors_local_workflow_jobs.jobs));`);
}
function grounded(w, justCreated = false) {
  if (!w.proposal) return;
  const p = w.proposal;
  if (justCreated) assert.equal(p.evidence.brainFingerprint, w.brain.fingerprint);
  assert.ok(typeof p.evidence.brainFingerprint === 'string' && p.evidence.brainFingerprint.length > 0);
  assert.equal(p.customerId, w.customerId);
  assert.equal(p.objectiveId, w.objective.id);
  assert.ok(p.rationale.length > 0);
  for (const id of p.evidence.purchaseIds) assert.ok(w.brain.purchases.some(x => x.id === id));
  for (const id of p.evidence.issueIds) assert.ok(w.brain.issues.some(x => x.id === id));
  for (const id of p.evidence.procedureIds) assert.ok(w.brain.business.procedures.some(x => x.id === id));
  const source = p.source.kind === 'purchase' ? w.brain.purchases.find(x => x.id === p.source.id) : w.brain.issues.find(x => x.id === p.source.id);
  assert.ok(source, 'Proposal source exists in the canonical brain.');
  if ('revision' in source) assert.equal(p.source.revision, source.revision);
}
function install() {
  sql('create schema auth;create table auth.users(id uuid primary key,email text);create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz);');
  for (const migration of managedMigrations(root)) sql(`begin;\n${migration.body}\ncommit;`);
  sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
  const boot = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
  const installers = [...boot.matchAll(/install\(readFileSync\(`\$\{root\}\/scripts\/(local-[^`]+\.sql)`, 'utf8'\)\);|install\(composeLocalCheckoutInstall\(root\)\);/g)]
    .map(x => x[1] || 'checkout-bundle');
  assert.equal(installers.filter(x => x === 'checkout-bundle').length, 1);
  assert.ok(installers.includes('local-skincare.sql'));
  if (!installers.includes('local-relationship-objectives.sql')) installers.push('local-relationship-objectives.sql');
  for (const name of installers) {
    const body = name === 'checkout-bundle' ? composeLocalCheckoutInstall(root) : readFileSync(`${root}/scripts/${name}`, 'utf8');
    try { sql(body.replaceAll("'ambassadors_demo_20261028'", q(database)).replaceAll("'ambassadors_skincare_demo'", q(database))); }
    catch (error) { throw new Error(`${name}: ${error.message}`); }
  }
  sql(readFileSync(`${root}/scripts/seed-skincare.sql`, 'utf8').replaceAll("'ambassadors_skincare_demo'", q(database)));
  // Prove the staff observer does not depend on access to customer-private memory.
  sql('revoke select on public.agent_memories,public.agent_memory_consents from service_role;');
}

async function until(predicate, milliseconds = 5000) {
  const deadline = Date.now() + milliseconds;
  while (!await predicate() && Date.now() < deadline) await wait(10);
  assert.ok(await predicate(), 'Bounded observer predicate must become true.');
}
async function concurrentTick() {
  const first = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; let errors = '';
  first.stdout.on('data', chunk => { output += chunk; }); first.stderr.on('data', chunk => { errors += chunk; });
  const exited = once(first, 'exit'); let second; let secondExited;
  try {
    first.stdin.write("begin;set role service_role;select public.ambassadors_relationship_due_tick('northline');select 'LOCKED';\n");
    await until(() => output.includes('LOCKED') || first.exitCode !== null);
    assert.ok(output.includes('LOCKED'), errors);
    second = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      env: { ...env, PGAPPNAME: 'relationship_concurrent_tick' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let secondOutput = ''; let secondError = '';
    second.stdout.on('data', chunk => { secondOutput += chunk; }); second.stderr.on('data', chunk => { secondError += chunk; });
    secondExited = once(second, 'exit');
    second.stdin.end("set role service_role;select public.ambassadors_relationship_due_tick('northline');");
    await until(() => second.exitCode !== null || sql("select exists(select 1 from pg_stat_activity where datname=current_database() and application_name='relationship_concurrent_tick' and wait_event_type='Lock');") === 't');
    first.stdin.end('commit;\n'); await exited; await secondExited;
    assert.equal(first.exitCode, 0, errors); assert.equal(second.exitCode, 0, secondError);
    const a = JSON.parse(output.trim().split('\n')[0]); const b = JSON.parse(secondOutput.trim());
    assert.equal(Number(a.processed) + Number(b.processed), 1, 'Concurrent ticks consume exactly one due wake.');
    return { first: a, second: b };
  } finally {
    for (const child of [first, second]) if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited; if (secondExited) await secondExited;
  }
}

async function workerTick(dropFirstResponse = false) {
  const token = 'isolated-relationship-database-worker-token';
  const ticks = []; let child; let output = ''; let error;
  const server = createServer((req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/api/internal/relationship-agent/run');
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      const result = rpc('ambassadors_relationship_due_tick', "'northline'"); ticks.push(result);
      if (dropFirstResponse && ticks.length === 1) { res.destroy(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, data: result }));
    } catch (failure) { error = failure; res.writeHead(500).end('{"ok":false}'); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const port = server.address().port;
    child = spawn(process.execPath, [`${root}/scripts/relationship-agent-worker.mjs`], { env: {
      PATH: process.env.PATH, NODE_ENV: 'test', AMBASSADORS_APP_ORIGIN: `http://127.0.0.1:${port}`,
      AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN: token, AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: 'true',
      AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    const exited = once(child, 'exit');
    await until(() => ticks.length >= (dropFirstResponse ? 2 : 1) || error || child.exitCode !== null);
    if (error) throw error;
    assert.ok(ticks.length > 0, output);
    child.kill('SIGTERM');
    await until(() => child.exitCode !== null || child.signalCode !== null); await exited;
    assert.equal(child.exitCode, 0, output); assert.ok(!output.includes(token));
    const count = ticks.length; await wait(50); assert.equal(ticks.length, count);
    return ticks;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    server.closeAllConnections(); await new Promise(resolveClose => server.close(resolveClose));
  }
}

async function crossBoundaryWhileLocked(id, action, expiringOfferId = null) {
  const w = workspace(id);
  const deadline = expiringOfferId
    ? value(`update ambassadors_local_recovery.offers set expires_at=clock_timestamp()+interval '2 seconds' where id=${q(expiringOfferId)} returning to_jsonb(expires_at);`)
    : value(`update ambassadors_local_relationship_objectives.objectives set deadline_at=clock_timestamp()+interval '2 seconds' where id=${q(w.objective.id)} returning to_jsonb(deadline_at);`);
  const before = effects();
  const first = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let locked = ''; first.stdout.on('data', chunk => { locked += chunk; }); first.stderr.resume();
  const firstExited = once(first, 'exit'); let second; let secondExited;
  try {
    first.stdin.write(`begin;select id from public.customers where id=${q(id)} for update;select 'LOCKED';\n`);
    await until(() => locked.includes('LOCKED'));
    second = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
      env: { ...env, PGAPPNAME: 'relationship_deadline_wait' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = ''; let errors = ''; second.stdout.on('data', chunk => { output += chunk; }); second.stderr.on('data', chunk => { errors += chunk; });
    secondExited = once(second, 'exit');
    second.stdin.end(`set role service_role;select clock_timestamp()<${q(deadline)}::timestamptz;
      select public.ambassadors_relationship_command('northline','operator_demo',${q(id)},${q(action)},${q(w.objective.id)}::uuid,${w.objective.version},${q(action === 'reviewed' ? w.proposal.id : null)}::uuid,${q(key('expired-wait'))});`);
    await until(() => sql("select exists(select 1 from pg_stat_activity where datname=current_database() and application_name='relationship_deadline_wait' and wait_event_type='Lock');") === 't');
    assert.equal(output.trim(), 't', 'Command actually began before expiry.');
    await until(() => sql(`select clock_timestamp()>=${q(deadline)}::timestamptz;`) === 't', 3500);
    first.stdin.end('commit;\n'); await firstExited; await secondExited;
    assert.equal(first.exitCode, 0);
    if (expiringOfferId) {
      assert.equal(second.exitCode, 0, errors);
      const receipt = JSON.parse(output.trim().split('\n')[1]); assert.equal(receipt.action, 'check'); assert.equal(receipt.actorId, 'operator_demo');
    } else { assert.notEqual(second.exitCode, 0); assert.match(errors, /CONFLICT/); }
    assert.deepEqual(effects(), before, 'Post-lock clock checks do not change source facts or effects.');
  } finally {
    for (const child of [first, second]) if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await firstExited; if (secondExited) await secondExited;
  }
}

// Each command uses a new client; true worker-process restart is tested separately below.
async function trial(number) {
  const cases = [];
  function record(name, w) {
    grounded(w);
    assert.equal(w.objective.modelCalls, 0); assert.equal(w.objective.externalActions, 0);
    cases.push({ name, state: w.objective.state, proposal: w.proposal?.kind ?? null, evaluations: w.objective.evaluations });
  }
  const baseline = effects();
  const startKey = key('start'); const receipt = command('priya', 'start', null, null, startKey);
  assert.equal(receipt.actorId, 'operator_demo');
  assert.deepEqual(command('priya', 'start', null, null, startKey), receipt);
  let w = workspace('priya');
  assert.equal(w.objective.state, 'waiting'); assert.equal(w.proposal, null);
  assert.equal(w.objective.maxEvaluations, 2880); assert.equal(w.objective.cadenceSeconds, 900);
  const fingerprint = w.brain.fingerprint; assert.equal(workspace('priya').brain.fingerprint, fingerprint);
  assert.ok(Math.abs(new Date(w.objective.deadlineAt) - new Date(w.objective.createdAt) - 30 * 86400000) < 10);
  assert.throws(() => command('priya', 'check', w.objective, null, startKey), /CONFLICT/);
  assert.throws(() => command('priya', 'check', { ...w.objective, version: w.objective.version + 1 }), /CONFLICT/);
  assert.throws(() => rpc('ambassadors_relationship_workspace', "'foreign','operator_demo','priya'"), /UNAUTHORIZED/);
  assert.throws(() => rpc('ambassadors_relationship_workspace', "'northline','unknown_staff','priya'"), /UNAUTHORIZED/);
  assert.throws(() => command('priya', 'check', w.objective, null, key('unknown-actor'), 'unknown_staff'), /UNAUTHORIZED/);
  assert.throws(() => rpc('ambassadors_relationship_command', `'foreign','operator_demo','priya','start',null,null,null,${q(key('foreign-command'))}`), /UNAUTHORIZED/);
  record('no_purchase_wait', w);
  assert.deepEqual(effects(), baseline, 'Observation does not change commerce or launch other work.');

  command('priya', 'pause', w.objective); w = workspace('priya');
  assert.equal(w.objective.state, 'paused'); assert.equal(w.objective.nextWakeAt, null); record('paused', w);
  command('priya', 'resume', w.objective); w = workspace('priya');
  assert.equal(w.objective.state, 'waiting'); assert.ok(w.objective.nextWakeAt); record('resumed', w);
  command('priya', 'stop', w.objective); w = workspace('priya');
  assert.equal(w.objective.state, 'stopped'); assert.equal(w.objective.nextWakeAt, null); record('stopped', w);
  assert.throws(() => command('priya', 'resume', w.objective), /CONFLICT/);

  // Canonical purchase/issue mutations are fixtures, outside the observer effect hashes.
  buy(customer(4)); command(customer(4), 'start'); w = check(customer(4));
  assert.equal(w.proposal, null);
  assert.ok(Math.abs(new Date(w.objective.nextWakeAt) - new Date(w.objective.lastEvaluatedAt) - 900000) < 10);
  record('recent_purchase_wait', w);
  sql(`update public.orders set created_at=clock_timestamp()-interval '8 days' where customer_id=${q(customer(4))};`);
  w = check(customer(4)); assert.equal(w.proposal?.kind, 'post_purchase_check_in'); grounded(w, true); record('day_seven_check_in', w);
  const checkIn = w.proposal;
  command(customer(4), 'dismissed', w.objective, checkIn.id, key('dismiss'), 'manager_demo'); w = check(customer(4));
  assert.equal(w.proposal, null); assert.ok(w.history.some(x => x.id === checkIn.id && x.state === 'dismissed'));
  record('dismissed_unchanged_not_reproposed', w);

  buy(customer(5)); sql(`update public.orders set created_at=clock_timestamp()-interval '8 days' where customer_id=${q(customer(5))};
    update ambassadors_local_context.profiles set message_preference='transactional',revision=revision+1 where customer_id=${q(customer(5))};`);
  command(customer(5), 'start'); w = check(customer(5)); assert.equal(w.proposal, null); record('transactional_only_wait', w);

  sql("update public.orders set created_at=clock_timestamp()-interval '8 days' where customer_id='maya';");
  const pending = buy('maya', 'dew-lip-drop');
  assert.equal(pending.run.state, 'needs_human'); command('maya', 'start'); w = check('maya');
  assert.equal(w.proposal?.kind, 'fulfillment_review'); assert.equal(w.proposal.source.id, pending.humanCase.id);
  grounded(w, true); record('fulfillment_priority', w);
  const firstProposal = w.proposal;
  w = check('maya'); assert.equal(w.proposal.id, firstProposal.id); record('duplicate_evidence_same_proposal', w);
  sql("update ambassadors_local_context.profiles set notes=notes||' Updated unrelated note.',revision=revision+1,updated_at=clock_timestamp() where customer_id='maya';");
  w = check('maya'); assert.equal(w.proposal.id, firstProposal.id);
  assert.equal(w.proposal.evidence.brainFingerprint, firstProposal.evidence.brainFingerprint);
  assert.notEqual(w.brain.fingerprint, firstProposal.evidence.brainFingerprint); record('unrelated_change_keeps_saved_decision', w);
  command('maya', 'reviewed', w.objective, w.proposal.id, key('review'), 'manager_demo'); w = check('maya');
  assert.equal(w.proposal, null); assert.ok(w.history.some(x => x.id === firstProposal.id && x.state === 'reviewed'));
  assert.equal(sql(`select state from public.human_cases where id=${q(pending.humanCase.id)};`), 'pending');
  record('review_is_disposition_only', w);
  rpc('ambassadors_resolve', `'northline','operator_demo',${q(pending.humanCase.id)}::uuid,${j({ operatorId: 'operator_demo', storeId: 'SF-STORE', resolution: 'Existing reserve procedure fulfills this authorized order.', evidence: 'Reserve stock, current purchase permission and limit were checked.', idempotencyKey: key('resolve') })}`);
  w = check('maya'); assert.equal(w.proposal?.kind, 'post_purchase_check_in');
  assert.notEqual(w.proposal.id, firstProposal.id); grounded(w, true); record('resolved_issue_releases_eligible_check_in', w);

  let recovery = rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(workspace('jordan').brain.purchases[0].id)}::uuid,'Verified delay against the saved receipt-backed order.',${q(key('delay'))}`);
  command('jordan', 'start'); w = check('jordan');
  assert.equal(w.proposal?.kind, 'delivery_recovery_review'); assert.equal(w.proposal.source.id, recovery.id);
  grounded(w, true); const delayProposal = w.proposal; record('delivery_care_proposal', w);
  recovery = rpc('ambassadors_local_recovery_offer_propose', `'northline','operator_demo',${q(recovery.id)}::uuid,'dew-travel-cleanser',${recovery.version},${q(key('offer'))}`);
  const offer = recovery.offer;
  assert.ok(offer?.id, 'Canonical recovery proposal must be returned.');
  rpc('ambassadors_local_recovery_offer_decide', `'northline','manager_demo',${q(offer.id)}::uuid,'approve',${offer.version},'Approved fixed recovery terms for the saved delayed order.',${q(key('approve'))}`);
  w = check('jordan'); assert.equal(w.proposal, null);
  assert.ok(w.history.some(x => x.id === delayProposal.id && x.state === 'superseded'));
  record('approved_offer_waits_for_customer', w);
  await crossBoundaryWhileLocked('jordan', 'check', offer.id); w = workspace('jordan');
  assert.equal(w.brain.issues.find(x => x.id === recovery.id)?.state, 'expired');
  assert.equal(w.proposal?.kind, 'delivery_recovery_review'); grounded(w, true);
  assert.ok(new Date(w.brain.asOf) >= new Date(w.proposal.createdAt) - 1000); record('recovery_expiry_lock_wait_uses_fresh_clock', w);

  const branch = async (n, setup, expected, name) => {
    const id = customer(n); command(id, 'start'); setup(id); const result = check(id);
    assert.equal(result.objective.state, expected); assert.equal(result.proposal, null); record(name, result);
  };
  await branch(6, id => sql(`update public.customers set consented=false where id=${q(id)};`), 'consent_withdrawn', 'consent_withdrawn_stop');
  await branch(7, id => sql(`update ambassadors_local_relationship_objectives.objectives set deadline_at=clock_timestamp()-interval '1 second' where customer_id=${q(id)};`), 'expired', 'deadline_stop');
  buy(customer(8)); sql(`update public.orders set created_at=clock_timestamp()-interval '8 days' where customer_id=${q(customer(8))};`);
  await branch(8, id => sql(`update ambassadors_local_relationship_objectives.objectives set evaluations=2879 where customer_id=${q(id)};`), 'budget_exhausted', 'last_evaluation_budget_stop');
  assert.equal(workspace(customer(8)).objective.evaluations, 2880);
  assert.equal(workspace(customer(8)).objective.nextWakeAt, null);

  buy(customer(10)); command(customer(10), 'start');
  sql(`update public.orders set created_at=clock_timestamp()+interval '1 day' where customer_id=${q(customer(10))};`);
  w = check(customer(10)); assert.equal(w.proposal, null); record('future_purchase_not_due', w);
  sql(`update public.orders set created_at=clock_timestamp()-interval '35 days' where customer_id=${q(customer(10))};`);
  w = check(customer(10)); assert.equal(w.proposal, null); record('old_purchase_outside_window', w);
  command(customer(10), 'stop', w.objective);

  for (let n = 0; n < 21; n++) buy(customer(9));
  command(customer(9), 'start'); w = check(customer(9));
  assert.equal(w.brain.limits.truncated, true); assert.equal(w.proposal, null); record('bounded_context_blocks_proposal', w);

  await crossBoundaryWhileLocked('maya', 'reviewed'); w = check('maya'); assert.equal(w.objective.state, 'expired'); record('review_lock_wait_rechecks_deadline', w);
  command(customer(12), 'start'); w = workspace(customer(12)); command(customer(12), 'pause', w.objective);
  await crossBoundaryWhileLocked(customer(12), 'resume'); w = workspace(customer(12));
  assert.equal(w.objective.state, 'paused'); assert.equal(w.objective.nextWakeAt, null); record('resume_lock_wait_rechecks_deadline', w);

  // Leave exactly one runnable objective for genuine concurrent due ticks and worker restarts.
  for (const id of ['maya', 'jordan', customer(4), customer(5), customer(9)]) {
    const current = workspace(id);
    if (['waiting', 'review_required'].includes(current.objective.state)) command(id, 'pause', current.objective);
  }
  const observed = customer(11); command(observed, 'start');
  sql(`update ambassadors_local_relationship_objectives.objectives set next_wake_at=clock_timestamp()-interval '1 second' where customer_id=${q(observed)};`);
  const raceBefore = workspace(observed); const beforeRaceEffects = effects(); const race = await concurrentTick();
  assert.deepEqual(effects(), beforeRaceEffects); w = workspace(observed);
  assert.equal(w.objective.evaluations, raceBefore.objective.evaluations + 1); record('concurrent_wake_once', w);
  const due = w.objective; const beforeWorkers = effects();
  // A new process sees the persisted future wake, then another process handles the next due wake.
  const noEarly = await workerTick(); assert.ok(noEarly.every(x => !x.processed));
  assert.deepEqual(workspace(observed).objective, due);
  sql(`update ambassadors_local_relationship_objectives.objectives set next_wake_at=clock_timestamp()-interval '1 second' where id=${q(due.id)};`);
  const progress = await workerTick(true); assert.equal(progress.filter(x => x.processed).length, 1);
  assert.ok(progress.some(x => !x.processed), 'Lost response retries the atomic observer without consuming the same wake again.');
  w = workspace(observed); assert.equal(w.objective.id, due.id); assert.equal(w.objective.evaluations, due.evaluations + 1);
  const persisted = w.objective;
  const restarted = await workerTick(); assert.ok(restarted.every(x => !x.processed));
  assert.deepEqual(workspace(observed).objective, persisted); assert.deepEqual(effects(), beforeWorkers);
  assert.ok(workspace(observed).runtime.lastWorkerCheckAt); record('worker_process_restart_preserves_schedule', w);
  assert.equal(sql("select has_schema_privilege('anon','ambassadors_local_relationship_objectives','usage') or has_schema_privilege('authenticated','ambassadors_local_relationship_objectives','usage');"), 'f');
  assert.equal(sql("select has_table_privilege('service_role','ambassadors_local_relationship_objectives.commands','update,delete') or has_table_privilege('service_role','ambassadors_local_relationship_objectives.audit','update,delete');"), 'f');
  assert.equal(sql("select count(*)=5 and bool_and(relrowsecurity) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ambassadors_local_relationship_objectives' and c.relkind='r';"), 't');
  return { number, cases, concurrentTicks: true, workerProcessRestart: true, lockWaitExpiry: true, race,
    workerTicks: { noEarly, progress, restarted }, fixtureClockChanges: 'Only disposable order age, objective due/deadline/budget were adjusted; no receipts or outcomes fabricated.' };
}

try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Disposable database must not already exist.');
  for (let number = 1; number <= 2; number++) {
    sql(`create database ${database};`, 'postgres'); created = true;
    install(); report.trials.push(await trial(number));
    sql(`drop database ${database} with(force);`, 'postgres'); created = false;
  }
  const destination = resolve(root, 'output/relationship-agent'); mkdirSync(destination, { recursive: true });
  writeFileSync(`${destination}/verification.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres');
  rmSync(privateDir, { recursive: true, force: true });
}
