import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskState, type Task } from '@a2a-js/sdk';
import { customers, products } from '../../src/fixtures/demo-data';
import { AppError } from '../../src/server/errors';
import type { Principal } from '../../src/server/auth';
import { createLocalMemoryQueueFlow, type LocalMemoryQueueBackend } from '../../src/server/agents/local-memory-queue';

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const iso = (n: number) => new Date(n).toISOString();
const copy = <T>(value: T): T => structuredClone(value);
const request = () => new Request('http://127.0.0.1/local-test', { headers: { cookie: 'existing-fixture-session' } });

function fixture() {
  const state = {
    now: 1000, authenticated: true,
    owner: { actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: 100_000 } as Principal,
    profile: copy(customers.find(c => c.id === 'maya')!),
    catalog: ['tee-black-01', 'cardigan-cream-01', 'shirt-navy-01'].map(id => ({ product: copy(products.find(p => p.id === id)!), onlineQty: 3, storeQty: 3 })),
    brain: {
      agent: { id: uuid(1), customerId: 'maya', status: 'active', createdAt: iso(1000), brainRevision: 2 },
      memoryConsentId: uuid(3), memoryConsentExpiresAt: iso(90_000),
      memories: [{ id: uuid(4), agentId: uuid(1), key: 'preferred_colors', value: ['black'], revision: 1, consentId: uuid(3),
        provenance: { kind: 'customer_confirmation', actorId: 'maya', receiptId: uuid(5) }, supersedesId: null, createdAt: iso(1000) }],
    } as any,
    operation: {
      customerAgentId: uuid(1), orgId: 'northline', customerId: 'maya', taskId: 'existing-task', messageIdHash: 'a'.repeat(64),
      delegationId: uuid(2), mode: 'sync', version: 0, leaseFence: 1, checkpointStep: 'queued',
      input: { budgetCents: 10_000, preferredStyles: ['minimal'] },
      snapshot: { id: 'existing-task', contextId: 'existing-context', status: { state: TaskState.TASK_STATE_WORKING, timestamp: iso(1000), message: undefined }, history: [], artifacts: [], metadata: { simulated: true, transportTaskDurability: 'durable_task_snapshot' } } as Task,
      grant: { id: uuid(2), orgId: 'northline', customerId: 'maya', allowPurchases: false, issuerEnabled: true, expiresAt: iso(100_000), revokedAt: null } as any,
    },
    queue: 'absent', revision: 0, attempt: 0, events: [] as string[], persistedResponses: [] as any[], limits: undefined as any,
    onCatalog: undefined as (() => void) | undefined,
    afterEnroll: undefined as (() => void) | undefined,
    beforeBrainReturn: undefined as (() => void) | undefined,
  };
  const reference = { principal: { actorId: 'personal_agent_demo' as const, orgId: 'northline' as const, customerId: 'maya', allowPurchases: false, delegationId: uuid(2) }, taskId: 'existing-task', messageIdHash: 'a'.repeat(64) };
  const limits = { dueAtMs: 1000, deadlineAtMs: 60_000 };
  const bound = () => {
    if (state.operation.grant.revokedAt || !state.operation.grant.issuerEnabled || Date.parse(state.operation.grant.expiresAt) <= state.now || !state.profile.consented) throw new AppError('UNAUTHORIZED', 'Current bound authority ended.');
  };
  const work = () => ({ jobId: uuid(6), revision: state.revision, attempt: state.attempt,
    principal: copy(reference.principal), dueAtMs: limits.dueAtMs, deadlineAtMs: limits.deadlineAtMs, leaseSeconds: 30,
    claim: { task: copy(state.operation.snapshot), version: state.operation.version, checkpointStep: state.operation.checkpointStep,
      mode: 'sync', claimState: state.queue === 'completed' ? 'terminal' : 'claimed', messageComplete: state.queue === 'completed',
      leaseToken: state.queue === 'completed' ? null : 'transient-fixture-lease', leaseFence: state.operation.leaseFence,
      leaseExpiresAt: state.queue === 'completed' ? null : iso(31_000), messageIdHash: reference.messageIdHash } });
  const backend: LocalMemoryQueueBackend = {
    resolveOwner: vi.fn(async () => { if (!state.authenticated) throw new AppError('UNAUTHORIZED', 'No verified session.'); return copy(state.owner); }),
    loadOperation: vi.fn(async () => copy(state.operation)),
    loadCustomer: vi.fn(async () => copy(state.profile)),
    loadCatalog: vi.fn(async () => { state.onCatalog?.(); return copy(state.catalog); }),
    rpc: vi.fn(async (name, args) => {
      if (name === 'ambassadors_a2a_check_with_delegation') {
        bound(); if (args.p_customer !== 'maya' || args.p_org !== 'northline' || args.p_principal !== 'personal_agent_demo' || args.p_delegation_id !== uuid(2) || args.p_message_id_hash !== reference.messageIdHash || args.p_task_id !== reference.taskId) throw new AppError('UNAUTHORIZED', 'Unbound operation.'); return null;
      }
      if (name === 'ambassadors_get_customer_agent_brain') { const result = copy(state.brain); state.beforeBrainReturn?.(); return result; }
      if (name === 'ambassadors_worker_enroll') {
        bound(); expect(args.p_customer_agent_id).toBe(uuid(1)); expect(args.p_message_id_hash).toBe(reference.messageIdHash);
        if (state.queue === 'absent') { state.queue = 'ready'; state.revision = 1; state.limits = copy(args); }
        else if (JSON.stringify(args) !== JSON.stringify(state.limits)) throw new AppError('CONFLICT', 'Limits changed.');
        state.afterEnroll?.(); return { jobId: uuid(6), revision: state.revision, state: state.queue };
      }
      if (name === 'ambassadors_worker_take_due') {
        expect(args).toEqual({ p_customer: 'maya', p_limit: 1 }); if (state.queue !== 'ready') return [];
        state.queue = 'leased'; state.revision++; state.attempt++; state.operation.leaseFence++; return [work()];
      }
      if (name === 'ambassadors_worker_inspect') { bound(); return state.operation.snapshot.status!.state === TaskState.TASK_STATE_CANCELED ? 'canceled' : 'ready'; }
      if (name === 'ambassadors_worker_reconcile') { bound(); return work(); }
      if (name === 'ambassadors_worker_advance') {
        bound(); if (state.operation.snapshot.status!.state !== TaskState.TASK_STATE_WORKING || args.p_version !== state.operation.version || args.p_fence !== state.operation.leaseFence || args.p_revision !== state.revision) throw new AppError('CONFLICT', 'Fenced advance.');
        expect(args.p_token).toBe('transient-fixture-lease'); state.operation.version++; state.operation.checkpointStep = String(args.p_step); state.revision++;
        if (args.p_step === 'proposals_ready') {
          state.persistedResponses.push(copy(args.p_response)); state.queue = 'completed'; state.operation.leaseFence++;
          state.operation.snapshot.status!.state = TaskState.TASK_STATE_COMPLETED;
          state.operation.snapshot.artifacts = [{ artifactId: 'recommendation-proposals', name: 'Personalized product proposals', description: 'Mock recommendation proposals.', metadata: { simulated: true, requiresCustomerApproval: true }, extensions: [], parts: [{ mediaType: 'application/json', filename: '', metadata: undefined, content: { $case: 'data', value: copy(args.p_response) } }] }];
          state.events.push('a2a_requested', 'a2a_completed');
        }
        return work();
      }
      if (name === 'ambassadors_worker_stop') { state.queue = 'stopped'; state.revision++; return { jobId: uuid(6), revision: state.revision, state: 'stopped' }; }
      throw new Error('Unexpected fixture RPC');
    }),
  };
  const flow = createLocalMemoryQueueFlow({ enabled: true, now: () => state.now, backend })!;
  const enroll = () => flow.enroll(request(), reference, limits);
  const complete = async () => { await enroll(); const result = await flow.tick(request()); expect(result).toMatchObject({ claimed: 1, advanced: 2 }); };
  const cancel = () => { state.operation.snapshot.status!.state = TaskState.TASK_STATE_CANCELED; state.operation.checkpointStep = 'canceled'; state.operation.leaseFence++; state.operation.snapshot.artifacts = []; };
  return { state, backend, flow, reference, limits, enroll, complete, cancel };
}

