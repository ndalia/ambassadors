// Canonical persistence with fictional provider envelopes. No provider/network credentials are loaded.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { installRelationshipPlannerFixture } from './relationship-planner-fixture.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const database = 'ambassadors_relationship_planner_test';
assert.deepEqual(process.argv.slice(2), ['--confirm-disposable-db', database],
  'Usage: node scripts/verify-relationship-planner.mjs --confirm-disposable-db ambassadors_relationship_planner_test');
const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = mkdtempSync(`${tmpdir()}/ambassadors-planner-test-`);
writeFileSync(`${temporary}/empty`, '', { mode: 0o600 });
const env = { PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
  PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
const q = value => value === null || value === undefined ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const j = value => `${q(JSON.stringify(value))}::jsonb`;
let created = false; let serial = 0;
const key = name => `planner-test-${name}-${++serial}`;
const customer = n => `customer-00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function sql(input, target = database) {
  try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input, env: { ...env, PGDATABASE: target },
    encoding: 'utf8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'] }).trim(); }
  catch (error) { throw new Error(`Disposable planner SQL: ${error.stderr?.toString().slice(-1800) || 'psql unavailable'}`); }
}
const value = input => JSON.parse(sql(input));
const rpc = (name, args) => value(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
function concurrentRpc(name, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let error = ''; const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject); child.on('close', code => {
      clearTimeout(timeout);
      try { resolve({ code, error, value: code === 0 ? JSON.parse(output.trim()) : null }); } catch (failure) { reject(failure); }
    });
    child.stdin.end(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  });
}
const workspace = id => rpc('ambassadors_relationship_workspace', `'northline','operator_demo',${q(id)}`);
const planner = id => rpc('ambassadors_relationship_planner_get', `'northline','operator_demo',${q(id)},${q(workspace(id).objective.id)}::uuid`);
function command(id, action, proposal = null) {
  const objective = workspace(id).objective;
  return rpc('ambassadors_relationship_command', `'northline','operator_demo',${q(id)},${q(action)},${q(action === 'start' ? null : objective.id)}::uuid,${action === 'start' ? 'null' : objective.version},${q(proposal)}::uuid,${q(key(action))}`);
}
function mode(id, selected = 'model_assisted', actor = 'manager_demo') {
  const o = workspace(id).objective;
  return rpc('ambassadors_relationship_planner_mode', `'northline',${q(actor)},${q(id)},${q(o.id)}::uuid,${o.version},${q(selected)},${q(key('mode'))}`);
}
function buy(id, product = 'dew-lip-clear') {
  const k = key('purchase');
  return value(`set role service_role;do $$declare a jsonb;r jsonb;begin
    a:=public.ambassadors_consent('northline',${q(id)},jsonb_build_object('customerId',${q(id)},'productId',${q(product)},'maxPriceCents',(select price_cents from public.products where id=${q(product)}),'idempotencyKey',${q(k + '-consent')}));
    r:=public.ambassadors_order('northline',${q(id)},jsonb_build_object('customerId',${q(id)},'productId',${q(product)},'qty',1,'authorizationToken',a->>'authorizationToken','idempotencyKey',${q(k + '-order')}),false);
    perform set_config('planner_test.result',r::text,false);end $$;select current_setting('planner_test.result')::jsonb;`);
}
function effects() {
  const tables = ['public.orders', 'public.action_receipts', 'public.inventory', 'public.demo_consents', 'public.human_cases', 'public.playbooks',
    'public.agent_tasks', 'public.agent_memories', 'ambassadors_local_reasoning.receipts', 'ambassadors_local_workflow_jobs.jobs', 'ambassadors_local_recovery.offers'];
  return tables.map(table => sql(`select md5(coalesce(string_agg(row::text,',' order by row::text),'')) from (select to_jsonb(t) row from ${table} t) rows;`));
}
const owned = c => `${q(c.id)}::uuid,${q(c.owner)}::uuid,${c.fence}`;
const claim = () => rpc('ambassadors_relationship_planning_claim', `${q(randomUUID())}::uuid`);
const step = (c, name, count = null) => rpc('ambassadors_relationship_planning_step', `${owned(c)},${q(name)},${count ?? 'null'}`);
const record = (c, envelope) => rpc('ambassadors_relationship_planning_record', `${owned(c)},${j(envelope)}`);
const finish = (c, status, decision = null, error = null) => rpc('ambassadors_relationship_planning_finish', `${owned(c)},${q(status)},${decision === null ? 'null' : j(decision)},${q(error)}`);
function decision(c, index = 0) {
  const selected = c.input.candidates[index]; assert.ok(selected);
  return { capability: 'propose_care', candidateRef: selected.ref, evidenceRefs: selected.evidenceRefs };
}
function envelope(rawDecision, patch = {}) {
  return { providerResponseId: 'resp_mock_' + ++serial, model: 'gpt-5.4-mini-2026-03-17', inputTokensKnown: 500,
    outputTokensKnown: 40, rawDecision, errorCode: null, ...patch };
}
function expireLease(c) { sql(`update ambassadors_local_relationship_planning.attempts set lease_until=clock_timestamp()-interval '1 second' where id=${q(c.id)};`); }
function ready(c) { assert.ok(step(c, 'counting')); assert.ok(step(c, 'counted', 500)); assert.ok(step(c, 'generating')); }
function reserve(id) { command(id, 'check'); const c = claim(); assert.equal(c?.customerId, id); return c; }
function start(id) { command(id, 'start'); mode(id); }
function agedPurchase(id) { buy(id); sql(`update public.orders set created_at=clock_timestamp()-interval '691200 seconds' where customer_id=${q(id)};`); start(id); }
function changedPreferences(id) {
  sql(`update public.customers set beauty=jsonb_set(beauty,'{routineInterests}','["travel"]'::jsonb) where id=${q(id)};
    update ambassadors_local_context.profiles set revision=revision+1,updated_at=clock_timestamp() where customer_id=${q(id)};`);
}
async function workerCycle(dropResponse = false) {
  const ticks = []; let failure; let child; let exited;
  const token = 'isolated-planning-worker-without-provider-token';
  const server = createServer((req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/api/internal/relationship-agent/run'); assert.equal(req.headers.authorization, `Bearer ${token}`);
      const c = claim();
      if (c) {
        if (!c.countStarted) { step(c, 'counting'); step(c, 'counted', 500); }
        else assert.ok(c.inputTokensCounted);
        const selected = decision(c);
        if (!c.generationStarted) { step(c, 'generating'); record(c, envelope(selected)); }
        else assert.ok(c.envelope, 'A restarted worker may not repeat an uncertain generation.');
        finish(c, 'apply', selected);
      }
      ticks.push({ processed: Boolean(c), attemptId: c?.id ?? null });
      if (dropResponse && ticks.length === 1) res.destroy();
      else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, data: { processed: Boolean(c) } }));
    } catch (error) { failure = error; res.writeHead(500).end('{"ok":false}'); }
  });
  const until = async predicate => {
    const deadline = Date.now() + 5000;
    while (!predicate() && Date.now() < deadline) await wait(10);
    assert.ok(predicate(), 'Worker must reach the bounded test observation.');
  };
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let output = '';
  try {
    child = spawn(process.execPath, [`${root}/scripts/relationship-agent-worker.mjs`], { env: {
      PATH: process.env.PATH, NODE_ENV: 'test', AMBASSADORS_APP_ORIGIN: `http://127.0.0.1:${server.address().port}`,
      AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN: token, AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: 'true', AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true',
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; }); exited = once(child, 'exit');
    await until(() => failure || ticks.length >= (dropResponse ? 2 : 1) || child.exitCode !== null);
    if (failure) throw failure;
    assert.ok(ticks.length > 0, output); child.kill('SIGTERM'); await until(() => child.exitCode !== null || child.signalCode !== null); await exited;
    assert.equal(child.exitCode, 0, output); assert.ok(!output.includes(token)); return ticks;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); if (exited) await exited;
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}

