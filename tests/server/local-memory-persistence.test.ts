import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskState } from '@a2a-js/sdk';
import { customers } from '../../src/fixtures/demo-data';
import { AppError } from '../../src/server/errors';
import { createPersistedLocalMemoryQueueFlow, type LocalMemoryPersistenceAdapters } from '../../src/server/agents/local-memory-persistence';
import { localMemoryProjectionSchema } from '../../src/server/agents/local-memory-projection';

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ref = { principal: { actorId: 'personal_agent_demo' as const, orgId: 'northline' as const, customerId: 'maya',
  delegationId: uuid(2), allowPurchases: false }, taskId: 'existing-task', messageIdHash: 'a'.repeat(64) };

// Contract-test doubles capture calls only. They are not a database, session verifier, or persistence proof.
function mappings() {
  const request = new Request('http://127.0.0.1/internal', { headers: { cookie: 'opaque-session' } });
  const profile = structuredClone(customers.find(customer => customer.id === 'maya')!);
  const rows: Record<string, any> = {
    customer_agents: { id: uuid(1) },
    a2a_task_messages: { task_id: ref.taskId, message_id_hash: ref.messageIdHash, delegation_id: uuid(2), request_mode: 'sync' },
    a2a_task_snapshots: { job_mode: 'sync', version: 0, lease_fence: 1, checkpoint_step: 'queued',
      job_input: { budgetCents: 10_000, preferredStyles: ['minimal'] },
      snapshot: { id: ref.taskId, contextId: 'existing-context', status: { state: TaskState.TASK_STATE_WORKING,
        timestamp: new Date(1000).toISOString() }, history: [], artifacts: [], metadata: { simulated: true, transportTaskDurability: 'durable_task_snapshot' } } },
    agent_delegations: { id: uuid(2), org_id: 'northline', customer_id: 'maya', issuer_auth_user_id: uuid(9),
      allow_purchases: false, expires_at: new Date(100_000).toISOString(), revoked_at: null },
    auth_bindings: { enabled: true },
  };
  const queries: { table: string; select: string; filters: [string, unknown][] }[] = [];
  let queryError: unknown = null;
  const from = vi.fn((table: string) => {
    const call = { table, select: '', filters: [] as [string, unknown][] }; queries.push(call);
    const query = {
      select(columns: string) { call.select = columns; return query; },
      eq(column: string, value: unknown) { call.filters.push([column, value]); return query; },
      async maybeSingle() { return { data: structuredClone(rows[table] ?? null), error: queryError }; },
    };
    return query;
  });
  const owner = { actorId: 'maya', role: 'customer' as const, customerId: 'maya', orgId: 'northline' as const, expiresAt: 100_000 };
  const brain = { agent: { id: uuid(1), customerId: 'maya', status: 'active' as const, createdAt: new Date(1000).toISOString(), brainRevision: 0 },
    memoryConsentId: uuid(3) as string | null, memoryConsentExpiresAt: new Date(90_000).toISOString() as string | null, memories: [] };
  const rpc = vi.fn(async (name: string, _args: Record<string, unknown>): Promise<unknown> => {
    if (name === 'ambassadors_worker_enroll') return { jobId: uuid(6), state: 'ready', revision: 1 };
    if (name === 'ambassadors_worker_take_due') return [];
    return null;
  });
  const ports: LocalMemoryPersistenceAdapters = {
    db: { from } as unknown as LocalMemoryPersistenceAdapters['db'], rpc,
    isDbConfigured: vi.fn(() => true), resolvePrincipal: vi.fn(async () => ({ ...owner })),
    getCustomer: vi.fn(async () => structuredClone(profile)), getCatalogWithStock: vi.fn(async () => []),
    getBrain: vi.fn(async () => structuredClone(brain)),
  };
  return { rows, queries, ports, owner, brain, profile, request, rpc,
    setError(error: unknown) { queryError = error; },
    flow: () => createPersistedLocalMemoryQueueFlow({ enabled: true, now: () => 1000, request, adapters: ports })!,
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('real persistence adapter call contracts (no DB execution)', () => {
  it('is inert by default and in production without resolving sessions or selecting a provider', () => {
    const m = mappings();
    expect(createPersistedLocalMemoryQueueFlow({ now: () => 1000, request: m.request, adapters: m.ports })).toBeNull();
    vi.stubEnv('NODE_ENV', 'production'); expect(m.flow()).toBeNull();
    expect(m.ports.resolvePrincipal).not.toHaveBeenCalled(); expect(m.ports.db.from).not.toHaveBeenCalled(); expect(m.rpc).not.toHaveBeenCalled();
  });

  it('maps canonical agent/journal/task/grant/issuer reads with all owner and replay filters', async () => {
    const m = mappings();
    await expect(m.flow().project(ref)).resolves.toEqual({ taskId: ref.taskId, version: 0, status: 'working', actions: [], simulated: true });
    expect(m.queries.slice(0, 5)).toEqual([
      { table: 'customer_agents', select: 'id', filters: [['org_id', 'northline'], ['customer_id', 'maya'], ['status', 'active']] },
      { table: 'a2a_task_messages', select: 'task_id,message_id_hash,delegation_id,request_mode', filters: [['org_id', 'northline'], ['customer_agent_id', uuid(1)], ['task_id', ref.taskId], ['message_id_hash', ref.messageIdHash], ['delegation_id', uuid(2)]] },
      { table: 'a2a_task_snapshots', select: 'job_mode,version,lease_fence,checkpoint_step,job_input,snapshot', filters: [['org_id', 'northline'], ['customer_agent_id', uuid(1)], ['customer_id', 'maya'], ['task_id', ref.taskId]] },
      { table: 'agent_delegations', select: 'id,org_id,customer_id,issuer_auth_user_id,allow_purchases,expires_at,revoked_at', filters: [['org_id', 'northline'], ['customer_id', 'maya'], ['id', uuid(2)]] },
      { table: 'auth_bindings', select: 'enabled', filters: [['auth_user_id', uuid(9)], ['org_id', 'northline'], ['customer_id', 'maya'], ['actor_id', 'maya'], ['role', 'customer'], ['enabled', true]] },
    ]);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_a2a_check_with_delegation', { p_org: 'northline', p_customer: 'maya',
      p_principal: 'personal_agent_demo', p_delegation_id: uuid(2), p_message_id_hash: ref.messageIdHash, p_task_id: ref.taskId });
    expect(m.ports.resolvePrincipal).toHaveBeenCalledWith(m.request);
    expect(m.ports.getCustomer).toHaveBeenCalledWith('maya');
    expect(m.ports.getBrain).toHaveBeenCalledWith(m.owner);
    expect(m.rpc.mock.calls.some(([name]) => name === 'ambassadors_get_customer_agent_brain')).toBe(false);
    expect(JSON.stringify(m.queries)).not.toMatch(/token_hash|lease_token|request_fingerprint|\*/);
  });

  it('forwards enrollment replay and queue scope to existing RPCs unchanged', async () => {
    const m = mappings(); const flow = m.flow(); const limits = { dueAtMs: 1000, deadlineAtMs: 60_000 };
    const first = await flow.enroll(ref, limits); await expect(flow.enroll(ref, limits)).resolves.toEqual(first);
    expect(m.rpc.mock.calls.filter(([name]) => name === 'ambassadors_worker_enroll')).toEqual(Array(2).fill([
      'ambassadors_worker_enroll', { p_customer_agent_id: uuid(1), p_message_id_hash: ref.messageIdHash,
        p_due_at: new Date(1000).toISOString(), p_deadline_at: new Date(60_000).toISOString() },
    ]));
    await flow.tick(); expect(m.rpc).toHaveBeenCalledWith('ambassadors_worker_take_due', { p_customer: 'maya', p_limit: 1 });
    m.rpc.mockImplementation(async name => { if (name === 'ambassadors_worker_enroll') throw new AppError('CONFLICT', 'Changed replay.'); return null; });
    await expect(flow.enroll(ref, { ...limits, deadlineAtMs: 61_000 })).rejects.toThrow();
  });

  it.each(['customer_agents', 'a2a_task_messages', 'a2a_task_snapshots', 'agent_delegations', 'auth_bindings'])('fails closed when %s is absent', async table => {
    const m = mappings(); delete m.rows[table]; await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.ports.getBrain).not.toHaveBeenCalled();
  });

  it.each(['task_id', 'message_id_hash', 'delegation_id', 'request_mode'])('rejects changed canonical message %s instead of rebinding', async key => {
    const m = mappings(); m.rows.a2a_task_messages[key] = 'foreign';
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.ports.getBrain).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'expired', 'wrong tenant', 'wrong customer', 'purchase scope', 'issuer disabled'])('rejects %s metadata', async reason => {
    const m = mappings(); const g = m.rows.agent_delegations;
    if (reason === 'revoked') g.revoked_at = new Date(999).toISOString();
    if (reason === 'expired') g.expires_at = new Date(1000).toISOString();
    if (reason === 'wrong tenant') g.org_id = 'foreign';
    if (reason === 'wrong customer') g.customer_id = 'jordan';
    if (reason === 'purchase scope') g.allow_purchases = true;
    if (reason === 'issuer disabled') m.rows.auth_bindings.enabled = false;
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.ports.getBrain).not.toHaveBeenCalled();
  });

  it('propagates real RPC authority denial before selecting or reading memory', async () => {
    const m = mappings(); m.rpc.mockRejectedValue(new AppError('UNAUTHORIZED', 'Live grant ended.'));
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.ports.db.from).not.toHaveBeenCalled(); expect(m.ports.getBrain).not.toHaveBeenCalled();
  });

  it('checks authority again after canonical reads and rejects revocation before memory', async () => {
    const m = mappings(); let checks = 0;
    m.rpc.mockImplementation(async () => { if (++checks === 3) throw new AppError('UNAUTHORIZED', 'Grant revoked.'); return null; });
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.ports.getBrain).not.toHaveBeenCalled();
  });

  it.each(['missing', 'expired', 'base withdrawn'])('withholds projection when consent is %s', async reason => {
    const m = mappings();
    if (reason === 'missing') { m.brain.memoryConsentId = null; m.brain.memoryConsentExpiresAt = null; }
    if (reason === 'expired') m.brain.memoryConsentExpiresAt = new Date(1000).toISOString();
    if (reason === 'base withdrawn') m.profile.consented = false;
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: reason === 'base withdrawn' ? 'UNAUTHORIZED' : 'CONSENT_REQUIRED' });
    expect(m.rpc.mock.calls.some(([name]) => name === 'ambassadors_worker_enroll')).toBe(false);
  });

  it('projects canonical cancellation without memory or an action and refuses enrollment', async () => {
    const m = mappings(); Object.assign(m.rows.a2a_task_snapshots, { checkpoint_step: 'canceled' });
    m.rows.a2a_task_snapshots.snapshot.status.state = TaskState.TASK_STATE_CANCELED;
    await expect(m.flow().project(ref)).resolves.toMatchObject({ status: 'canceled', actions: [] });
    await expect(m.flow().enroll(ref, { dueAtMs: 1000, deadlineAtMs: 60_000 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(m.ports.getBrain).not.toHaveBeenCalled();
  });

  it.each(['expired', 'foreign', 'staff', 'session changed'])('rejects %s customer session', async reason => {
    const m = mappings();
    if (reason === 'expired') m.owner.expiresAt = 1000;
    if (reason === 'foreign') (m.owner as any).orgId = 'foreign';
    if (reason === 'staff') (m.owner as any).role = 'manager';
    if (reason === 'session changed') m.ports.resolvePrincipal = vi.fn(async () => ({ ...m.owner, customerId: 'jordan', actorId: 'jordan' }));
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.ports.db.from).not.toHaveBeenCalled();
  });

  it('requires configuration and sanitizes database errors without fixture fallback', async () => {
    const m = mappings(); m.ports.isDbConfigured = () => false;
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' }); expect(m.ports.getCustomer).not.toHaveBeenCalled();
    m.ports.isDbConfigured = () => true; m.setError({ message: 'private service credential' });
    await expect(m.flow().project(ref)).rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'Could not load the persisted customer operation.' });
  });
});

