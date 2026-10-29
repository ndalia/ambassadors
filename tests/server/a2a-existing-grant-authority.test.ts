import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role, TaskState, type SendMessageRequest, type Task } from '@a2a-js/sdk';
import { ServerCallContext, type DefaultRequestHandler, type ExecutionEventBus, type RequestContext } from '@a2a-js/sdk/server';
import { A2AError, TaskNotCancelableError } from '@a2a-js/sdk/errors';
import { AppError } from '../../src/server/errors';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getCustomer: vi.fn(), getCatalogWithStock: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.getCustomer, getCatalogWithStock: mocks.getCatalogWithStock }));

import { getA2ADelegationId, type ExternalAgentPrincipal } from '../../src/server/policies/external-agent';
import { advanceA2ACheckpoint, assertA2ACheckpointAuthority, cancelA2ACheckpoint, claimA2ACheckpoint, renewA2ACheckpoint } from '../../src/server/protocols/a2a/checkpoint-service';
import { A2A_CHECKPOINT_CONTEXT_KEY, type A2ACheckpointClaim } from '../../src/server/protocols/a2a/checkpoint-context';
import { EXTERNAL_AGENT_CONTEXT_KEY, RecommendationExecutor } from '../../src/server/protocols/a2a/recommendation-executor';
import { DurableA2ATaskStore } from '../../src/server/protocols/a2a/task-store';
import { CheckpointAwareRequestHandler } from '../../src/server/protocols/a2a/checkpoint-request-handler';

