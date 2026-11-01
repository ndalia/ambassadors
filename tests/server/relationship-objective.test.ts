import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelationshipObjectiveWorkspace } from '../../src/contracts';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn(() => true) }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc, isDbConfigured: mocks.configured }));
vi.mock('../../src/server/agents/relationship-execution', () => ({ relationshipExecutionEnabled: () => false, processNextRelationshipExecution: async () => ({ processed: false }), getRelationshipExecution: async () => ({ enabled: false, preview: null, unavailableReason: null, latest: null, history: [], historyLimit: 20 }) }));
import { commandRelationshipObjective, getRelationshipObjective, relationshipCheckInput, relationshipControlInput, relationshipDecisionInput, relationshipStartInput } from '../../src/server/agents/relationship-objective';
const operator = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 10000 };
const objectiveId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const receipt = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', action: 'check', objectiveId, customerId: 'maya', actorId: 'operator_demo', idempotencyKey: 'check-objective-key', version: 2, createdAt: '2026-11-01T00:00:00+00:00' };
const command = { action: 'check' as const, objectiveId, expectedVersion: 1, expectedActorId: 'operator_demo' as const, idempotencyKey: receipt.idempotencyKey };
function workspace(version = 2): RelationshipObjectiveWorkspace {
  return { customerId: 'maya', brain: { asOf: receipt.createdAt, customer: { profile: { id: 'maya', name: 'Maya', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 10000, consented: true }, profileRevision: 1, brainRevision: 1, messagePreference: 'proactive', source: 'seed', updatedAt: receipt.createdAt }, fingerprint: 'fresh-brain', purchases: [], issues: [], business: { procedures: [], workflows: [] }, limits: { purchases: 20, issues: 20, procedures: 20, truncated: false } },
    objective: { id: objectiveId, customerId: 'maya', kind: 'relationship_care', state: 'waiting', version, reason: 'Waiting.', lastBrainFingerprint: null, createdAt: receipt.createdAt, deadlineAt: receipt.createdAt, lastEvaluatedAt: null, nextWakeAt: null, evaluations: 0, maxEvaluations: 2880, cadenceSeconds: 900, modelCalls: 0, externalActions: 0 }, runtime: { enabled: false, lastWorkerCheckAt: null }, proposal: null, history: [], historyLimit: 20 };
}
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'); mocks.configured.mockReturnValue(true);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'false');
  mocks.rpc.mockImplementation(async (name: string) => name === 'ambassadors_relationship_command' ? receipt : workspace());
});
afterEach(() => vi.unstubAllEnvs());
describe('relationship objective service authority and replay', () => {
  it.each([
    { ...operator, role: 'customer', actorId: 'maya', customerId: 'maya' },
    { ...operator, orgId: 'foreign' }, { ...operator, actorId: 'manager_demo' },
  ])('rejects an unauthorized principal before persistence %#', async principal => {
    await expect(commandRelationshipObjective(principal as typeof operator, 'maya', command)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('fences an old staff tab after the server session role changes', async () => {
    await expect(commandRelationshipObjective({ ...operator, role: 'manager', actorId: 'manager_demo' }, 'maya', command)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each(['supabase', 'disabled'])('does not enable local SQL in %s mode', async mode => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', mode);
    await expect(getRelationshipObjective(operator, 'maya')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('requires configured persistence', async () => {
    mocks.configured.mockReturnValue(false);
    await expect(getRelationshipObjective(operator, 'maya')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('returns an immutable command receipt with a separately fresh workspace on replay', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name === 'ambassadors_relationship_command' ? receipt : workspace(9));
    const result = await commandRelationshipObjective(operator, 'maya', command);
    expect(result.receipt.version).toBe(2); expect(result.workspace.objective?.version).toBe(9);
    expect(mocks.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_relationship_command', 'ambassadors_relationship_workspace']);
    expect(mocks.rpc.mock.calls[0][1]).toEqual({ p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya', p_action: 'check', p_objective: objectiveId, p_expected_version: 1, p_proposal: null, p_key: receipt.idempotencyKey });
  });
  it.each([{ customerId: 'jordan' }, { actorId: 'manager_demo' }, { action: 'stop' }, { idempotencyKey: 'another-command-key' }, { objectiveId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }, { version: 1 }])('does not acknowledge a mismatched receipt %#', async patch => {
    mocks.rpc.mockResolvedValue({ ...receipt, ...patch });
    await expect(commandRelationshipObjective(operator, 'maya', command)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('does not fabricate a workspace if the post-command refresh fails', async () => {
    mocks.rpc.mockImplementation(async (name: string) => { if (name === 'ambassadors_relationship_command') return receipt; throw new Error('response lost'); });
    await expect(commandRelationshipObjective(operator, 'maya', command)).rejects.toThrow('response lost');
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
  it('never represents the background worker as enabled from a database value alone', async () => {
    mocks.rpc.mockResolvedValue({ ...workspace(), runtime: { enabled: true, lastWorkerCheckAt: receipt.createdAt } });
    expect((await getRelationshipObjective(operator, 'maya')).runtime).toEqual({ enabled: false, lastWorkerCheckAt: receipt.createdAt });
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'true');
    expect((await getRelationshipObjective(operator, 'maya')).runtime.enabled).toBe(true);
  });
  it('rejects a workspace for a different customer', async () => {
    mocks.rpc.mockResolvedValue({ ...workspace(), customerId: 'jordan' });
    await expect(getRelationshipObjective(operator, 'maya')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
describe('relationship objective input contracts', () => {
  it('accepts only bounded staff setup and server-defined budgets', () => {
    const input = { expectedActorId: 'operator_demo', idempotencyKey: 'start-customer-agent' };
    expect(relationshipStartInput.safeParse(input).success).toBe(true);
    for (const patch of [{ maxEvaluations: 9000 }, { externalActions: 1 }, { expectedActorId: 'maya' }, { modelCalls: 1 }, { deadlineAt: receipt.createdAt }]) {
      expect(relationshipStartInput.safeParse({ ...input, ...patch }).success).toBe(false);
    }
  });
  it('requires objective identity and optimistic version for checks and dispositions', () => {
    const { action: _action, ...input } = command;
    expect(relationshipCheckInput.safeParse(input).success).toBe(true);
    expect(relationshipCheckInput.safeParse({ ...input, expectedVersion: 0 }).success).toBe(false);
    expect(relationshipControlInput.safeParse({ ...input, action: 'resume' }).success).toBe(true);
    expect(relationshipControlInput.safeParse({ ...input, action: 'send' }).success).toBe(false);
    expect(relationshipDecisionInput.safeParse({ ...input, decision: 'reviewed' }).success).toBe(true);
    expect(relationshipDecisionInput.safeParse({ ...input, decision: 'approve_offer' }).success).toBe(false);
  });
});
