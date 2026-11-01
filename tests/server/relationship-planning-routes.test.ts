import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc, isDbConfigured: () => true, ORG_ID: 'northline', getDb: vi.fn() }));
vi.mock('../../src/server/agents/relationship-execution', () => ({ relationshipExecutionEnabled: () => false, processNextRelationshipExecution: async () => ({ processed: false }), getRelationshipExecution: async () => ({ enabled: false, preview: null, unavailableReason: null, latest: null, history: [], historyLimit: 20 }) }));
import { AppError } from '../../src/server/errors';
import { issueSession } from '../../src/server/auth';
import { POST } from '../../src/app/api/v1/customers/[id]/relationship-objective/planner/route';
import { GET } from '../../src/app/api/v1/customers/[id]/relationship-objective/route';
const origin = 'http://127.0.0.1:3016';
const objectiveId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = { objectiveId, expectedVersion: 2, mode: 'deterministic', expectedActorId: 'manager_demo', idempotencyKey: 'planner-mode-test-key' };
const context = { params: Promise.resolve({ id: 'maya' }) };
function request(input: unknown, persona = 'manager_demo', extra: Record<string, string> = {}) {
  return new Request(`${origin}/api/v1/customers/maya/relationship-objective/planner`, { method: 'POST', headers: { cookie: issueSession(persona).cookie, origin, 'content-type': 'application/json', ...extra }, body: JSON.stringify(input) });
}
const workspace = { customerId: 'maya', brain: { fingerprint: 'fresh', customer: { profile: { id: 'maya' } } }, objective: { id: objectiveId, customerId: 'maya', version: 7 }, proposal: null, history: [], runtime: { enabled: true, lastWorkerCheckAt: null },
  planner: { mode: 'model_assisted', enabled: true, status: 'unknown', latestAttempt: { id: 'historical-unknown', status: 'unknown' }, latestPlan: null, budget: { turnsUsed: 1, generationRequestsUsed: 1, tokensReserved: 6600, estimatedCostReservedMicros: 7200 } } };
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'private-test-session-secret-only-123456789');
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'); vi.stubEnv('OPENAI_API_KEY', '');
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_relationship_workspace') return workspace;
    if (args.p_mode === 'model_assisted' && !args.p_runtime_enabled) throw new AppError('NOT_CONFIGURED', 'Runtime model planning is disabled.');
    return { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', action: 'planner_mode', mode: args.p_mode, objectiveId, customerId: args.p_customer, actorId: args.p_actor, idempotencyKey: args.p_key, version: 3, createdAt: '2026-11-01T00:00:00Z' };
  });
});
afterEach(() => vi.unstubAllEnvs());
describe('Manager model planning approval boundary', () => {
  it.each(['operator_demo', 'maya'])('does not allow %s to change planning mode', async persona => {
    expect((await POST(request({ ...base, expectedActorId: persona }, persona), context)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('rejects an old staff tab after its server identity changed', async () => {
    expect((await POST(request({ ...base, expectedActorId: 'operator_demo' }), context)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([{}, { 'OPENAI_API_KEY': 'fixture-key-only' }, { AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED: 'true' }])('requires both feature opt-in and configured access before model-mode approval %#', async env => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value!);
    expect((await POST(request({ ...base, mode: 'model_assisted' }), context)).status).toBe(503);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc.mock.calls[0][1].p_runtime_enabled).toBe(false);
  });
  it('enables only the fixed server capability and returns a freshly read workspace', async () => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'true'); vi.stubEnv('OPENAI_API_KEY', 'fixture-key-never-sent');
    const response = await POST(request({ ...base, mode: 'model_assisted' }), context);
    expect(response.status).toBe(200); const result = await response.json();
    expect(result.data.receipt.version).toBe(3); expect(result.data.workspace.objective.version).toBe(7);
    expect(mocks.rpc.mock.calls[0]).toEqual(['ambassadors_relationship_planner_mode', { p_org: 'northline', p_actor: 'manager_demo', p_customer: 'maya', p_objective: objectiveId, p_expected_version: 2, p_mode: 'model_assisted', p_key: base.idempotencyKey, p_runtime_enabled: true }]);
    expect(mocks.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_relationship_planner_mode', 'ambassadors_relationship_workspace']);
    expect(JSON.stringify(result)).not.toContain('fixture-key-never-sent');
  });
  it('recovers an exact committed enable receipt after the runtime flag and key become unavailable', async () => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'true'); vi.stubEnv('OPENAI_API_KEY', 'fixture-key-never-sent');
    const original = mocks.rpc.getMockImplementation()!; let savedReceipt: unknown; let lostWorkspace = true;
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name.endsWith('_mode')) { if (!savedReceipt) savedReceipt = await original(name, args); return savedReceipt; }
      if (lostWorkspace) { lostWorkspace = false; throw new Error('refresh response lost after commit'); }
      return workspace;
    });
    const input = { ...base, mode: 'model_assisted' };
    expect((await POST(request(input), context)).status).toBe(500);
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'); vi.stubEnv('OPENAI_API_KEY', '');
    const response = await POST(request(input), context); expect(response.status).toBe(200);
    const recovered = await response.json();
    expect(recovered.data.receipt).toEqual(savedReceipt);
    expect(recovered.data.workspace.planner).toMatchObject({ enabled: false, status: 'disabled' });
    expect(mocks.rpc.mock.calls.filter(call => call[0].endsWith('_mode')).map(call => call[1].p_runtime_enabled)).toEqual([true, false]);
  });
  it('allows a Manager to disable planning even when model access is unavailable', async () => {
    const response = await POST(request(base), context);
    expect(response.status).toBe(200);
    expect(mocks.rpc.mock.calls[0][1].p_mode).toBe('deterministic');
  });
  it.each([{ maxTurns: 400 }, { maxEstimatedCostMicros: 999999 }, { model: 'caller-chosen-model' }, { apiKey: 'caller-secret' }, { customerId: 'jordan' }, { mode: 'automatic_purchase' }])('rejects caller-owned budget, model and scope fields %#', async patch => {
    expect((await POST(request({ ...base, ...patch }), context)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('requires explicit same-origin approval', async () => {
    expect((await POST(request(base, 'manager_demo', { origin: 'https://evil.invalid' }), context)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('does not acknowledge a receipt for a different requested mode', async () => {
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name.endsWith('_mode') ? { ...await original(name, args), mode: 'model_assisted' } : original(name, args));
    expect((await POST(request(base), context)).status).toBe(500);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('shows disabled runtime with historical unknown evidence when providers are off', async () => {
    const response = await GET(new Request(`${origin}/api/v1/customers/maya/relationship-objective`, { headers: { cookie: issueSession('manager_demo').cookie } }), context);
    expect(response.status).toBe(200); const result = await response.json();
    expect(result.data.planner).toMatchObject({ enabled: false, status: 'disabled', latestAttempt: { status: 'unknown' }, budget: { turnsUsed: 1, tokensReserved: 6600 } });
  });
});