async function trial(number) {
  const cases = []; const note = name => cases.push(name);
  const pending = Array.from({ length: 5 }, () => buy('maya', 'dew-lip-drop'));
  assert.ok(pending.every(x => x.run.state === 'needs_human')); start('maya');
  assert.throws(() => mode('maya', 'model_assisted', 'operator_demo'), /UNAUTHORIZED/);
  const o = workspace('maya').objective;
  const calls = await Promise.all([1, 2].map(() => concurrentRpc('ambassadors_relationship_command', `'northline','operator_demo','maya','check',${q(o.id)}::uuid,${o.version},null,${q(key('concurrent-reserve'))}`)));
  assert.equal(calls.filter(x => x.code === 0).length, 1); assert.ok(calls.some(x => x.error.includes('CONFLICT')));
  assert.equal(planner('maya').budget.turnsUsed, 1); note('concurrent_reserve_once');
  const claims = await Promise.all([1, 2].map(() => concurrentRpc('ambassadors_relationship_planning_claim', `${q(randomUUID())}::uuid`)));
  const c = claims.map(x => x.value).find(Boolean); assert.ok(c); assert.equal(claims.filter(x => x.value).length, 1); note('concurrent_claim_once');
  const baseline = effects(); const selectedSecond = decision(c, 1);
  assert.equal(c.input.candidates.length, 5);
  const boundCandidates = value(`select bundle->'candidates' from ambassadors_local_relationship_planning.attempts where id=${q(c.id)};`);
  const boundSecond = boundCandidates.find(x => x.ref === selectedSecond.candidateRef);
  const boundFirst = boundCandidates.find(x => x.ref === c.input.candidates[0].ref);
  for (const id of ['maya', ...pending.map(x => x.humanCase.id)]) assert.ok(!JSON.stringify(c.input).includes(id), 'Provider input uses opaque refs rather than private source/customer IDs.');
  ready(c); const billing = envelope(selectedSecond); record(c, billing);
  assert.deepEqual(record(c, billing), record(c, billing));
  assert.throws(() => record(c, { ...billing, providerResponseId: 'resp_mock_conflict' }), /CONFLICT/);
  assert.throws(() => finish(c, 'apply', decision(c, 0)), /INVALID_INPUT/);
  finish(c, 'apply', selectedSecond);
  let p = planner('maya'); let w = workspace('maya');
  const source = p.latestPlan.evidence.find(x => selectedSecond.evidenceRefs.includes(x.ref) && x.kind === 'fulfillment_case');
  assert.equal(w.proposal.source.id, source.sourceId); assert.equal(p.latestPlan.decision.source.id, source.sourceId);
  assert.equal(w.proposal.source.id, boundSecond.source.id); assert.notEqual(w.proposal.source.id, boundFirst.source.id);
  assert.equal(p.latestPlan.decision.capability, 'propose_care'); assert.equal(p.latestPlan.policy.status, 'allowed');
  assert.equal(p.budget.inputTokensKnown, 500); assert.equal(p.budget.outputTokensKnown, 40);
  assert.equal(p.budget.estimatedCostKnownMicros, 555); assert.equal(p.budget.tokensReserved, 0);
  assert.deepEqual(effects(), baseline); note('model_selects_second_case_not_first'); note('known_usage_recorded_and_replay_immutable');
  const firstPlan = p.latestPlan;
  command('maya', 'check'); assert.equal(planner('maya').budget.turnsUsed, 1); assert.equal(claim(), null); note('pending_care_blocks_new_generation');
  for (let turn = 2; turn <= 4; turn++) {
    w = workspace('maya'); command('maya', 'reviewed', w.proposal.id);
    const next = reserve('maya'); ready(next); const choice = decision(next); record(next, envelope(choice)); finish(next, 'apply', choice);
    p = planner('maya'); assert.equal(p.latestPlan.revision, turn); assert.equal(p.budget.turnsUsed, turn);
  }
  assert.ok(planner('maya').latestPlan.supersedesId); assert.notEqual(planner('maya').latestPlan.id, firstPlan.id); note('revised_context_creates_superseding_plan');
  w = workspace('maya'); command('maya', 'reviewed', w.proposal.id); command('maya', 'check');
  p = planner('maya'); assert.equal(p.budget.turnsUsed, 4); assert.equal(p.budget.generationRequestsUsed, 4); assert.equal(claim(), null);
  assert.equal(p.status, 'budget_exhausted'); assert.equal(workspace('maya').objective.externalActions, 0); note('four_turn_budget_stops_model_requests');

  // Optional care: a bounded wait does not trigger another model turn for unchanged context.
  buy(customer(4)); sql(`update public.orders set created_at=clock_timestamp()-interval '691200 seconds' where customer_id=${q(customer(4))};`);
  start(customer(4)); let waiting = reserve(customer(4)); ready(waiting);
  const waitDecision = { capability: 'wait', reasonCode: 'await_new_evidence', evidenceRefs: waiting.input.candidates[0].evidenceRefs };
  const waitEffects = effects(); record(waiting, envelope(waitDecision)); finish(waiting, 'apply', waitDecision);
  command(customer(4), 'check'); assert.equal(planner(customer(4)).budget.turnsUsed, 1); assert.equal(claim(), null);
  assert.equal(planner(customer(4)).latestPlan.policy.status, 'waiting'); assert.deepEqual(effects(), waitEffects); note('optional_wait_is_durable_not_repeated');
  const waitPlan = planner(customer(4)).latestPlan; changedPreferences(customer(4)); waiting = reserve(customer(4)); ready(waiting);
  const revised = decision(waiting); record(waiting, envelope(revised)); finish(waiting, 'apply', revised);
  assert.equal(planner(customer(4)).latestPlan.supersedesId, waitPlan.id); assert.equal(planner(customer(4)).latestPlan.revision, 2);
  note('source_preference_change_replans_with_remaining_budget');

  // A counted checkpoint and a known response both survive entirely new SQL client processes.
  buy(customer(5)); sql(`update public.orders set created_at=clock_timestamp()-interval '691200 seconds' where customer_id=${q(customer(5))};`);
  start(customer(5)); let restarted = reserve(customer(5)); step(restarted, 'counting'); step(restarted, 'counted', 500); expireLease(restarted);
  const original = restarted; restarted = claim(); assert.equal(restarted.id, original.id); assert.notEqual(restarted.owner, original.owner);
  assert.equal(restarted.inputTokensCounted, 500); assert.equal(restarted.countStarted, true);
  assert.throws(() => step(original, 'generating'), /CONFLICT/); step(restarted, 'generating');
  const restartChoice = decision(restarted); const restartBilling = envelope(restartChoice); record(restarted, restartBilling); expireLease(restarted);
  restarted = claim(); assert.ok(restarted.envelope); assert.equal(restarted.generationStarted, true); finish(restarted, 'apply', restartChoice);
  assert.equal(planner(customer(5)).budget.countRequestsUsed, 1); assert.equal(planner(customer(5)).budget.generationRequestsUsed, 1);
  note('counted_checkpoint_restarts_without_second_count'); note('known_response_restarts_without_second_generation'); note('stale_owner_fence_denied');

  // Unknown generation keeps its unresolved reservation and blocks automatic fresh attempts.
  buy(customer(6)); sql(`update public.orders set created_at=clock_timestamp()-interval '691200 seconds' where customer_id=${q(customer(6))};`);
  start(customer(6)); const unknown = reserve(customer(6)); ready(unknown); expireLease(unknown);
  assert.equal(claim(), null); p = planner(customer(6)); assert.equal(p.status, 'unknown'); assert.equal(p.budget.tokensReserved, 1100);
  command(customer(6), 'check'); assert.equal(planner(customer(6)).budget.turnsUsed, 1); assert.equal(claim(), null); note('unknown_generation_blocks_replay_and_holds_budget');
  mode(customer(6), 'deterministic'); mode(customer(6), 'model_assisted');
  const late = envelope(decision(unknown)); record(unknown, late); finish(unknown, 'apply', decision(unknown));
  p = planner(customer(6)); assert.equal(p.latestAttempt.status, 'stale'); assert.equal(p.latestPlan.policy.status, 'blocked');
  assert.equal(p.budget.inputTokensKnown, 500); assert.equal(p.budget.tokensReserved, 0); assert.equal(workspace(customer(6)).proposal, null);
  note('late_known_usage_settles_after_mode_change_without_authority');

  agedPurchase(customer(7)); const invalid = reserve(customer(7)); ready(invalid);
  const invalidBefore = effects(); record(invalid, envelope({ ...decision(invalid), evidenceRefs: ['invented_source'] }));
  assert.throws(() => finish(invalid, 'apply', { ...decision(invalid), evidenceRefs: ['invented_source'] }), /INVALID_INPUT/);
  finish(invalid, 'invalid', null, 'INVALID_EVIDENCE_REFERENCE'); p = planner(customer(7));
  assert.equal(p.latestAttempt.status, 'invalid'); assert.equal(p.latestPlan, null); assert.equal(p.budget.estimatedCostKnownMicros, 555);
  assert.deepEqual(effects(), invalidBefore); note('invalid_citation_retains_known_spend_without_plan');

  agedPurchase(customer(8)); const excessive = reserve(customer(8)); step(excessive, 'counting');
  assert.equal(step(excessive, 'counted', 6001), null); p = planner(customer(8));
  assert.equal(p.latestAttempt.status, 'failed'); assert.equal(p.budget.generationRequestsUsed, 0); assert.equal(p.budget.tokensReserved, 0);
  note('over_limit_count_prevents_generation');

  agedPurchase(customer(9)); const changed = reserve(customer(9)); step(changed, 'counting'); step(changed, 'counted', 500);
  changedPreferences(customer(9)); assert.equal(step(changed, 'generating'), null);
  assert.equal(planner(customer(9)).latestAttempt.status, 'stale'); assert.equal(planner(customer(9)).budget.generationRequestsUsed, 0);
  note('source_change_fences_generation_before_provider');

  agedPurchase(customer(10)); const withdrawn = reserve(customer(10)); ready(withdrawn);
  sql(`update public.customers set consented=false where id=${q(customer(10))};`);
  const withdrawnBefore = effects(); record(withdrawn, envelope(decision(withdrawn))); finish(withdrawn, 'apply', decision(withdrawn));
  assert.equal(planner(customer(10)).latestAttempt.status, 'stale'); assert.equal(planner(customer(10)).budget.inputTokensKnown, 500);
  assert.equal(workspace(customer(10)).proposal, null); assert.deepEqual(effects(), withdrawnBefore); note('consent_withdrawal_blocks_apply_but_retains_usage');

  agedPurchase(customer(11)); const partial = reserve(customer(11)); ready(partial);
  record(partial, envelope(null, { outputTokensKnown: null, errorCode: 'PROVIDER_METADATA_INVALID' })); finish(partial, 'invalid', null, 'PROVIDER_METADATA_INVALID');
  p = planner(customer(11)); assert.equal(p.budget.inputTokensKnown, 500); assert.equal(p.budget.outputTokensKnown, 0);
  assert.equal(p.budget.estimatedCostKnownMicros, 375); assert.ok(p.budget.tokensReserved > 0); assert.equal(p.latestPlan, null);
  note('partial_known_usage_retained_with_unresolved_hold');

  agedPurchase(customer(12)); const usageLimit = reserve(customer(12)); ready(usageLimit);
  record(usageLimit, envelope(decision(usageLimit), { inputTokensKnown: 6100, outputTokensKnown: 601 }));
  assert.throws(() => finish(usageLimit, 'apply', decision(usageLimit)), /CONFLICT/); finish(usageLimit, 'invalid', null, 'USAGE_LIMIT');
  p = planner(customer(12)); assert.equal(p.budget.inputTokensKnown, 6100); assert.equal(p.budget.outputTokensKnown, 601); assert.equal(p.latestPlan, null);
  note('over_limit_actual_usage_accounted_without_apply');

  const recovery = rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(workspace('jordan').brain.purchases[0].id)}::uuid,'Verified delayed shipment for this saved order.',${q(key('delay'))}`);
  assert.ok(recovery.id); start('jordan'); const urgent = reserve('jordan'); ready(urgent);
  const urgentWait = { capability: 'wait', reasonCode: 'await_new_evidence', evidenceRefs: urgent.input.candidates[0].evidenceRefs };
  record(urgent, envelope(urgentWait)); assert.throws(() => finish(urgent, 'apply', urgentWait), /INVALID_INPUT/); finish(urgent, 'invalid', null, 'WAIT_NOT_ALLOWED');
  assert.equal(planner('jordan').latestPlan, null); note('urgent_operational_care_cannot_wait');

  // A fresh disposable customer supplies work to the actual worker process, with a fake provider adapter.
  const workerCustomer = 'customer-00000000-0000-4000-8000-000000000099';
  sql(`insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented,beauty)
    select ${q(workerCustomer)},org_id,'Fictional Worker Case',segment,preferred_styles,preferred_colors,size,budget_cents,true,beauty from public.customers where id=${q(customer(5))};`);
  agedPurchase(workerCustomer); command(workerCustomer, 'check'); const workerBefore = effects();
  const lost = await workerCycle(true); assert.equal(lost.filter(x => x.processed).length, 1);
  p = planner(workerCustomer); assert.equal(p.budget.generationRequestsUsed, 1); assert.equal(p.budget.countRequestsUsed, 1);
  const savedPlan = p.latestPlan; const afterRestart = await workerCycle(); assert.ok(afterRestart.every(x => !x.processed));
  assert.equal(planner(workerCustomer).latestPlan.id, savedPlan.id); assert.deepEqual(effects(), workerBefore);
  note('actual_worker_restart_and_lost_http_response_never_repeat_generation');

  assert.equal(sql("select has_schema_privilege('anon','ambassadors_local_relationship_planning','usage') or has_schema_privilege('authenticated','ambassadors_local_relationship_planning','usage');"), 'f');
  return { number, cases, clientRestart: true, workerRestart: true, concurrentReserveAndClaim: true, simulatedProviderEnvelopes: true };
}

const report = { status: 'PASSED', database, actualProviderCalls: 0, trials: [],
  proofBoundary: 'Canonical SQL with fictional provider envelopes, fresh clients and real worker processes over an HTTP-to-SQL fake-provider adapter; SDK choice/transport tests are separate. No live provider or Next authentication proof.',
  fixtureClockChanges: 'Only disposable purchase ages and saved lease deadlines are accelerated; canonical purchase receipts are never fabricated.' };
try {
  assert.equal(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres'), 't');
  assert.equal(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'f', 'Refuse a preexisting target.');
  for (let number = 1; number <= 2; number++) {
    sql(`create database ${database};`, 'postgres'); created = true; installRelationshipPlannerFixture(sql, root, database); report.trials.push(await trial(number));
    sql(`drop database ${database} with(force);`, 'postgres'); created = false;
  }
  const output = `${root}/output/relationship-planner`; mkdirSync(output, { recursive: true });
  writeFileSync(`${output}/verification.json`, JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report));
} finally {
  if (created) sql(`drop database ${database} with(force);`, 'postgres'); rmSync(temporary, { recursive: true, force: true });
}
