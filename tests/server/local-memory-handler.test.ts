import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalMemoryProjectionHandler } from '../../src/server/agents/local-memory-handler';
import type { LocalMemoryPersistenceAdapters } from '../../src/server/agents/local-memory-persistence';
import { AppError } from '../../src/server/errors';

const mocks = vi.hoisted(() => ({ create: vi.fn(), project: vi.fn() }));
vi.mock('../../src/server/agents/local-memory-persistence', () => ({ createPersistedLocalMemoryQueueFlow: mocks.create }));
const operation = { principal: { orgId: 'northline' as const, actorId: 'personal_agent_demo' as const, customerId: 'maya',
  allowPurchases: false, delegationId: '30000000-0000-4000-8000-000000000002' }, taskId: 'server-task', messageIdHash: 'a'.repeat(64) };
const request = new Request('http://127.0.0.1/internal');
function context() {
  mocks.create.mockReset(); mocks.project.mockReset();
  mocks.project.mockResolvedValue({ taskId: operation.taskId, version: 1, status: 'working', actions: [], simulated: true });
  mocks.create.mockReturnValue({ project: mocks.project });
  const principal = { role: 'customer', customerId: 'maya', actorId: 'maya', orgId: 'northline', expiresAt: 5000 };
  const resolvePrincipal = vi.fn(async () => principal);
  const adapters = { resolvePrincipal } as unknown as LocalMemoryPersistenceAdapters;
  const options = { enabled: true, now: () => 1000, adapters };
  return { principal, resolvePrincipal, options, read: () => createLocalMemoryProjectionHandler(options)! };
}
afterEach(() => vi.unstubAllEnvs());

describe('unregistered local backend projection handler', () => {
  it('does no work by default or in production', () => {
    const c = context(); expect(createLocalMemoryProjectionHandler({ ...c.options, enabled: false })).toBeNull();
    vi.stubEnv('NODE_ENV', 'production'); expect(c.read()).toBeNull();
    expect(c.resolvePrincipal).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('uses fresh server auth and forwards only the trusted operation to the persistence flow', async () => {
    const c = context(); expect(await c.read()(request, operation, { taskId: operation.taskId, expectedVersion: 1 })).toMatchObject({ status: 'working' });
    expect(c.resolvePrincipal).toHaveBeenCalledWith(request); expect(mocks.create).toHaveBeenCalledWith({ ...c.options, request });
    expect(mocks.project).toHaveBeenCalledExactlyOnceWith(operation);
  });
  it('propagates a current session denial without consulting persistence', async () => {
    const c = context(); c.resolvePrincipal.mockRejectedValue(new AppError('UNAUTHORIZED', 'Session unavailable.'));
    await expect(c.read()(request, operation, { taskId: operation.taskId, expectedVersion: 1 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it.each(['role', 'tenant', 'owner', 'actor', 'expired', 'nonfinite expiry'])('rejects a wrong %s session', async kind => {
    const c = context();
    if (kind === 'role') c.principal.role = 'manager';
    if (kind === 'tenant') c.principal.orgId = 'foreign';
    if (kind === 'owner') c.principal.customerId = c.principal.actorId = 'jordan';
    if (kind === 'actor') c.principal.actorId = 'jordan';
    if (kind === 'expired') c.principal.expiresAt = 1000;
    if (kind === 'nonfinite expiry') c.principal.expiresAt = Infinity;
    await expect(c.read()(request, operation, { taskId: operation.taskId, expectedVersion: 1 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('rejects a forged task and stale version', async () => {
    const c = context(); await expect(c.read()(request, operation, { taskId: 'foreign', expectedVersion: 1 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.create).not.toHaveBeenCalled();
    await expect(c.read()(request, operation, { taskId: operation.taskId, expectedVersion: 0 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it.each([{ actorId: 'maya' }, { delegationId: 'forged' }, { action: 'cancel_task' }, { action: 'purchase' }, { priceCents: 1 }])('rejects caller authority/action additions %j', async addition => {
    const c = context(); await expect(c.read()(request, operation, { taskId: operation.taskId, expectedVersion: 1, ...addition })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