describe('bounded server-only projection contract', () => {
  const valid = () => ({ taskId: ref.taskId, version: 2, status: 'review_required', result: {
    proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Current option.' }], requiresCustomerApproval: true, simulated: true },
    actions: [{ name: 'review_recommendations', taskId: ref.taskId }], simulated: true });
  it('accepts a bounded review and empty current offers without actions', () => {
    expect(localMemoryProjectionSchema.safeParse(valid()).success).toBe(true);
    const empty = valid(); empty.result.proposals = []; empty.actions = [];
    expect(localMemoryProjectionSchema.safeParse(empty).success).toBe(true);
  });
  it.each(['oversized', 'duplicate', 'foreign action', 'extra private data', 'missing approval', 'terminal result', 'rationale bound'])('rejects %s', reason => {
    const value = valid();
    if (reason === 'oversized') value.result.proposals = Array(4).fill(value.result.proposals[0]);
    if (reason === 'duplicate') value.result.proposals.push(value.result.proposals[0]);
    if (reason === 'foreign action') value.actions[0].taskId = 'foreign';
    if (reason === 'extra private data') (value as any).memory = ['private'];
    if (reason === 'missing approval') value.result.requiresCustomerApproval = false;
    if (reason === 'terminal result') value.status = 'canceled';
    if (reason === 'rationale bound') value.result.proposals[0].rationale = 'x'.repeat(513);
    expect(localMemoryProjectionSchema.safeParse(value).success).toBe(false);
  });
});
