import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ customer: vi.fn(), rpc: vi.fn(), bootstrap: vi.fn(), create: vi.fn(), advance: vi.fn(), brain: vi.fn(), telegram: vi.fn() }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true, ORG_ID: 'northline', rpc: mocks.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.customer }));
vi.mock('../../src/server/agents/customer-agent', () => ({ bootstrap: mocks.bootstrap, createTask: mocks.create, advanceTask: mocks.advance, getBrain: mocks.brain }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ generateTaskReasoning: vi.fn(), getTaskReasoning: vi.fn() }));
vi.mock('../../src/server/agents/customer-outreach', () => ({ getCustomerOutreach: vi.fn() }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: mocks.telegram }));
import { staffAgentRequest, staffCustomerPrincipal } from '../../src/server/agents/staff-agent';
const staff = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const taskId = 'decefd59-cc45-4e27-9175-d0f43339b9f3';
const baseTask = { id: taskId, agentId: 'agent-id', customerId: 'maya', kind: 'prepare_recommendations', version: 0, state: 'queued',
  checkpoint: { step: 'queued', brainRevision: 0 }, createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.customer.mockResolvedValue({ id: 'maya', consented: true });
  mocks.rpc.mockResolvedValue({ eventId: 'audit-event' });
  mocks.bootstrap.mockResolvedValue({ id: 'agent-id', customerId: 'maya', status: 'active', createdAt: '2026-10-28T00:00:00Z' });
  mocks.create.mockResolvedValue(baseTask);
  mocks.advance.mockImplementation(async (_p, _id, input) => ({ ...baseTask, version: input.expectedVersion + 1,
    state: input.expectedVersion === 0 ? 'running' : 'input_required', checkpoint: { step: input.expectedVersion === 0 ? 'profile_loaded' : 'proposals_ready', brainRevision: 0 } }));
});
describe('trusted staff customer-agent adapter', () => {
  it('derives the customer scope only after a consented tenant profile lookup', async () => {
    expect(await staffCustomerPrincipal(staff, 'maya')).toEqual({ actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: staff.expiresAt });
    expect(staff.role).toBe('operator');
    await expect(staffCustomerPrincipal({ ...staff, role: 'customer' }, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    mocks.customer.mockResolvedValue({ id: 'maya', consented: false });
    await expect(staffCustomerPrincipal(staff, 'maya')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('runs a selected customer task and persists the initiating staff without switching session', async () => {
    const request = new Request('http://127.0.0.1:3000/api/v1/customers/maya/agent/run', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: 'staff-demo-run-001' }) });
    const result = await staffAgentRequest(request, staff, 'maya', ['run']);
    expect(result).toMatchObject({ id: taskId, version: 2, state: 'input_required' });
    expect(mocks.bootstrap).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'maya', role: 'customer' }), expect.any(String));
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_staff_agent_audit', expect.objectContaining({ p_staff: 'operator_demo', p_customer: 'maya' }));
    expect(staff).not.toHaveProperty('customerId');
  });
  it('rejects caller-controlled role and financial authority fields', async () => {
    const request = new Request('http://127.0.0.1:3000/api/v1/customers/maya/agent/run', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: 'staff-demo-run-001', role: 'manager', allowPurchases: true }) });
    await expect(staffAgentRequest(request, staff, 'maya', ['run'])).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
