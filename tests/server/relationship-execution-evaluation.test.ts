import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { installRelationshipExecutionFixture, prepareRelationshipExecutionJourneys } from '../../scripts/relationship-execution-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const database = 'ambassadors_relationship_execution_test';
const script = `${root}/scripts/verify-relationship-execution.mjs`;
const cleanEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it.each([[], ['--confirm-disposable-db', 'ambassadors_skincare_demo'], ['--confirm-disposable-db', 'ambassadors_relationship_knowledge_test']].map(args => ({ args })))
  ('execution verifier rejects an unconfirmed or foreign target before connecting: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env: cleanEnv, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/verify-relationship-execution/);
  });
it('guards both reusable fixture entrypoints before database preparation', () => {
  for (const entry of [(sql: (input: string) => string, db: string) => installRelationshipExecutionFixture(sql, '/unused', db), prepareRelationshipExecutionJourneys]) {
    const sql = vi.fn(() => 'f'); expect(() => entry(sql, 'ambassadors_skincare_demo')).toThrow(); expect(sql).not.toHaveBeenCalled();
    expect(() => entry(sql, database)).toThrow(); expect(sql).toHaveBeenCalledOnce();
  }
});

const q = (value: unknown) => value === null || value === undefined ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const j = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;
let serial = 0;
const key = (name: string) => `execution-evaluation-${name}-${++serial}`;
const wait = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean | Promise<boolean>, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!await predicate()) { assert.ok(Date.now() < deadline, 'The persisted execution state did not reach its expected condition.'); await wait(); }
}
function fixture() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-execution-evaluation-`); writeFileSync(`${temporary}/empty`, '', { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ...cleanEnv, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database,
    PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
  const sql = (input: string, target = database) => {
    try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: 'pipe' }).trim(); }
    catch (error) { const text = (error as { stderr?: Buffer }).stderr?.toString() ?? 'psql unavailable'; throw new Error('Disposable execution SQL: ' + (text.match(/ERROR:[^\n]*/)?.[0] ?? text.slice(0, 200)) + '\n' + text.slice(-500)); }
  };
  const value = <T = any>(input: string): T => JSON.parse(sql(input));
  const rpc = <T = any>(name: string, args: string): T => value(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  const call = (name: string, args: Record<string, unknown>) => {
    assert.match(name, /^ambassadors_(relationship_[a-z_]+|local_context_get|local_recovery_[a-z_]+|local_recommendation_feedback_get|local_merchant_order_history)$/); for (const field of Object.keys(args)) assert.match(field, /^p_[a-z_]+$/);
    return rpc(name, Object.entries(args).map(([field, data]) => `${field} => ${typeof data === 'object' && data !== null ? j(data) : q(data)}`).join(','));
  };
  const workspace = (customer = 'maya') => rpc('ambassadors_relationship_workspace', `'northline','operator_demo',${q(customer)}`);
  const command = (customer: string, action: string) => { const o = workspace(customer).objective;
    return rpc('ambassadors_relationship_command', `'northline','operator_demo',${q(customer)},${q(action)},${q(action === 'start' ? null : o.id)}::uuid,${action === 'start' ? 'null' : o.version},null,${q(key(action))}`); };
  const hashes = (tables: string[]) => value(`select jsonb_build_array(${tables.map(table => `(select md5(coalesce(string_agg(row::text,',' order by row::text),'')) from (select to_jsonb(t) row from ${table} t) rows)`).join(',')});`);
  const commerce = () => hashes(['public.orders', 'public.action_receipts', 'public.inventory', 'public.demo_consents', 'public.agent_memories']);
  const notifications = () => hashes(['ambassadors_local_workflow_jobs.jobs', 'public.agent_messages']);
  const concurrent = (name: string, args: string, application = key('concurrent')) => new Promise<{ code: number | null; error: string; value: any }>((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env: { ...env, PGAPPNAME: application }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let error = ''; const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { error += chunk; }); child.on('error', reject);
    child.on('exit', code => { clearTimeout(timeout); try { resolve({ code, error, value: code === 0 ? JSON.parse(output.trim()) : null }); } catch (failure) { reject(failure); } });
    child.stdin.end(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  });
  const session = async (setup: string) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let error = ''; let ready!: () => void; let failed!: (error: Error) => void;
    const started = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject; }); const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    const completed = new Promise<{ code: number | null; error: string; value: any }>((resolve, reject) => {
      child.stdout.on('data', chunk => { output += chunk; if (output.includes('execution_fixture_ready')) ready(); }); child.stderr.on('data', chunk => { error += chunk; }); child.on('error', reject);
      child.on('exit', code => { clearTimeout(timeout); failed(new Error(error || 'Fixture session ended before readiness.'));
        const lines = output.trim().split('\n').filter(line => line !== 'execution_fixture_ready');
        try { resolve({ code, error, value: code === 0 && lines.length ? JSON.parse(lines.at(-1)!) : null }); } catch (failure) { reject(failure); } });
    });
    child.stdin.write(`${setup};select 'execution_fixture_ready';\n`); await started;
    return { finish(input = 'commit;') { child.stdin.end(input); return completed; } };
  };
  const waitForLock = (application: string) => until(() => sql(`select exists(select 1 from pg_stat_activity where application_name=${q(application)} and wait_event_type='Lock');`) === 't');
  return { temporary, env, sql, value, rpc, call, workspace, command, commerce, notifications, hashes, concurrent, session, waitForLock };
}

async function workerHarness(f: ReturnType<typeof fixture>) {
  const errors: string[] = []; const ticks: unknown[] = []; const children: { child: ChildProcess; output: () => string; exited: Promise<unknown> }[] = [];
  let dropResponse = false;
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:1'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unusable-isolated-sql-transport');
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'); vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true');
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
    if (target.origin !== 'http://127.0.0.1:1') throw new Error('Provider/network calls are forbidden in the execution evaluation.');
    if (init?.method === 'GET' && ['/rest/v1/products', '/rest/v1/inventory'].includes(target.pathname)) {
      assert.equal(target.searchParams.get('org_id'), 'eq.northline');
      const table = target.pathname.endsWith('/products') ? 'products' : 'inventory';
      return new Response(JSON.stringify(f.value(`select coalesce(jsonb_agg(to_jsonb(row)),'[]') from public.${table} row where org_id='northline';`)), { headers: { 'content-type': 'application/json' } });
    }
    if (!target.pathname.startsWith('/rest/v1/rpc/')) throw new Error('Unexpected database transport in the execution evaluation.');
    try { return new Response(JSON.stringify(f.call(target.pathname.slice('/rest/v1/rpc/'.length), JSON.parse(String(init?.body)))), { headers: { 'content-type': 'application/json' } }); }
    catch (error) { errors.push((error as Error).message); return new Response(JSON.stringify({ code: 'P0001', message: 'INTERNAL_ERROR' }), { status: 400, headers: { 'content-type': 'application/json' } }); }
  });
  vi.resetModules(); const { runRelationshipObjectiveTick, getRelationshipObjective, commandRelationshipObjective } = await import('../../src/server/agents/relationship-objective');
  const token = randomUUID() + randomUUID(); let origin: string;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST'); assert.equal(req.url, '/api/internal/relationship-agent/run');
      const headers = new Headers(); for (const [name, raw] of Object.entries(req.headers)) if (typeof raw === 'string') headers.set(name, raw);
      const result = await runRelationshipObjectiveTick(new Request(`${origin}${req.url}`, { method: 'POST', headers })); ticks.push(result);
      if (dropResponse) { dropResponse = false; res.destroy(); } else res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, data: result }));
    } catch (error) { errors.push((error as Error).message); res.writeHead(500).end(); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN', token);
  const start = () => {
    const child = spawn(process.execPath, ['scripts/relationship-agent-worker.mjs'], { cwd: root, env: { ...cleanEnv, AMBASSADORS_APP_ORIGIN: origin,
      AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN: token, AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_RELATIONSHIP_AGENT_ENABLED: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout!.on('data', chunk => { output += chunk; }); child.stderr!.on('data', chunk => { output += chunk; });
    const item = { child, output: () => output, exited: once(child, 'exit') }; children.push(item); return item;
  };
  const stop = async (item: ReturnType<typeof start>) => { item.child.kill('SIGTERM'); await item.exited; expect(item.child.exitCode).toBe(0); expect(item.output()).not.toContain(token); };
  const manager = { orgId: 'northline' as const, actorId: 'manager_demo', role: 'manager' as const, expiresAt: Date.now() + 3600000 };
  return { start, stop, ticks, errors, dropNextResponse() { dropResponse = true; },
    workspace(customer: string) { return getRelationshipObjective(manager, customer); },
    command(customer: string, input: Parameters<typeof commandRelationshipObjective>[2]) { return commandRelationshipObjective(manager, customer, input); },
    async close() { for (const item of children) if (item.child.exitCode === null && item.child.signalCode === null) { item.child.kill('SIGKILL'); await item.exited; }
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

describe.skipIf(process.env.AMBASSADORS_RELATIONSHIP_EXECUTION_EVALUATION !== 'true')('canonical governed relationship execution', () => {
  it('passes two clean actual-worker authorization, recovery and outcome journeys without providers', async () => {
    rmSync(`${root}/output/relationship-execution/verification.json`, { force: true }); const reports: unknown[] = [];
    for (let trial = 1; trial <= 2; trial++) {
      const f = fixture(); let created = false; let workers: Awaited<ReturnType<typeof workerHarness>> | undefined;
      try {
        expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
        expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
        f.sql(`create database ${database};`, 'postgres'); created = true; installRelationshipExecutionFixture(f.sql, root, database);
        const journeys = prepareRelationshipExecutionJourneys(f.sql, database); expect(journeys).toHaveLength(2);
        const cases: string[] = []; const note = (name: string) => cases.push(name);
        workers = await workerHarness(f);
        const read = (customer: string) => workers!.workspace(customer);
        const authorize = async (customer: string) => {
          const current = await read(customer); expect(current.execution?.preview).toBeTruthy();
          const input = { action: 'authorize_execution' as const, expectedActorId: 'manager_demo' as const, objectiveId: current.objective!.id,
            expectedVersion: current.objective!.version, expectedPreviewRevision: current.execution!.preview!.revision, idempotencyKey: key('authorize') };
          const result = await workers!.command(customer, input); expect(result.receipt.action).toBe('authorize_execution'); expect(result.receipt.idempotencyKey).toBe(input.idempotencyKey);
          expect(result.receipt.actorId).toBe('manager_demo'); expect(result.receipt.grantVersion).toBe(1); return { input, result };
        };
        const initialCommerce = f.commerce(); const initialNotifications = f.notifications();
        const preview1 = (await read('maya')).execution!.preview!; const preview2 = (await read('maya')).execution!.preview!;
        expect(preview1.revision).toBe(preview2.revision); expect(preview1.quantity).toBe(1); expect(preview1.discountPercent).toBe(10); expect(preview1.maxEffects).toBe(1);
        expect(preview1.product.id).not.toBe('dew-moisturizer'); expect(preview1.product.color).toBe('clear'); expect(preview1.product.beauty).toBeTruthy();
        expect(preview1.priceCents).toBe(Math.round(preview1.catalogPriceCents * 0.9)); note('canonical_preview_fixed_scope_stable_across_reads');
        const mayaAuthorization = await authorize('maya'); const jordanAuthorization = await authorize('jordan');
        expect(f.sql('select count(*) from ambassadors_local_recovery.offers;')).toBe('0'); expect(f.commerce()).toEqual(initialCommerce); expect(f.notifications()).toEqual(initialNotifications);
        note('manager_authorization_persists_one_shot_grants_without_drafts_or_notifications');
        const source = f.rpc('ambassadors_relationship_knowledge_sources', "'northline','operator_demo','customer','maya',null").sources.find((item: any) => item.kind === 'customer_profile');
        const noteInput = { scope: { kind: 'customer', customerId: 'maya' }, title: 'Delivery care context', body: 'Delivery recovery context is optional and grants no discount, permission or policy authority.', tags: [], expiresAt: new Date(Date.now() + 86400000).toISOString(), sourceRefs: [{ kind: source.kind, id: source.id, expectedRevision: source.revision }] };
        const knowledgeReceipt = f.rpc('ambassadors_relationship_knowledge_command', `'northline','operator_demo','propose',null,null,${j(noteInput)},${q(key('knowledge-propose'))}`);
        let knowledgeDetail = f.rpc('ambassadors_relationship_knowledge_detail', `'northline','operator_demo',${q(knowledgeReceipt.noteId)}::uuid,null`);
        f.rpc('ambassadors_relationship_knowledge_command', `'northline','manager_demo','review',${q(knowledgeReceipt.noteId)}::uuid,${q(knowledgeDetail.pendingRevision.id)}::uuid,${j({ expectedHeadVersion: knowledgeDetail.head.version, decision: 'approve', notes: 'Context only; the canonical grant remains unchanged.' })},${q(key('knowledge-review'))}`);
        knowledgeDetail = f.rpc('ambassadors_relationship_knowledge_detail', `'northline','operator_demo',${q(knowledgeReceipt.noteId)}::uuid,null`);
        f.rpc('ambassadors_relationship_knowledge_command', `'northline','operator_demo','correct',${q(knowledgeReceipt.noteId)}::uuid,null,${j({ ...noteInput, scope: undefined, expectedHeadVersion: knowledgeDetail.head.version, baseRevisionId: knowledgeDetail.head.latestRevision.id, body: 'Corrected delivery context remains context only, with every existing permission and policy intact.' })},${q(key('knowledge-correct'))}`);
        knowledgeDetail = f.rpc('ambassadors_relationship_knowledge_detail', `'northline','operator_demo',${q(knowledgeReceipt.noteId)}::uuid,null`);
        f.rpc('ambassadors_relationship_knowledge_command', `'northline','manager_demo','review',${q(knowledgeReceipt.noteId)}::uuid,${q(knowledgeDetail.pendingRevision.id)}::uuid,${j({ expectedHeadVersion: knowledgeDetail.head.version, decision: 'approve', notes: 'Approved corrected context, with no execution authority change.' })},${q(key('knowledge-review-correction'))}`);
        expect(f.value(`select ambassadors_local_relationship_execution.preview('northline','maya',${q(preview1.objectiveId)}::uuid,${q(preview1.product.id)});`).revision).toBe(preview1.revision);
        expect((await read('maya')).execution!.latest!.grant.id).toBe(mayaAuthorization.result.receipt.grantId);
        note('approved_note_correction_changes_context_without_revoking_canonical_grant');
        f.command('maya', 'pause'); expect((await read('maya')).execution!.latest!.status).toBe('paused');
        workers.dropNextResponse(); const firstWorker = workers.start();
        await until(async () => Boolean((await read('jordan')).execution?.latest?.receipt)); await workers.stop(firstWorker);
        expect((await read('jordan')).execution!.latest!.receipt!.status).toBe('draft_prepared'); expect((await read('maya')).execution!.latest!.receipt).toBeNull();
        expect(f.sql('select count(*) from ambassadors_local_recovery.offers;')).toBe('1'); note('paused_grant_does_not_starve_another_customer');
        note('actual_worker_lost_response_preserves_committed_atomic_draft');
        f.command('maya', 'resume'); const worker2 = workers.start(); const worker3 = workers.start();
        await until(async () => Boolean((await read('maya')).execution?.latest?.receipt)); await workers.stop(worker2); await workers.stop(worker3);
        expect(f.sql('select count(*) from ambassadors_local_recovery.offers;')).toBe('2'); expect(f.sql("select count(*) from ambassadors_local_recovery.offers where proposed_by='brand_agent';")).toBe('2');
        expect(f.sql("select count(*) from ambassadors_local_recovery.audit where actor_id='brand_agent' and action='proposed';")).toBe('2');
        expect(f.commerce()).toEqual(initialCommerce); expect(f.notifications()).toEqual(initialNotifications);
        note('real_worker_process_restart_and_two_workers_create_one_draft_per_grant'); note('brand_agent_audit_attribution_no_fake_purchase_run_or_draft_notification');
        const reinstall = (name: string) => f.sql(readFileSync(`${root}/scripts/${name}`, 'utf8').replaceAll("'ambassadors_demo_20261028'", `'${database}'`).replaceAll("'ambassadors_skincare_demo'", `'${database}'`));
        reinstall('local-relationship-objectives.sql');
        for (const customer of ['maya', 'jordan']) {
          const linked = (await read(customer)).execution!.latest!;
          expect(f.sql(`select ambassadors_local_relationship_execution.awaiting_offer('northline',${q(customer)},${q(linked.grant.caseId)});`)).toBe('t');
          f.command(customer, 'check'); expect((await read(customer)).proposal).toBeNull();
        }
        for (const installer of ['local-relationship-planning.sql', 'local-relationship-knowledge.sql', 'local-relationship-execution.sql']) reinstall(installer);
        note('observer_reinstall_preserves_live_execution_suppression_predicate');
        vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'false');
        expect((await workers.command('maya', mayaAuthorization.input)).receipt).toEqual(mayaAuthorization.result.receipt);
        expect((await workers.command('jordan', jordanAuthorization.input)).receipt).toEqual(jordanAuthorization.result.receipt);
        vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'true'); note('exact_authorization_replay_after_own_source_change_and_runtime_disable');
        for (const journey of journeys) {
          const customer = journey.customerId; f.command(customer, 'check'); let current = await read(customer); let execution = current.execution!.latest!;
          expect(execution.status).toBe('awaiting_manager'); expect(current.proposal).toBeNull(); expect(current.execution!.preview).toBeNull();
          const offerId = execution.receipt!.offerId!; let offer = f.rpc('ambassadors_local_recovery_case_get', `'northline','operator_demo',${q(execution.receipt!.caseId)}::uuid`).offer;
          expect(offer.id).toBe(offerId); expect(offer.status).toBe('proposed'); expect(new Date(offer.expiresAt).getTime()).toBeLessThanOrEqual(new Date(execution.grant.expiresAt).getTime());
          expect(() => f.rpc('ambassadors_local_recovery_offer_consent', `'northline',${q(customer)},${q(offerId)}::uuid,${offer.version},${q(key('unapproved-consent'))}`)).toThrow(/CONFLICT|CONSENT_REQUIRED/);
          expect(() => f.rpc('ambassadors_local_recovery_offer_decide', `'northline','operator_demo',${q(offerId)}::uuid,'approve',${offer.version},'Only a separate Manager may approve this exact offer.',${q(key('wrong-role'))}`)).toThrow(/UNAUTHORIZED/);
          note(`${customer}_pending_offer_suppresses_repeat_care_and_requires_separate_manager`);
          f.rpc('ambassadors_local_recovery_offer_decide', `'northline','manager_demo',${q(offerId)}::uuid,'approve',${offer.version},'Approved this exact fixed-price simulated offer with fresh customer consent still required.',${q(key('approve-offer'))}`);
          current = await read(customer); execution = current.execution!.latest!; expect(execution.status).toBe('awaiting_customer');
          f.command(customer, 'check'); expect((await read(customer)).proposal).toBeNull();
          offer = f.rpc('ambassadors_local_recovery_case_get', `'northline','operator_demo',${q(execution.receipt!.caseId)}::uuid`).offer;
          const purchaseInput = { customerId: customer, productId: offer.product.id, qty: 1, authorizationToken: randomUUID(), idempotencyKey: key('fresh-order') };
          expect(() => f.rpc('ambassadors_order', `'northline',${q(customer)},${j(purchaseInput)},false`)).toThrow(/CONSENT_REQUIRED/);
          const consent = f.rpc('ambassadors_local_recovery_offer_consent', `'northline',${q(customer)},${q(offerId)}::uuid,${offer.version},${q(key('fresh-consent'))}`);
          purchaseInput.authorizationToken = consent.authorizationToken;
          const order = f.rpc('ambassadors_order', `'northline',${q(customer)},${j(purchaseInput)},false`);
          expect(order.run.state).toBe('completed'); expect(order.receipt.totalCents).toBe(offer.priceCents); expect(offer.qty).toBe(1);
          expect(f.sql(`select quantity from public.orders where id=${q(order.orderId)};`)).toBe('1');
          expect(f.rpc('ambassadors_order', `'northline',${q(customer)},${j(purchaseInput)},false`)).toEqual(order);
          f.sql(`update ambassadors_local_recovery.offers set expires_at=clock_timestamp()-interval '1 second' where id=${q(offerId)};`);
          f.command(customer, 'check'); current = await read(customer); execution = current.execution!.latest!;
          expect(execution.status).toBe('redeemed'); expect(execution.recoveryPurchase!.receiptId).toBe(order.receipt.id); expect(execution.recoveryPurchase!.orderId).toBe(order.orderId);
          expect(execution.recoveryPurchase!.totalCents).toBe(order.receipt.totalCents); expect(current.proposal).toBeNull(); expect(current.objective!.state).toBe('waiting');
          expect(current.objective!.externalActions).toBe(0); expect(current.execution!.history.some(item => item.id === execution.id)).toBe(true);
          note(`${customer}_fresh_customer_consent_completes_receipt_backed_simulated_purchase`); note(`${customer}_purchase_replay_and_observer_wait_preserve_exact_linked_history`);
          expect(execution.reason).toContain('not marked resolved'); note(`${customer}_redemption_outranks_later_expiry_without_claiming_shipment_resolved`);
        }
        expect(f.sql('select count(*) from public.orders;')).toBe('4'); expect(f.sql('select count(*) from public.action_receipts;')).toBe('4');
        expect(workers.errors).toEqual([]); note('multi_wake_journeys_never_repeat_completed_care');
        const newJourney = async (vip = false, productId = 'dew-cleanser') => {
          const customer = 'customer-' + randomUUID();
          f.sql(`insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented,beauty)
            select ${q(customer)},org_id,'Fictional execution evaluation','new',preferred_styles,preferred_colors,size,8000,true,jsonb_set(beauty,'{vipEarlyAccess}',${j(vip)}) from public.customers where id='customer-00000000-0000-4000-8000-000000000004';`);
          const price = Number(f.sql(`select price_cents from public.products where id=${q(productId)};`));
          const consent = f.rpc('ambassadors_consent', `'northline',${q(customer)},${j({ customerId: customer, productId, maxPriceCents: price, idempotencyKey: key('fixture-consent') })}`);
          const order = f.rpc('ambassadors_order', `'northline',${q(customer)},${j({ customerId: customer, productId, qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: key('fixture-order') })},false`);
          expect(order.run.state).toBe('completed');
          f.rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(order.orderId)}::uuid,'Fictional tracking evidence confirms this saved parcel is delayed.',${q(key('fixture-delay'))}`);
          f.command(customer, 'start'); f.command(customer, 'check'); expect((await read(customer)).proposal!.kind).toBe('delivery_recovery_review'); return customer;
        };
        const authArgs = (customer: string, current: Awaited<ReturnType<typeof read>>, requestKey: string, product = current.execution!.preview!.product.id, runtime = true) =>
          `'northline','manager_demo',${q(customer)},${q(current.objective!.id)}::uuid,${current.objective!.version},'authorize_execution',${q(current.execution!.preview!.revision)},${q(product)},null,null,${q(requestKey)},${runtime}`;
        const revokeArgs = (customer: string, current: Awaited<ReturnType<typeof read>>, requestKey: string) =>
          `'northline','manager_demo',${q(customer)},${q(current.objective!.id)}::uuid,${current.objective!.version},'revoke_execution',null,null,${q(current.execution!.latest!.grant.id)}::uuid,${current.execution!.latest!.grant.version},${q(requestKey)},false`;
        const tick = () => f.rpc('ambassadors_relationship_execution_tick', "'northline'");
        const countDrafts = () => f.sql("select count(*) from ambassadors_local_recovery.offers where proposed_by='brand_agent';");
        const authorityCustomer = await newJourney(); const authorityWorkspace = await read(authorityCustomer); const authorityKey = key('authority');
        expect(() => f.rpc('ambassadors_relationship_execution_command', authArgs(authorityCustomer, authorityWorkspace, authorityKey, undefined, false))).toThrow(/NOT_CONFIGURED/);
        expect(() => f.rpc('ambassadors_relationship_execution_command', authArgs(authorityCustomer, authorityWorkspace, authorityKey).replace("'manager_demo'", "'operator_demo'"))).toThrow(/UNAUTHORIZED/);
        const oldAuthority = await f.session('begin isolation level repeatable read;select count(*) from public.products');
        const oldAuthorityResult = await oldAuthority.finish(`set role service_role;select public.ambassadors_relationship_execution_command(${authArgs(authorityCustomer, authorityWorkspace, authorityKey)});commit;`);
        expect(oldAuthorityResult.code).not.toBe(0); expect(oldAuthorityResult.error).toContain('CONFLICT');
        const authorityReceipt = f.rpc('ambassadors_relationship_execution_command', authArgs(authorityCustomer, authorityWorkspace, authorityKey));
        expect(() => f.rpc('ambassadors_relationship_execution_command', authArgs(authorityCustomer, { ...authorityWorkspace, objective: { ...authorityWorkspace.objective!, version: authorityWorkspace.objective!.version + 1 } }, authorityKey))).toThrow(/CONFLICT/);
        expect(() => f.sql(`set role service_role;update ambassadors_local_relationship_execution.grants set max_price_cents=max_price_cents+1 where id=${q(authorityReceipt.grantId)};`)).toThrow(/CONFLICT/);
        const authorityOldTick = await f.session('begin isolation level repeatable read;select count(*) from public.products');
        const oldTickResult = await authorityOldTick.finish("set role service_role;select public.ambassadors_relationship_execution_tick('northline');commit;");
        expect(oldTickResult.code).not.toBe(0); expect(oldTickResult.error).toContain('CONFLICT');
        const authorityCurrent = await read(authorityCustomer); f.rpc('ambassadors_relationship_execution_command', revokeArgs(authorityCustomer, authorityCurrent, key('authority-revoke')));
        note('fresh_authorization_and_execution_require_current_isolation_runtime_and_manager'); note('changed_replay_and_mutable_scope_terms_are_denied');
        const stopCustomer = await newJourney(); await authorize(stopCustomer); const stopBefore = countDrafts();
        const stopHolder = await f.session(`begin;select 1 from public.customers where id=${q(stopCustomer)} for update`);
        const stopApplication = key('stop-wait'); const stopTick = f.concurrent('ambassadors_relationship_execution_tick', "'northline'", stopApplication); await f.waitForLock(stopApplication);
        const stopObjective = (await read(stopCustomer)).objective!;
        expect((await stopHolder.finish(`set role service_role;select public.ambassadors_relationship_command('northline','operator_demo',${q(stopCustomer)},'stop',${q(stopObjective.id)}::uuid,${stopObjective.version},null,${q(key('stop-held'))});commit;`)).code).toBe(0);
        expect((await stopTick).code).toBe(0); expect((await read(stopCustomer)).execution!.latest!.status).toBe('blocked'); expect(countDrafts()).toBe(stopBefore);
        const stopReceipt = (await read(stopCustomer)).execution!.latest!.receipt; tick(); expect((await read(stopCustomer)).execution!.latest!.receipt).toEqual(stopReceipt);
        note('stop_commits_during_worker_customer_lock_wait_and_blocks_once');

        const pauseCustomer = await newJourney(); await authorize(pauseCustomer);
        const pauseHolder = await f.session(`begin;select 1 from public.customers where id=${q(pauseCustomer)} for update`);
        const pauseApplication = key('pause-wait'); const pauseTick = f.concurrent('ambassadors_relationship_execution_tick', "'northline'", pauseApplication); await f.waitForLock(pauseApplication);
        const pauseObjective = (await read(pauseCustomer)).objective!;
        await pauseHolder.finish(`set role service_role;select public.ambassadors_relationship_command('northline','operator_demo',${q(pauseCustomer)},'pause',${q(pauseObjective.id)}::uuid,${pauseObjective.version},null,${q(key('pause-held'))});commit;`);
        expect((await pauseTick).code).toBe(0); expect((await read(pauseCustomer)).execution!.latest!.grant.state).toBe('authorized'); expect((await read(pauseCustomer)).execution!.latest!.receipt).toBeNull();
        const originalExpiry = (await read(pauseCustomer)).execution!.latest!.grant.expiresAt; f.command(pauseCustomer, 'resume'); tick();
        expect((await read(pauseCustomer)).execution!.latest!.receipt!.status).toBe('draft_prepared'); expect((await read(pauseCustomer)).execution!.latest!.grant.expiresAt).toBe(originalExpiry);
        note('pause_wins_customer_lock_wait_and_resume_uses_original_unrenewed_grant');

        const revokeCustomer = await newJourney(); await authorize(revokeCustomer); const revokeCurrent = await read(revokeCustomer); const revokeBefore = countDrafts();
        const revokeHolder = await f.session(`begin;select 1 from ambassadors_local_relationship_objectives.objectives where id=${q(revokeCurrent.objective!.id)} for update`);
        const revokeApplication = key('revoke-wait'); const revokeTick = f.concurrent('ambassadors_relationship_execution_tick', "'northline'", revokeApplication); await f.waitForLock(revokeApplication);
        const revoked = await revokeHolder.finish(`set role service_role;select public.ambassadors_relationship_execution_command(${revokeArgs(revokeCustomer, revokeCurrent, key('revoke-held'))});commit;`);
        expect(revoked.code).toBe(0); expect((await revokeTick).code).toBe(0); expect((await read(revokeCustomer)).execution!.latest!.status).toBe('revoked'); expect(countDrafts()).toBe(revokeBefore);
        expect((await read(revokeCustomer)).execution!.latest!.receipt).toBeNull(); note('unused_grant_revocation_wins_objective_lock_wait_without_waiting_for_case');
        const terminalRevoke = await read(revokeCustomer);
        expect(() => f.rpc('ambassadors_relationship_execution_command', `'northline','manager_demo',${q(revokeCustomer)},${q(terminalRevoke.objective!.id)}::uuid,${terminalRevoke.objective!.version},'authorize_execution',${q(terminalRevoke.execution!.latest!.grant.previewRevision)},${q(terminalRevoke.execution!.latest!.grant.productId)},null,null,${q(key('renew-proposal'))},true`)).toThrow(/CONFLICT/);
        note('fresh_key_cannot_renew_a_terminal_proposal_grant');

        const expiryCustomer = await newJourney(); const expiryObjective = (await read(expiryCustomer)).objective!;
        f.sql(`update ambassadors_local_relationship_objectives.objectives set deadline_at=clock_timestamp()+interval '1.8 seconds' where id=${q(expiryObjective.id)};`); await authorize(expiryCustomer);
        const expiryCurrent = await read(expiryCustomer); const expiryProduct = expiryCurrent.execution!.latest!.grant.productId;
        const expiryHolder = await f.session(`begin;select 1 from public.products where id=${q(expiryProduct)} for update`);
        const expiryApplication = key('expiry-wait'); const expiryTick = f.concurrent('ambassadors_relationship_execution_tick', "'northline'", expiryApplication); await f.waitForLock(expiryApplication);
        await until(() => f.sql(`select clock_timestamp()>=${q(expiryCurrent.execution!.latest!.grant.expiresAt)}::timestamptz;`) === 't'); await expiryHolder.finish();
        expect((await expiryTick).code).toBe(0); expect((await read(expiryCustomer)).execution!.latest!.status).toBe('expired'); expect((await read(expiryCustomer)).execution!.latest!.receipt!.status).toBe('blocked');
        note('fresh_clock_after_product_lock_wait_expires_without_draft_or_renewal');

        for (const failure of ['price', 'stock', 'permission', 'color', 'feedback']) {
          const customer = await newJourney(); await authorize(customer); const current = await read(customer); const product = current.execution!.latest!.grant.productId;
          const savedProduct = f.value(`select to_jsonb(p) from public.products p where id=${q(product)};`); const savedStock = f.sql(`select qty from public.inventory where product_id=${q(product)} and location_id='ONLINE';`);
          if (failure === 'price') f.sql(`update public.products set price_cents=price_cents+100 where id=${q(product)};`);
          if (failure === 'stock') f.sql(`update public.inventory set qty=0 where product_id=${q(product)} and location_id='ONLINE';`);
          if (failure === 'permission') f.sql(`update public.customers set consented=false where id=${q(customer)};`);
          if (failure === 'color') f.sql(`update public.products set color='rose' where id=${q(product)};`);
          if (failure === 'feedback') f.rpc('ambassadors_local_recommendation_feedback_set', `'northline',${q(customer)},${q(product)},'not_for_me',0,${q(key('declined-product'))}`);
          const draftsBefore = countDrafts(); tick(); const outcome = await read(customer);
          expect(outcome.execution!.latest!.status).toBe('blocked'); expect(outcome.execution!.latest!.receipt!.offerId).toBeNull(); expect(countDrafts()).toBe(draftsBefore);
          const immutable = outcome.execution!.latest!.receipt; tick(); expect((await read(customer)).execution!.latest!.receipt).toEqual(immutable);
          f.sql(`update public.products set price_cents=${savedProduct.price_cents},color=${q(savedProduct.color)} where id=${q(product)};update public.inventory set qty=${savedStock} where product_id=${q(product)} and location_id='ONLINE';`);
          note(`canonical_${failure}_change_commits_one_blocked_result_without_repeated_effect`);
        }
        const operatorFirst = await newJourney(); const operatorFirstWorkspace = await read(operatorFirst); const operatorFirstPreview = operatorFirstWorkspace.execution!.preview!;
        const operatorFirstHolder = await f.session(`begin;select pg_advisory_xact_lock(hashtextextended('recovery-case:'||${q(operatorFirstPreview.caseId)},0))`);
        const authApplication = key('auth-case-wait'); const authPromise = f.concurrent('ambassadors_relationship_execution_command', authArgs(operatorFirst, operatorFirstWorkspace, key('auth-after-operator')), authApplication);
        await f.waitForLock(authApplication);
        const ordinaryProposalArgs = (preview: typeof operatorFirstPreview, requestKey: string) => `'northline','operator_demo',${q(preview.caseId)}::uuid,${q(preview.product.id)},${preview.caseVersion},${q(requestKey)}`;
        expect((await operatorFirstHolder.finish(`set role service_role;select public.ambassadors_local_recovery_offer_propose(${ordinaryProposalArgs(operatorFirstPreview, key('operator-wins'))});commit;`)).code).toBe(0);
        const staleAuthorization = await authPromise; expect(staleAuthorization.code).not.toBe(0); expect(staleAuthorization.error).toContain('CONFLICT');
        expect((await read(operatorFirst)).execution!.latest).toBeNull(); note('canonical_operator_draft_wins_case_lock_and_invalidates_waiting_authorization');

        const grantFirst = await newJourney(); const grantFirstWorkspace = await read(grantFirst); const grantFirstPreview = grantFirstWorkspace.execution!.preview!;
        const grantFirstHolder = await f.session(`begin;select pg_advisory_xact_lock(hashtextextended('recovery-case:'||${q(grantFirstPreview.caseId)},0))`);
        const operatorApplication = key('operator-after-auth'); const operatorPromise = f.concurrent('ambassadors_local_recovery_offer_propose', ordinaryProposalArgs(grantFirstPreview, key('operator-after-grant')), operatorApplication);
        await f.waitForLock(operatorApplication);
        expect((await grantFirstHolder.finish(`set role service_role;select public.ambassadors_relationship_execution_command(${authArgs(grantFirst, grantFirstWorkspace, key('grant-wins'))});commit;`)).code).toBe(0);
        expect((await operatorPromise).code).toBe(0); const grantFirstBefore = countDrafts(); tick();
        expect((await read(grantFirst)).execution!.latest!.status).toBe('blocked'); expect(countDrafts()).toBe(grantFirstBefore);
        note('authorization_then_canonical_operator_draft_blocks_agent_without_deadlock_or_duplicate');

        const releaseCustomer = await newJourney(); f.sql("update public.inventory set qty=3 where product_id='dew-lip-drop' and location_id='ONLINE';");
        const releaseWorkspace = await read(releaseCustomer); const releaseProposal = releaseWorkspace.proposal!;
        expect(f.rpc('ambassadors_relationship_execution_get', `'northline','manager_demo',${q(releaseCustomer)},'dew-lip-drop'`).preview).toBeNull();
        expect(() => f.rpc('ambassadors_local_recovery_offer_propose', `'northline','operator_demo',${q(releaseProposal.source.id)}::uuid,'dew-lip-drop',1,${q(key('nonvip-offer'))}`)).toThrow(/UNAUTHORIZED|CONFLICT/);
        const vipCustomer = await newJourney(true); const vipWorkspace = await read(vipCustomer);
        const vipPreview = f.rpc('ambassadors_relationship_execution_get', `'northline','manager_demo',${q(vipCustomer)},'dew-lip-drop'`).preview; expect(vipPreview).toBeTruthy();
        f.rpc('ambassadors_relationship_execution_command', `'northline','manager_demo',${q(vipCustomer)},${q(vipWorkspace.objective!.id)}::uuid,${vipWorkspace.objective!.version},'authorize_execution',${q(vipPreview.revision)},'dew-lip-drop',null,null,${q(key('vip-drop-authorize'))},true`);
        f.sql(`update public.customers set beauty=jsonb_set(beauty,'{vipEarlyAccess}','false') where id=${q(vipCustomer)};`); const beforeLostEntitlement = countDrafts(); tick();
        expect((await read(vipCustomer)).execution!.latest!.status).toBe('blocked'); expect(countDrafts()).toBe(beforeLostEntitlement);
        f.sql("update public.inventory set qty=0 where product_id='dew-lip-drop' and location_id='ONLINE';");
        note('vip_release_checked_in_direct_offer_api_and_again_after_grant_entitlement_loss');

        const legacyCustomer = await newJourney(); await authorize(legacyCustomer); tick(); let legacyCurrent = await read(legacyCustomer); const legacyOffer = legacyCurrent.execution!.latest!.receipt!.offerId!;
        f.sql(`update ambassadors_local_recovery.offers set product_snapshot=product_snapshot-'beauty' where id=${q(legacyOffer)};`);
        let legacyCase = f.rpc('ambassadors_local_recovery_case_get', `'northline','operator_demo',${q(legacyCurrent.execution!.latest!.grant.caseId)}::uuid`);
        f.rpc('ambassadors_local_recovery_offer_decide', `'northline','manager_demo',${q(legacyOffer)}::uuid,'approve',${legacyCase.offer.version},'The legacy snapshot preserves every original captured field.',${q(key('legacy-approve'))}`);
        legacyCase = f.rpc('ambassadors_local_recovery_case_get', `'northline','operator_demo',${q(legacyCurrent.execution!.latest!.grant.caseId)}::uuid`);
        expect(f.rpc('ambassadors_local_recovery_portal_offers', `'northline',${q(legacyCustomer)},${q(legacyCustomer)}`).offers.find((offer: any) => offer.id === legacyOffer).canPurchase).toBe(true);
        const legacyProduct = legacyCase.offer.product.id; f.sql(`update public.products set name=name||' changed' where id=${q(legacyProduct)};`);
        expect(f.rpc('ambassadors_local_recovery_portal_offers', `'northline',${q(legacyCustomer)},${q(legacyCustomer)}`).offers.find((offer: any) => offer.id === legacyOffer).canPurchase).toBe(false);
        note('legacy_offer_snapshot_may_omit_only_new_beauty_field_but_other_changes_still_block');
        f.sql(`insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values
          ('execution-apparel-original','northline','Original jacket','Outerwear','black',array['minimal'],5000,false),
          ('execution-apparel-match','northline','Alternative jacket','Outerwear','black',array['minimal'],4000,false),
          ('execution-apparel-wrong','northline','Blue jacket','Outerwear','blue',array['minimal'],3000,false);
          insert into public.inventory(id,org_id,product_id,location_id,qty) select 'inventory-'||id,org_id,id,'ONLINE',10 from public.products where id like 'execution-apparel-%';`);
        const apparelCustomer = await newJourney(false, 'execution-apparel-original'); let apparelWorkspace = await read(apparelCustomer);
        expect(apparelWorkspace.execution!.preview!.product.id).toBe('execution-apparel-match'); expect(apparelWorkspace.execution!.preview!.product.beauty).toBeUndefined();
        expect(() => f.rpc('ambassadors_local_recovery_offer_propose', `'northline','operator_demo',${q(apparelWorkspace.execution!.preview!.caseId)}::uuid,'execution-apparel-wrong',1,${q(key('wrong-apparel-color'))}`)).toThrow(/INVALID_INPUT/);
        await authorize(apparelCustomer); tick(); apparelWorkspace = await read(apparelCustomer);
        expect(apparelWorkspace.execution!.latest!.receipt!.status).toBe('draft_prepared'); expect(apparelWorkspace.execution!.latest!.grant.productId).toBe('execution-apparel-match');
        note('shared_selection_and_mutation_preserve_apparel_same_color_policy');
        const historical = (await read(pauseCustomer)).execution!.latest!; const historicalOffer = historical.receipt!.offerId!;
        let historicalCase = f.rpc('ambassadors_local_recovery_case_get', `'northline','operator_demo',${q(historical.grant.caseId)}::uuid`);
        f.rpc('ambassadors_local_recovery_offer_decide', `'northline','manager_demo',${q(historicalOffer)}::uuid,'reject',${historicalCase.offer.version},'Declined this exact saved offer; future care requires a new human review.',${q(key('reject-historical'))}`);
        f.command(pauseCustomer, 'check'); const differentSource = await read(pauseCustomer); expect(differentSource.proposal?.kind).toBe('delivery_recovery_review');
        expect(differentSource.execution!.latest!.status).toBe('rejected'); expect(differentSource.execution!.latest!.grant.id).toBe(historical.grant.id);
        const replacement = differentSource.execution!.preview!; expect(replacement).toBeTruthy();
        f.rpc('ambassadors_local_recovery_offer_propose', `'northline','operator_demo',${q(replacement.caseId)}::uuid,${q(replacement.product.id)},${replacement.caseVersion},${q(key('replacement-human-offer'))}`);
        const afterReplacement = await read(pauseCustomer); expect(afterReplacement.execution!.latest!.offer!.id).toBe(historicalOffer);
        expect(afterReplacement.execution!.latest!.status).toBe('rejected'); expect(afterReplacement.execution!.latest!.receipt!.offerId).toBe(historicalOffer);
        expect(afterReplacement.execution!.history).toHaveLength(1); note('rejected_execution_tracks_its_exact_old_offer_after_human_replacement');
        expect(f.sql("select has_schema_privilege('anon','ambassadors_local_relationship_execution','usage') or has_schema_privilege('authenticated','ambassadors_local_relationship_execution','usage');")).toBe('f');
        expect(f.sql("select has_table_privilege('service_role','ambassadors_local_relationship_execution.receipts','update,delete');")).toBe('f');
        note('execution_storage_is_private_with_append_only_receipts');

        // Scripted provider evidence exercises canonical C49 application; this is
        // not a real model generation, and no plan/proposal row is inserted here.
        const modelOrderId = f.sql("select redemption_order_id from ambassadors_local_recovery.offers where customer_id='maya' and status='redeemed' order by created_at limit 1;");
        const modelCase = f.rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(modelOrderId)}::uuid,'A fresh fictional delay affects this separately completed recovery purchase.',${q(key('model-delay'))}`);
        f.command('maya', 'stop'); f.command('maya', 'start');
        const restartedModelWorkspace = await read('maya'); expect(restartedModelWorkspace.execution!.history).toEqual([]); expect(restartedModelWorkspace.execution!.latest).toBeNull();
        expect(f.sql("select count(*) from ambassadors_local_relationship_execution.grants where customer_id='maya';")).toBe('1');
        let modelWorkspace = f.workspace('maya'); f.rpc('ambassadors_relationship_planner_configure', 'true');
        f.rpc('ambassadors_relationship_planner_mode', `'northline','manager_demo','maya',${q(modelWorkspace.objective.id)}::uuid,${modelWorkspace.objective.version},'model_assisted',${q(key('model-mode'))},true`);
        f.command('maya', 'check');
        const modelClaim = f.rpc('ambassadors_relationship_planning_claim', `${q(randomUUID())}::uuid`); expect(modelClaim.customerId).toBe('maya');
        expect(modelClaim.input.candidates).toHaveLength(1); const chosen = modelClaim.input.candidates[0]; expect(chosen.kind).toBe('delivery_recovery_review');
        const modelPhaseArgs = (phase: string, count: number | null = null) => `${q(modelClaim.id)}::uuid,${q(modelClaim.owner)}::uuid,${modelClaim.fence},${q(phase)},${count ?? 'null'}`;
        for (const phase of ['counting', 'counted', 'generating']) f.rpc('ambassadors_relationship_planning_step', modelPhaseArgs(phase, phase === 'counted' ? 500 : null));
        const modelDecision = { capability: 'propose_care', candidateRef: chosen.ref, evidenceRefs: chosen.evidenceRefs };
        const scriptedEnvelope = { providerResponseId: 'resp_scripted_execution_' + ++serial, model: 'gpt-5.4-mini-2026-03-17',
          inputTokensKnown: 500, outputTokensKnown: 40, rawDecision: { ...modelDecision, reasonCode: null }, errorCode: null };
        f.rpc('ambassadors_relationship_planning_record', `${q(modelClaim.id)}::uuid,${q(modelClaim.owner)}::uuid,${modelClaim.fence},${j(scriptedEnvelope)}`);
        expect(f.rpc('ambassadors_relationship_planning_finish', `${q(modelClaim.id)}::uuid,${q(modelClaim.owner)}::uuid,${modelClaim.fence},'apply',${j(modelDecision)},null`).status).toBe('applied');
        let modeled = await read('maya'); const modelPlan = modeled.planner!.latestPlan!; const modeledProposal = modeled.proposal!;
        expect(modeledProposal.source.id).toBe(modelCase.id); expect(modelPlan.proposalId).toBe(modeledProposal.id);
        expect(modelPlan.attemptId).toBe(modelClaim.id); expect(modelPlan.decision.capability).toBe('propose_care');
        const planAuthorization = await authorize('maya');
        expect(planAuthorization.result.workspace.execution!.latest!.grant.planId).toBe(modelPlan.id);
        expect(planAuthorization.result.workspace.execution!.latest!.grant.proposalId).toBe(modeledProposal.id);
        note('canonical_c49_plan_creates_care_proposal_and_governed_grant_bound_to_actual_plan');
        const modelProfile = f.rpc('ambassadors_relationship_knowledge_sources', "'northline','operator_demo','customer','maya',null").sources.find((item: any) => item.kind === 'customer_profile');
        const modelKnowledge = f.rpc('ambassadors_relationship_knowledge_detail', `'northline','operator_demo',${q(knowledgeReceipt.noteId)}::uuid,null`);
        f.rpc('ambassadors_relationship_knowledge_command', `'northline','operator_demo','correct',${q(knowledgeReceipt.noteId)}::uuid,null,${j({ expectedHeadVersion: modelKnowledge.head.version,
          baseRevisionId: modelKnowledge.head.latestRevision.id, title: noteInput.title, body: 'Harmless corrected delivery context preserves the exact separately approved recovery-draft capability.', tags: [], expiresAt: noteInput.expiresAt,
          sourceRefs: [{ kind: modelProfile.kind, id: modelProfile.id, expectedRevision: modelProfile.revision }] })},${q(key('model-note-correction'))}`);
        const correctedModelKnowledge = f.rpc('ambassadors_relationship_knowledge_detail', `'northline','operator_demo',${q(knowledgeReceipt.noteId)}::uuid,null`);
        f.rpc('ambassadors_relationship_knowledge_command', `'northline','manager_demo','review',${q(knowledgeReceipt.noteId)}::uuid,${q(correctedModelKnowledge.pendingRevision.id)}::uuid,${j({ expectedHeadVersion: correctedModelKnowledge.head.version, decision: 'approve', notes: 'Context changes do not revoke separately approved canonical authority.' })},${q(key('model-note-review'))}`);
        modelWorkspace = f.workspace('maya');
        f.rpc('ambassadors_relationship_planner_mode', `'northline','manager_demo','maya',${q(modelWorkspace.objective.id)}::uuid,${modelWorkspace.objective.version},'deterministic',${q(key('model-off-after-grant'))},false`);
        modeled = await read('maya'); expect(modeled.proposal!.id).toBe(modeledProposal.id); expect(modeled.execution!.latest!.grant.state).toBe('authorized');
        const modelBudgetBeforeExecution = modeled.planner!.budget; const modelWorker = workers.start();
        await until(async () => (await read('maya')).execution!.latest!.receipt?.status === 'draft_prepared'); await workers.stop(modelWorker);
        modeled = await read('maya'); expect(modeled.execution!.latest!.grant.planId).toBe(modelPlan.id); expect(modeled.execution!.latest!.receipt!.status).toBe('draft_prepared');
        expect(modeled.planner!.budget).toEqual(modelBudgetBeforeExecution); expect(modeled.planner!.budget.generationRequestsUsed).toBe(1);
        note('note_correction_and_model_mode_change_preserve_canonical_plan_linked_execution');
        note('plan_linked_actual_worker_draft_adds_no_generation_or_provider_call');
        expect(workers.errors).toEqual([]);
        expect(cases.length).toBeGreaterThanOrEqual(40); reports.push({ trial, cases, scriptedProviderEvidence: { counts: 1, generations: 1, inputTokens: 500, outputTokens: 40 },
          proof: 'Canonical C49 phase/envelope/application RPCs use scripted provider evidence; actual worker subprocess and processor execute C51. No live provider or model comprehension proof.' });
      } finally { if (workers) await workers.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
        if (created) f.sql(`drop database ${database} with(force);`, 'postgres'); rmSync(f.temporary, { recursive: true, force: true }); }
    }
    mkdirSync(`${root}/output/relationship-execution`, { recursive: true });
    writeFileSync(`${root}/output/relationship-execution/verification.json`, JSON.stringify({ status: 'PASSED', recordedAt: new Date().toISOString(), database,
      databaseDropped: true, actualProviderCalls: 0, retainedDatabaseTouched: false, trials: reports }, null, 2) + '\n');
  }, 240000);
});