const grantId = '00000000-0000-4000-8000-000000000001';
const principal: ExternalAgentPrincipal = { actorId: 'personal_agent_demo', orgId: 'northline', customerId: 'maya', allowPurchases: false, delegationId: grantId };
const task: Task = { id: 'task-1', contextId: 'context-1', status: { state: TaskState.TASK_STATE_WORKING, timestamp: '2026-10-26T12:00:00.000Z', message: undefined }, artifacts: [], history: [], metadata: { simulated: true, transportTaskDurability: 'durable_task_snapshot' } };
const claim: A2ACheckpointClaim = { task, version: 0, checkpointStep: 'queued', mode: 'sync', claimState: 'claimed', messageComplete: false, leaseToken: '00000000-0000-4000-8000-000000000002', leaseFence: 1, leaseExpiresAt: '2026-10-26T12:00:30.000Z', messageIdHash: 'a'.repeat(64) };
const safeInput = { intent: 'recommend_and_prepare_cart' as const, budgetCents: 10000, preferredStyles: ['wide-leg'] };
const requestInput = { ...safeInput, customerId: 'maya', customerApprovalRequired: true };
const customer = { id: 'maya', name: 'Maya', segment: 'loyal', preferredStyles: ['wide-leg'], preferredColors: ['navy'], size: 'M', budgetCents: 15000, consented: true };
const denied = () => new AppError('UNAUTHORIZED', 'A valid customer delegation is required.');
const claimInput = () => ({ principal, messageIdHash: claim.messageIdHash, mode: claim.mode, input: safeInput, requestTaskId: null, requestContextId: null, expectedVersion: null });
function context(owner = principal) {
  return new ServerCallContext({ tenant: owner.orgId, user: { isAuthenticated: true, userName: `${owner.actorId}:${owner.customerId}` }, state: new Map<string, unknown>([[EXTERNAL_AGENT_CONTEXT_KEY, owner], [A2A_CHECKPOINT_CONTEXT_KEY, claim]]) });
}
function request(): SendMessageRequest {
  return { tenant: 'northline', message: { messageId: 'message-1', taskId: '', contextId: '', role: Role.ROLE_USER, parts: [{ content: { $case: 'data', value: requestInput }, mediaType: 'application/json', filename: '', metadata: undefined }], metadata: { delegationId: 'caller-forged-id' }, extensions: [], referenceTaskIds: [] }, configuration: undefined, metadata: undefined };
}
function handler() {
  const inner = { sendMessage: vi.fn().mockResolvedValue(task), sendMessageStream: vi.fn(), getTask: vi.fn().mockResolvedValue(task) };
  return { inner, decorated: new CheckpointAwareRequestHandler(inner as unknown as DefaultRequestHandler) };
}
beforeEach(() => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
  vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', 'true');
  mocks.rpc.mockReset().mockResolvedValue(claim);
  mocks.getCustomer.mockReset().mockResolvedValue(customer);
  mocks.getCatalogWithStock.mockReset().mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe('existing hosted grant context and RPC selection', () => {
  it('blocks direct checkpoint operations and executor output while the rollout is disabled', async () => {
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', undefined);
    for (const action of [() => claimA2ACheckpoint(claimInput()), () => advanceA2ACheckpoint(principal, claim, 'profile_loaded'),
      () => cancelA2ACheckpoint(principal, task.id), () => assertA2ACheckpointAuthority(principal, claim),
      () => new DurableA2ATaskStore().load(task.id, context()), () => renewA2ACheckpoint(principal, claim, 120000, 30)]) {
      await expect(action()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    }
    const publish = vi.fn();
    await expect(new RecommendationExecutor().execute({ context: context(), userMessage: request().message } as RequestContext,
      { publish } as unknown as ExecutionEventBus)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(publish).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.getCatalogWithStock).not.toHaveBeenCalled();
  });
  it('fails closed for a missing or malformed hosted ID without calling any RPC', async () => {
    for (const delegationId of [undefined, '', 'not-a-uuid']) {
      const owner = { ...principal, delegationId };
      expect(() => getA2ADelegationId(owner)).toThrow(AppError);
      await expect(claimA2ACheckpoint({ ...claimInput(), principal: owner })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('propagates the server-resolved ID through claim, advance, cancel and pre-step checks', async () => {
    await claimA2ACheckpoint(claimInput());
    await advanceA2ACheckpoint(principal, claim, 'profile_loaded');
    mocks.rpc.mockResolvedValueOnce(task);
    await cancelA2ACheckpoint(principal, task.id);
    await assertA2ACheckpointAuthority(principal, claim);
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['ambassadors_a2a_claim_with_delegation', 'ambassadors_a2a_advance_with_delegation', 'ambassadors_a2a_cancel_with_delegation', 'ambassadors_a2a_check_with_delegation']);
    for (const [, args] of mocks.rpc.mock.calls) expect(args).toMatchObject({ p_org: 'northline', p_customer: 'maya', p_principal: 'personal_agent_demo', p_delegation_id: grantId });
    expect(mocks.rpc.mock.calls[0][1].p_input).toEqual(safeInput);
  });
  it('never enters the SDK or any telemetry/task writer when the bound claim RPC is missing', async () => {
    const { decorated, inner } = handler();
    mocks.rpc.mockRejectedValueOnce(new AppError('INTERNAL_ERROR', 'Missing function'));
    await expect(decorated.sendMessage(request(), context())).rejects.toBeInstanceOf(A2AError);
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['ambassadors_a2a_claim_with_delegation']);
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(inner.getTask).not.toHaveBeenCalled();
    expect(mocks.getCatalogWithStock).not.toHaveBeenCalled();
  });
  it('retains explicit local mode and never retries a denied hosted RPC through the legacy RPC', async () => {
    mocks.rpc.mockRejectedValueOnce(denied());
    await expect(claimA2ACheckpoint(claimInput())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
    await claimA2ACheckpoint({ ...claimInput(), principal: { ...principal, delegationId: undefined } });
    expect(mocks.rpc.mock.calls[1][0]).toBe('ambassadors_a2a_checkpoint_claim');
    expect(mocks.rpc.mock.calls[1][1]).not.toHaveProperty('p_delegation_id');
    await assertA2ACheckpointAuthority(principal, claim);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });
  it('uses only the proposed bound renewal RPC, with the original version/token/fence and deadline', async () => {
    await renewA2ACheckpoint(principal, claim, 120000, 30);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_a2a_renew_with_delegation', expect.objectContaining({
      p_delegation_id: grantId, p_message_id_hash: claim.messageIdHash, p_task_id: claim.task.id,
      p_expected_version: claim.version, p_lease_token: claim.leaseToken, p_lease_fence: claim.leaseFence,
      p_deadline_at: new Date(120000).toISOString(), p_lease_seconds: 30,
    }));
    await expect(renewA2ACheckpoint(principal,claim,Number.MAX_SAFE_INTEGER,30)).rejects.toMatchObject({ code:'INVALID_INPUT' });
    vi.stubEnv('AMBASSADORS_AUTH_MODE','local');
    await expect(renewA2ACheckpoint(principal,claim,120000,30)).rejects.toMatchObject({ code:'UNAUTHORIZED' });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it('guards owner reads and list without binding them to an originating message', async () => {
    const store = new DurableA2ATaskStore();
    mocks.rpc.mockResolvedValueOnce(task).mockResolvedValueOnce({ tasks: [task], totalSize: 1 });
    expect(await store.load(task.id, context())).toMatchObject({ id: task.id });
    await store.list({ tenant: 'northline', contextId: '', status: 0, pageSize: 50, pageToken: '', historyLength: 0, statusTimestampAfter: undefined, includeArtifacts: false }, context());
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['ambassadors_a2a_load_with_delegation', 'ambassadors_a2a_list_with_delegation']);
    for (const [, args] of mocks.rpc.mock.calls) {
      expect(args.p_delegation_id).toBe(grantId);
      expect(args).not.toHaveProperty('p_message_id_hash');
    }
  });
  it('does not allow the legacy snapshot save path in hosted mode', async () => {
    const ctx = context();
    ctx.state.delete(A2A_CHECKPOINT_CONTEXT_KEY);
    await expect(new DurableA2ATaskStore().save(task, ctx)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('hosted handler compatibility', () => {
  it('does not accept a caller metadata grant or invoke the SDK on missing authority', async () => {
    const { decorated, inner } = handler();
    await expect(decorated.sendMessage(request(), context({ ...principal, delegationId: undefined }))).rejects.toBeInstanceOf(A2AError);
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('does not use the synchronous fallback for a hosted profile denial', async () => {
    const { decorated, inner } = handler();
    mocks.getCustomer.mockResolvedValueOnce({ ...customer, consented: false });
    await expect(decorated.sendMessage(request(), context())).rejects.toBeInstanceOf(A2AError);
    const iterator = decorated.sendMessageStream(request(), context());
    mocks.getCustomer.mockResolvedValueOnce({ ...customer, consented: false });
    await expect(iterator.next()).rejects.toBeInstanceOf(A2AError);
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(inner.sendMessageStream).not.toHaveBeenCalled();
  });
  it('ignores caller grant metadata and refuses replay or a synthetic SDK failure after revocation', async () => {
    const { decorated, inner } = handler();
    mocks.rpc.mockImplementation(async (name) => { if (name === 'ambassadors_a2a_claim_with_delegation') return claim; throw denied(); });
    await expect(decorated.sendMessage(request(), context())).rejects.toBeInstanceOf(A2AError);
    expect(mocks.rpc.mock.calls[0][1].p_delegation_id).toBe(grantId);
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain('caller-forged-id');
    expect(inner.getTask).not.toHaveBeenCalled();
  });
  it.each(['replay', 'busy'] as const)('rechecks %s authority before returning either sync or SSE snapshots', async (claimState) => {
    const { decorated, inner } = handler();
    mocks.rpc.mockImplementation(async (name) => {
      if (name === 'ambassadors_a2a_claim_with_delegation') return { ...claim, claimState };
      throw denied();
    });
    await expect(decorated.sendMessage(request(), context())).rejects.toBeInstanceOf(A2AError);
    await expect(decorated.sendMessageStream(request(), context()).next()).rejects.toBeInstanceOf(A2AError);
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(inner.sendMessageStream).not.toHaveBeenCalled();
  });
  it('uses guarded owner cancellation without a profile-filtered read, including repeated cancel', async () => {
    const { decorated, inner } = handler();
    const canceled = { ...task, status: { ...task.status!, state: TaskState.TASK_STATE_CANCELED } };
    mocks.rpc.mockResolvedValue(canceled);
    for (let i = 0; i < 2; i++) expect((await decorated.cancelTask({ tenant: 'northline', id: task.id, metadata: undefined }, context())).status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(inner.getTask).not.toHaveBeenCalled();
    expect(mocks.getCustomer).not.toHaveBeenCalled();
  });
  it('preserves terminal cancellation refusal and opaque authority denial', async () => {
    const { decorated } = handler();
    mocks.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'terminal')).mockRejectedValueOnce(denied());
    await expect(decorated.cancelTask({ tenant: 'northline', id: task.id, metadata: undefined }, context())).rejects.toBeInstanceOf(TaskNotCancelableError);
    await expect(decorated.cancelTask({ tenant: 'northline', id: task.id, metadata: undefined }, context())).rejects.toBeInstanceOf(A2AError);
  });
});

describe('executor authority loss', () => {
  it.each([1, 2, 3])('denies at authority check %i without failed transition, proposals or success output', async (denyAt) => {
    let checks = 0;
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'ambassadors_a2a_check_with_delegation') { if (++checks === denyAt) throw denied(); return null; }
      if (name === 'ambassadors_a2a_advance_with_delegation') return { ...claim, checkpointStep: args.p_step, version: 1 };
      throw new Error('Unexpected RPC');
    });
    const publish = vi.fn();
    const ctx = { context: context(), userMessage: request().message } as RequestContext;
    await expect(new RecommendationExecutor().execute(ctx, { publish } as unknown as ExecutionEventBus)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const advances = mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_a2a_advance_with_delegation');
    expect(advances.every(([, args]) => args.p_step === 'profile_loaded')).toBe(true);
    expect(advances.some(([, args]) => args.p_step === 'failed' || args.p_step === 'proposals_ready')).toBe(false);
    if (denyAt === 1) expect(publish).not.toHaveBeenCalled();
    expect(mocks.getCatalogWithStock).toHaveBeenCalledTimes(denyAt === 3 ? 1 : 0);
  });
});

it('preserves hosted proposal generation without consulting the local feedback dependency', async () => {
  mocks.getCatalogWithStock.mockResolvedValue([{ product: { id: 'denim', name: 'Denim', category: 'denim', color: 'navy', tags: ['wide-leg'], priceCents: 5000, isSale: false }, onlineQty: 1, storeQty: 0 }]);
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_a2a_check_with_delegation') return null;
    if (name === 'ambassadors_a2a_advance_with_delegation') return { ...claim, checkpointStep: args.p_step, version: 1 };
    throw new Error('Unexpected RPC');
  });
  const publish = vi.fn();
  await new RecommendationExecutor().execute({ context: context(), userMessage: request().message } as RequestContext, { publish } as unknown as ExecutionEventBus);
  const completed = mocks.rpc.mock.calls.find(([name, args]) => name === 'ambassadors_a2a_advance_with_delegation' && args.p_step === 'proposals_ready');
  expect(completed?.[1].p_response).toMatchObject({ proposals: [{ productId: 'denim', priceCents: 5000, rationale: 'Recommended because it matches your wide-leg style, comes in a preferred navy color, fits your budget, is available online.' }] });
  expect(mocks.rpc.mock.calls.some(([name]) => name === 'ambassadors_local_a2a_feedback_get')).toBe(false);
});
