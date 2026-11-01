import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelationshipObjectiveWorkspace } from '../../src/contracts';
const m = vi.hoisted(() => ({ rpc: vi.fn(), recovery: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: m.rpc, isDbConfigured: () => true, ORG_ID: 'northline' }));
vi.mock('../../src/server/agents/recovery-offers', () => ({ getRecoveryCase: m.recovery }));
import { getRelationshipExecution, processNextRelationshipExecution, relationshipExecutionEnabled } from '../../src/server/agents/relationship-execution';
import { commandRelationshipObjective, relationshipExecutionInput, relationshipExecutionRevokeInput, runRelationshipObjectiveTick } from '../../src/server/agents/relationship-objective';
import { POST as authorize } from '../../src/app/api/v1/customers/[id]/relationship-objective/execution/route';
import { POST as revoke } from '../../src/app/api/v1/customers/[id]/relationship-objective/execution/revoke/route';
import { issueSession } from '../../src/server/auth';
const oid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const pid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const gid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const cid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const revision = 'a'.repeat(64);
const manager = { orgId: 'northline' as const, actorId: 'manager_demo', role: 'manager' as const, expiresAt: Date.now() + 60000 };
const base = { objectiveId: oid, expectedVersion: 2, expectedActorId: 'manager_demo' as const, idempotencyKey: 'authorize-recovery-once' };
const empty = { enabled: false, preview: null, unavailableReason: null, latest: null, history: [], historyLimit: 20 };
function workspace(): RelationshipObjectiveWorkspace {
  return { customerId: 'maya', brain: { customer: { profile: { id: 'maya' } }, fingerprint: 'brain' }, objective: { id: oid, customerId: 'maya', version: 2 },
    proposal: { id: pid, customerId: 'maya', objectiveId: oid, kind: 'delivery_recovery_review', state: 'pending', source: { id: cid } }, history: [], runtime: { enabled: false }, historyLimit: 20 } as unknown as RelationshipObjectiveWorkspace;
}
let result: Record<string, unknown>;
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://127.0.0.1:3017');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'execution-tests-private-session-secret-32-bytes');
  m.recovery.mockResolvedValue({ recoveryCase: { customerId: 'maya' }, matches: [{ product: { id: 'canonical-first' }, reason: 'Selected for your simple cleansing routine. Within your saved budget.' }, { product: { id: 'canonical-second' }, reason: 'A different canonical match.' }] });
  result = { ...empty, preview: { customerId: 'maya', objectiveId: oid, proposalId: pid, revision, product: { id: 'canonical-first' } } };
  m.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_relationship_workspace') return workspace();
    if (name === 'ambassadors_relationship_execution_get') return result;
    if (name === 'ambassadors_relationship_due_tick') return { processed: false };
    if (name === 'ambassadors_relationship_execution_tick') return { processed: true, objectiveId: oid, state: 'awaiting_manager' };
    return { id: cid, action: args.p_action, objectiveId: oid, customerId: 'maya', actorId: 'manager_demo', idempotencyKey: args.p_key,
      version: 3, createdAt: '2026-11-01T12:00:00Z', grantId: gid, grantVersion: args.p_action === 'authorize_execution' ? 1 : 2, previewRevision: revision };
  });
});
afterEach(() => vi.unstubAllEnvs());
describe('governed internal recovery execution', () => {
  it('selects only the first shared canonical match and exposes runtime independently of stored projection', async () => {
    const value = await getRelationshipExecution(manager, workspace());
    expect(value.enabled).toBe(true);
    expect(value.preview?.reason).toBe('Selected for your simple cleansing routine. Within your saved budget.');
    expect(value.preview?.revision).toBe(revision);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_relationship_execution_get', { p_org: 'northline', p_actor: 'manager_demo', p_customer: 'maya', p_product: 'canonical-first' });
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'false');
    expect((await getRelationshipExecution(manager, workspace())).enabled).toBe(false);
  });
  it('does not attach a rationale to a different returned product', async () => {
    result = { ...result, preview: { ...(result.preview as object), product: { id: 'canonical-second' }, reason: 'Saved SQL context.' } };
    expect((await getRelationshipExecution(manager, workspace())).preview?.reason).toBe('Saved SQL context.');
  });
  it.each([{ grant: { customerId: 'other', objectiveId: oid } }, { grant: { customerId: 'maya', objectiveId: pid } }])('rejects historical control rows for another scope %#', async foreign => {
    result = { ...empty, latest: foreign, history: [foreign] };
    await expect(getRelationshipExecution(manager, workspace())).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('does not poll the execution RPC unless both execution and recovery are enabled', async () => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'false');
    expect(await processNextRelationshipExecution()).toEqual({ processed: false }); expect(m.rpc).not.toHaveBeenCalled();
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'false');
    expect(relationshipExecutionEnabled()).toBe(false); expect(await processNextRelationshipExecution()).toEqual({ processed: false });
    vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true');
    expect(await processNextRelationshipExecution()).toEqual({ processed: true, objectiveId: oid, state: 'awaiting_manager' });
  });
  it('sends server-selected terms to the sibling RPC and verifies its bound receipt', async () => {
    const value = await commandRelationshipObjective(manager, 'maya', { ...base, action: 'authorize_execution', expectedPreviewRevision: revision });
    expect(value.receipt.grantId).toBe(gid);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_relationship_execution_command', expect.objectContaining({ p_action: 'authorize_execution', p_product: 'canonical-first', p_preview_revision: revision, p_runtime_enabled: true }));
  });
  it('replays an authorization and permits cancellation when runtime is disabled, without a pre-read', async () => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'false');
    await commandRelationshipObjective(manager, 'maya', { ...base, action: 'authorize_execution', expectedPreviewRevision: revision });
    expect(m.rpc.mock.calls[0]).toEqual(['ambassadors_relationship_execution_command', expect.objectContaining({ p_runtime_enabled: false, p_product: null })]);
    await commandRelationshipObjective(manager, 'maya', { ...base, action: 'revoke_execution', grantId: gid, expectedGrantVersion: 1 });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_relationship_execution_command', expect.objectContaining({ p_action: 'revoke_execution', p_grant: gid, p_expected_grant_version: 1, p_runtime_enabled: false }));
  });
  it('recovers the receipt even when the fresh preview read fails before replay', async () => {
    const implementation = m.rpc.getMockImplementation()!;
    let failPreview = true;
    m.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'ambassadors_relationship_workspace' && failPreview) { failPreview = false; throw new Error('source unavailable'); }
      return implementation(name, args);
    });
    expect((await commandRelationshipObjective(manager, 'maya', { ...base, action: 'authorize_execution', expectedPreviewRevision: revision })).receipt.grantId).toBe(gid);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_relationship_execution_command', expect.objectContaining({ p_product: null }));
  });
  it.each([{ grantId: undefined }, { grantVersion: 2 }, { previewRevision: 'b'.repeat(64) }, { customerId: 'other' }])('never clears a command with a mismatched receipt %#', async patch => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED', 'false');
    const implementation = m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      const value = await implementation(name, args);
      return name === 'ambassadors_relationship_execution_command' ? { ...value, ...patch } : value;
    });
    await expect(commandRelationshipObjective(manager, 'maya', { ...base, action: 'authorize_execution', expectedPreviewRevision: revision })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('gives observer work a bounded slot after a completed internal execution', async () => {
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'true');
    const token = 'execution-worker-local-secret-at-least-32-characters';
    vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN', token);
    const value = await runRelationshipObjectiveTick(new Request('http://127.0.0.1:3017/api/internal/relationship-agent/run', { method: 'POST', headers: { authorization: `Bearer ${token}` } }));
    expect(value).toEqual({ processed: true, objectiveId: oid, state: 'awaiting_manager' });
    expect(m.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_relationship_execution_tick', 'ambassadors_relationship_due_tick']);
  });
  it('fences Operator and stale-session actions before writes', async () => {
    await expect(commandRelationshipObjective({ ...manager, role: 'operator', actorId: 'operator_demo' }, 'maya', { ...base, action: 'authorize_execution', expectedPreviewRevision: revision })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects caller-controlled scope, price, duration, actor and discount fields', () => {
    const input = { ...base, expectedPreviewRevision: revision };
    expect(relationshipExecutionInput.safeParse(input).success).toBe(true);
    for (const patch of [{ maxEffects: 2 }, { priceCents: 1 }, { productId: 'other' }, { discountPercent: 100 }, { expiresAt: '2099-01-01' }, { expectedActorId: 'operator_demo' }]) expect(relationshipExecutionInput.safeParse({ ...input, ...patch }).success).toBe(false);
    expect(relationshipExecutionRevokeInput.safeParse({ ...base, grantId: gid, expectedGrantVersion: 1 }).success).toBe(true);
  });
});
function request(input: unknown, persona = 'manager_demo') {
  return new Request('http://127.0.0.1:3017/api/v1/customers/maya/relationship-objective/execution', { method: 'POST', headers: { origin: 'http://127.0.0.1:3017', cookie: issueSession(persona).cookie, 'content-type': 'application/json' }, body: JSON.stringify(input) });
}
describe('Manager execution routes', () => {
  it('requires Manager and strict JSON before any persistence', async () => {
    const input = { ...base, expectedPreviewRevision: revision };
    expect((await authorize(request(input, 'operator_demo'), { params: Promise.resolve({ id: 'maya' }) })).status).toBe(403);
    expect((await authorize(request({ ...input, discountPercent: 50 }), { params: Promise.resolve({ id: 'maya' }) })).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('returns a saved authorization receipt and independently refreshed workspace', async () => {
    const response = await authorize(request({ ...base, expectedPreviewRevision: revision }), { params: Promise.resolve({ id: 'maya' }) });
    expect(response.status).toBe(200); expect((await response.json()).data.receipt).toMatchObject({ action: 'authorize_execution', grantId: gid, grantVersion: 1 });
    const cancelled = await revoke(request({ ...base, grantId: gid, expectedGrantVersion: 1 }), { params: Promise.resolve({ id: 'maya' }) });
    expect(cancelled.status).toBe(200); expect((await cancelled.json()).data.receipt).toMatchObject({ action: 'revoke_execution', grantId: gid, grantVersion: 2 });
  });
});