beforeEach(() => vi.stubEnv('NODE_ENV', 'test'));
afterEach(() => vi.unstubAllEnvs());

describe('local customer-owned memory + existing-grant queue composition; injected persistence only', () => {
  it('is default-off and production-disabled without any adapter I/O', () => {
    const f = fixture(); expect(createLocalMemoryQueueFlow({ now: () => 1000, backend: f.backend })).toBeNull();
    vi.stubEnv('NODE_ENV', 'production'); expect(createLocalMemoryQueueFlow({ enabled: true, now: () => 1000, backend: f.backend })).toBeNull();
    expect(f.backend.rpc).not.toHaveBeenCalled(); expect(f.backend.resolveOwner).not.toHaveBeenCalled();
  });
  it('runs memory read -> idempotent enrollment -> real adapter/worker -> bounded customer review', async () => {
    const f = fixture(); expect(await f.enroll()).toEqual(await f.enroll());
    expect(await f.flow.tick(request())).toMatchObject({ claimed: 1, advanced: 2, reconciled: 2, stopped: 0 });
    const view = await f.flow.project(request(), f.reference);
    expect(view.status).toBe('review_required'); expect(view.actions).toEqual([{ name: 'review_recommendations', taskId: 'existing-task' }]);
    expect(view.result).toMatchObject({ requiresCustomerApproval: true, simulated: true }); expect(view.result!.proposals).toHaveLength(3);
    expect(f.state.persistedResponses[0].proposals[0].productId).toBe('cardigan-cream-01'); expect(view.result!.proposals[0].productId).toBe('tee-black-01');
    expect(f.state.events).toEqual(['a2a_requested', 'a2a_completed']); expect((await f.flow.tick(request())).claimed).toBe(0);
    const json = JSON.stringify(view); for (const forbidden of ['transient-fixture-lease', uuid(2), uuid(3), uuid(4), 'memoryConsent', 'brainRevision', 'cookie', 'provenance']) expect(json).not.toContain(forbidden);
  });
  it.each(['missing', 'expired', 'revoked', 'disabled', 'purchase_scope', 'wrong_owner', 'wrong_tenant'] as const)('denies %s authority before reading memory or enrolling', async kind => {
    const f = fixture();
    if (kind === 'missing') f.state.authenticated = false;
    if (kind === 'expired') f.state.operation.grant.expiresAt = iso(999);
    if (kind === 'revoked') f.state.operation.grant.revokedAt = iso(999);
    if (kind === 'disabled') f.state.operation.grant.issuerEnabled = false;
    if (kind === 'purchase_scope') f.state.operation.grant.allowPurchases = true;
    if (kind === 'wrong_owner') f.state.owner = { ...f.state.owner, actorId: 'jordan', customerId: 'jordan' };
    if (kind === 'wrong_tenant') f.state.operation.orgId = 'other';
    await expect(f.enroll()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(vi.mocked(f.backend.rpc).mock.calls.some(([name]) => name === 'ambassadors_get_customer_agent_brain' || name === 'ambassadors_worker_enroll')).toBe(false);
  });
  it.each(['base_consent', 'expired_memory', 'missing_memory', 'foreign_memory', 'foreign_agent'] as const)('denies %s without queue writes', async kind => {
    const f = fixture(); if (kind === 'base_consent') f.state.profile.consented = false;
    if (kind === 'expired_memory') f.state.brain.memoryConsentExpiresAt = iso(999);
    if (kind === 'missing_memory') f.state.brain.memoryConsentId = null;
    if (kind === 'foreign_memory') f.state.brain.memories[0].consentId = uuid(99);
    if (kind === 'foreign_agent') f.state.brain.agent.id = uuid(99);
    await expect(f.enroll()).rejects.toBeInstanceOf(AppError); expect(f.state.queue).toBe('absent');
  });
  it('does not accept identity or prices from a body or override derived enrollment fields through limits', async () => {
    const f = fixture(); const forged = new Request('http://127.0.0.1/local-test', { method: 'POST', body: JSON.stringify({ role: 'customer', customerId: 'maya' }) });
    f.state.owner = { ...f.state.owner, actorId: 'jordan', customerId: 'jordan' };
    await expect(f.flow.enroll(forged, f.reference, f.limits)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    f.state.owner = { ...f.state.owner, actorId: 'maya', customerId: 'maya' };
    for (const extra of [{ customerAgentId: uuid(99) }, { messageIdHash: 'b'.repeat(64) }, { priceCents: 1 }]) await expect(f.flow.enroll(request(), f.reference, { ...f.limits, ...extra } as any)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.state.queue).toBe('absent');
  });
  it.each(['grant', 'grant_expiry', 'memory', 'memory_expiry', 'cancel'] as const)('rechecks %s after catalog computation before final commit', async kind => {
    const f = fixture(); await f.enroll(); f.state.onCatalog = () => {
      if (kind === 'grant') f.state.operation.grant.revokedAt = iso(1000);
      if (kind === 'grant_expiry') f.state.operation.grant.expiresAt = iso(f.state.now);
      if (kind === 'memory_expiry') f.state.brain.memoryConsentExpiresAt = iso(f.state.now);
      if (kind === 'memory') f.state.brain.memoryConsentId = null;
      if (kind === 'cancel') f.cancel();
    };
    const result = await f.flow.tick(request()); expect(result.advanced).toBe(1); expect(f.state.persistedResponses).toEqual([]); expect(f.state.events).toEqual([]);
    expect(f.state.operation.snapshot.status!.state).not.toBe(TaskState.TASK_STATE_COMPLETED);
  });
  it('does not turn a persisted enrollment ack into authority after memory revocation', async () => {
    const f = fixture(); f.state.afterEnroll = () => { f.state.brain.memoryConsentId = null; };
    await expect(f.enroll()).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' }); expect(f.state.queue).toBe('ready');
    expect((await f.flow.tick(request())).advanced).toBe(0); expect(f.state.events).toEqual([]);
  });
  it.each(['revision', 'consent', 'profile', 'cancel'] as const)('withholds projection after a concurrent %s change', async kind => {
    const f = fixture(); await f.complete(); f.state.onCatalog = () => {
      if (kind === 'revision') f.state.brain.agent.brainRevision++;
      if (kind === 'consent') f.state.brain.memoryConsentId = null;
      if (kind === 'profile') f.state.profile.preferredColors = ['navy'];
      if (kind === 'cancel') f.cancel();
    };
    await expect(f.flow.project(request(), f.reference)).rejects.toBeInstanceOf(AppError);
  });
  it('filters stale prices and absent stock rather than offering them or accepting client prices', async () => {
    const f = fixture(); await f.complete(); f.state.catalog[0].product.priceCents++; f.state.catalog[1].onlineQty = 0; f.state.catalog[1].storeQty = 0;
    const view = await f.flow.project(request(), f.reference); expect(view.result!.proposals.map(p => p.productId)).toEqual(['shirt-navy-01']);
    f.state.catalog[2].onlineQty = 0; f.state.catalog[2].storeQty = 0; const empty = await f.flow.project(request(), f.reference); expect(empty.result!.proposals).toEqual([]); expect(empty.actions).toEqual([]);
  });
  it('never persists private memory in worker inputs/artifacts or expands the original request scope', async () => {
    const f = fixture(); f.state.brain.memories[0].value = ['private-fixture-preference']; await f.complete(); const view = await f.flow.project(request(), f.reference);
    expect(JSON.stringify(f.state.operation)).not.toContain('private-fixture-preference'); expect(JSON.stringify(f.state.persistedResponses)).not.toContain('private-fixture-preference'); expect(JSON.stringify(view)).not.toContain('private-fixture-preference');
    expect(f.state.operation.input).toEqual({ budgetCents: 10_000, preferredStyles: ['minimal'] });
    expect(vi.mocked(f.backend.rpc).mock.calls.every(([,args]) => !JSON.stringify(args).includes('private-fixture-preference'))).toBe(true);
  });
  it('returns no memory, result or actions for a canceled operation and still checks current grant', async () => {
    const f = fixture(); f.cancel(); expect(await f.flow.project(request(), f.reference)).toEqual({ taskId: 'existing-task', version: 0, status: 'canceled', simulated: true, actions: [] });
    expect(vi.mocked(f.backend.rpc).mock.calls.some(([name]) => name === 'ambassadors_get_customer_agent_brain')).toBe(false);
    f.state.operation.grant.revokedAt = iso(1000); await expect(f.flow.project(request(), f.reference)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});


describe('operation/cancellation binding before private reads',()=>{
  it.each(['taskId','messageIdHash','delegationId'] as const)('rejects a foreign %s via the persisted grant binding before memory read',async field=>{
    const f=fixture();const reference=copy(f.reference);if(field==='taskId')reference.taskId='foreign-task';if(field==='messageIdHash')reference.messageIdHash='b'.repeat(64);if(field==='delegationId')reference.principal.delegationId=uuid(99);
    await expect(f.flow.enroll(request(),reference,f.limits)).rejects.toMatchObject({code:'UNAUTHORIZED'});expect(vi.mocked(f.backend.rpc).mock.calls.some(([name])=>name==='ambassadors_get_customer_agent_brain')).toBe(false);
  });
  it('does not read private memory or enroll an already canceled task',async()=>{
    const f=fixture();f.cancel();await expect(f.enroll()).rejects.toMatchObject({code:'CONFLICT'});expect(f.state.queue).toBe('absent');expect(vi.mocked(f.backend.rpc).mock.calls.some(([name])=>name==='ambassadors_get_customer_agent_brain')).toBe(false);
  });
});


describe('current session and bounded canonical output',()=>{
  it.each(['expired','nonfinite','staff'] as const)('denies %s customer-session authority before any RPC',async kind=>{
    const f=fixture();if(kind==='expired')f.state.owner.expiresAt=999;if(kind==='nonfinite')f.state.owner.expiresAt=Infinity;if(kind==='staff')f.state.owner.role='operator';
    await expect(f.enroll()).rejects.toMatchObject({code:'UNAUTHORIZED'});expect(f.backend.rpc).not.toHaveBeenCalled();
  });
  it('refuses a malformed persisted result with more than three proposals',async()=>{
    const f=fixture();await f.complete();const part=f.state.operation.snapshot.artifacts![0].parts[0];if(part.content?.$case!=='data')throw new Error('Fixture artifact missing');
    const response=part.content.value as any;response.proposals.push(copy(response.proposals[0]));await expect(f.flow.project(request(),f.reference)).rejects.toBeInstanceOf(AppError);
  });
});
