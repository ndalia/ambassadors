import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { installRelationshipPlannerFixture } from '../../scripts/relationship-planner-fixture.mjs';
import { AppError } from '../../src/server/errors';

// Only SQL transport is adapted. The processor and OpenAI SDK/provider are real.
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: (name: string, args: Record<string, unknown>) => transport.rpc(name, args) }));
import { processNextRelationshipPlanningAttempt } from '../../src/server/agents/relationship-planning';

const database = 'ambassadors_relationship_planner_test';
const root = fileURLToPath(new URL('../..', import.meta.url));
const directory = `${root}/output/relationship-planner`;
const requested = process.env.AMBASSADORS_RELATIONSHIP_PLANNER_LIVE !== undefined;
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe.skipIf(!requested)('one explicitly bounded fictional relationship-planning provider check', () => {
  it('runs at most one count and one generation against an owned disposable SQL fixture', async () => {
    expect(process.env.AMBASSADORS_RELATIONSHIP_PLANNER_LIVE).toBe('confirm-one-count-and-generation');
    expect(process.env.AMBASSADORS_RELATIONSHIP_PLANNER_LIVE_DATABASE).toBe(database);
    expect(Number(process.versions.node.split('.')[0])).toBeGreaterThanOrEqual(24);
    expect(Boolean(process.env.OPENAI_API_KEY?.trim()), 'Configured existing OpenAI access is required; no key is loaded or written by this test.').toBe(true);

    mkdirSync(directory, { recursive: true });
    const intent = { id: randomUUID(), createdAt: new Date().toISOString(), database, maxCountRequests: 1, maxGenerationRequests: 1,
      model: 'gpt-5.4-mini-2026-03-17', maxInputTokens: 6000, maxOutputTokens: 600, maxEstimatedCostMicros: 7200 };
    // Exclusive, immutable intent survives every outcome. An existing file forbids another run.
    writeFileSync(`${directory}/live-intent.json`, JSON.stringify(intent, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const temporary = mkdtempSync(`${tmpdir()}/ambassadors-planner-live-`);
    writeFileSync(`${temporary}/empty`, '', { mode: 0o600 });
    const pgEnv: NodeJS.ProcessEnv = { NODE_ENV: 'test', PATH: process.env.PATH, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username,
      PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
    let created = false; let passed = false; let objectiveId: string | null = null;
    let report: Record<string, unknown> = { status: 'PREPARING', intentId: intent.id, database,
      proofBoundary: 'Actual relationship processor and OpenAI SDK over canonical disposable SQL RPC transport; this is not Next.js authentication or customer-contact proof.' };
    const requests = { count: 0, generation: 0 };
    const network: { phase: string; status: number; requestId: string | null }[] = [];
    function sql(input: string, target = database): string {
      if (![database, 'postgres'].includes(target)) throw new Error('Foreign database target refused.');
      try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input, env: { ...pgEnv, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: 'pipe' }).trim(); }
      catch (error) {
        const detail = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr) : '';
        const code = detail.match(/ERROR:\s+(CONFLICT|INVALID_INPUT|NOT_FOUND|UNAUTHORIZED|NOT_CONFIGURED|CONSENT_REQUIRED)\b/)?.[1];
        if (code) throw new AppError(code, 'The disposable SQL action was rejected.');
        throw new Error('The isolated live-check SQL transport failed.');
      }
    }
    const q = (value: unknown) => value === null || value === undefined ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
    const json = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;
    const value = (input: string) => JSON.parse(sql(input));
    const rpc = (name: string, args: string) => value(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
    const workspace = () => rpc('ambassadors_relationship_workspace', "'northline','manager_demo','maya'");
    const key = (suffix: string) => `live-${intent.id}-${suffix}`;
    function effects(): string[] {
      return ['public.orders', 'public.action_receipts', 'public.inventory', 'public.human_cases', 'public.playbooks', 'public.agent_tasks', 'ambassadors_local_workflow_jobs.jobs', 'ambassadors_local_recovery.offers']
        .map(table => sql(`select md5(coalesce(string_agg(row::text,',' order by row::text),'')) from (select to_jsonb(t) row from ${table} t) rows;`));
    }
    try {
      expect(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres'), 'A preexisting target is never reused or reset.').toBe('f');
      sql(`create database ${database};`, 'postgres'); created = true;
      installRelationshipPlannerFixture(sql, root, database);
      // Two consent-backed blocked purchases provide real eligible fulfillment cases.
      for (let index = 1; index <= 2; index++) {
        const consent = rpc('ambassadors_consent', `'northline','maya',${json({ customerId: 'maya', productId: 'dew-lip-drop', maxPriceCents: 2400, idempotencyKey: key(`consent-${index}`) })}`);
        const order = rpc('ambassadors_order', `'northline','maya',${json({ customerId: 'maya', productId: 'dew-lip-drop', qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: key(`order-${index}`) })},false`);
        expect(order.run.state).toBe('needs_human');
      }
      rpc('ambassadors_relationship_command', `'northline','operator_demo','maya','start',null,null,null,${q(key('start'))}`);
      let current = workspace(); objectiveId = current.objective.id;
      rpc('ambassadors_relationship_planner_mode', `'northline','manager_demo','maya',${q(objectiveId)}::uuid,${current.objective.version},'model_assisted',${q(key('enable'))},true`);
      current = workspace();
      rpc('ambassadors_relationship_command', `'northline','operator_demo','maya','check',${q(objectiveId)}::uuid,${current.objective.version},null,${q(key('check'))}`);
      current = workspace();
      expect(current.planner.latestAttempt.status).toBe('reserved');
      expect(current.proposal).toBeNull();
      const baseline = effects();
      const prepared = value(`set role service_role;select jsonb_build_object('attemptId',id,'objectiveId',objective_id,'fingerprint',fingerprint,'input',bundle->'input') from ambassadors_local_relationship_planning.attempts where objective_id=${q(objectiveId)};`);
      writeFileSync(`${directory}/live-prepared.json`, JSON.stringify({ intentId: intent.id, ...prepared }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

      const allowedRpc = new Set(['ambassadors_relationship_planning_claim', 'ambassadors_relationship_planning_step', 'ambassadors_relationship_planning_record', 'ambassadors_relationship_planning_finish']);
      transport.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (!allowedRpc.has(name) || Object.keys(args).some(field => !/^p_[a-z_]+$/.test(field))) throw new Error('Unexpected live-check SQL capability.');
        if (name.endsWith('_step') && ['counting', 'generating'].includes(String(args.p_step))) {
          writeFileSync(`${directory}/live-${args.p_step}-intent.json`, JSON.stringify({ intentId: intent.id, attemptId: args.p_id, phase: args.p_step, createdAt: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 });
        }
        const parameters = Object.entries(args).map(([field, v]) => `${field}=>${v === null ? 'null' : typeof v === 'object' ? json(v) : typeof v === 'number' ? Number.isSafeInteger(v) ? String(v) : (() => { throw new Error('Invalid numeric RPC value.'); })() : q(v)}`).join(',');
        return rpc(name, parameters);
      });
      const realFetch = globalThis.fetch;
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const phase = url.pathname === '/v1/responses/input_tokens' ? 'count' : url.pathname === '/v1/responses' ? 'generation' : null;
        if (url.origin !== 'https://api.openai.com' || url.search || !phase || (init?.method || (input instanceof Request ? input.method : 'GET')) !== 'POST') throw new Error('Unexpected live provider capability.');
        requests[phase] += 1;
        if (requests[phase] > 1) throw new Error('The one-request live bound was reached.');
        const response = await realFetch(input, { ...init, redirect: 'error' });
        network.push({ phase, status: response.status, requestId: response.headers.get('x-request-id') });
        return response;
      });
      vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'true');
      const result = await processNextRelationshipPlanningAttempt();
      current = workspace();
      const attempt = value(`set role service_role;select jsonb_build_object('attempt',ambassadors_local_relationship_planning.attempt_json(a),'envelope',envelope,'fingerprint',fingerprint) from ambassadors_local_relationship_planning.attempts a where objective_id=${q(objectiveId)};`);
      report = { ...report, result, providerRequests: requests, network, objective: current.objective, planner: current.planner, proposal: current.proposal, receipt: attempt,
        effectsUnchanged: JSON.stringify(effects()) === JSON.stringify(baseline), inputSha256: createHash('sha256').update(JSON.stringify(prepared.input)).digest('hex') };
      expect(requests).toEqual({ count: 1, generation: 1 });
      expect(current.planner.budget).toMatchObject({ turnsUsed: 1, countRequestsUsed: 1, generationRequestsUsed: 1, tokensReserved: 0, estimatedCostReservedMicros: 0 });
      expect(current.planner.latestAttempt.status).toBe('applied'); expect(current.planner.latestAttempt.providerResponseId).toBeTruthy();
      expect(current.planner.latestPlan.policy.status).toBe('allowed'); expect(current.planner.latestPlan.applicability).toBe('current');
      expect(current.proposal.source).toEqual(current.planner.latestPlan.decision.source); expect(report.effectsUnchanged).toBe(true);
      passed = true; report.status = 'PASSED';
    } finally {
      if (!passed) {
        report.status = 'FAILED_OR_UNKNOWN';
        if (created && objectiveId) {
          try { report.savedWorkspace = workspace(); } catch { report.savedWorkspaceUnavailable = true; }
        }
      }
      report.providerRequests = requests; report.network = network;
      report.disposableDatabaseRetained = created && !passed && requests.count + requests.generation > 0;
      writeFileSync(`${directory}/live-verification.json`, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      if (created && !report.disposableDatabaseRetained) sql(`drop database ${database} with(force);`, 'postgres');
      rmSync(temporary, { recursive: true, force: true });
    }
  }, 90000);
});
