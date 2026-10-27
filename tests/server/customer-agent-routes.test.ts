import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  configured: vi.fn(), getCustomer: vi.fn(), bootstrap: vi.fn(), getBrain: vi.fn(),
  grantMemoryConsent: vi.fn(), revokeMemoryConsent: vi.fn(), saveMemory: vi.fn(),
  createTask: vi.fn(), getTask: vi.fn(), advanceTask: vi.fn(), cancelTask: vi.fn(),
}));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: mocks.configured, getDb: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.getCustomer }));
vi.mock('../../src/server/agents/customer-agent', () => ({
  bootstrap: mocks.bootstrap, getBrain: mocks.getBrain, grantMemoryConsent: mocks.grantMemoryConsent,
  revokeMemoryConsent: mocks.revokeMemoryConsent, saveMemory: mocks.saveMemory,
  createTask: mocks.createTask, getTask: mocks.getTask, advanceTask: mocks.advanceTask, cancelTask: mocks.cancelTask,
}));

import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { POST as bootstrap } from '../../src/app/api/v1/customer-agent/bootstrap/route';
import { GET as brain } from '../../src/app/api/v1/customer-agent/brain/route';
import { GET as surface } from '../../src/app/api/v1/customer-agent/tasks/[id]/surface/route';
import { POST as action } from '../../src/app/api/v1/customer-agent/tasks/[id]/actions/route';
import { GET as getTask } from '../../src/app/api/v1/customer-agent/tasks/[id]/route';

const origin = 'http://localhost:3000';
const taskId = 'decefd59-cc45-4e27-9175-d0f43339b9f3';
const context = () => ({ params: Promise.resolve({ id: taskId }) });
const task = { id: taskId, agentId: '6a55ec13-33db-427b-b39f-611ed9368669', customerId: 'maya',
  kind: 'prepare_recommendations', state: 'running', version: 2, brainRevision: 4, memoryConsentId: 'private-internal-id',
  checkpoint: { step: 'profile_loaded', brainRevision: 4, memoryConsentId: 'private-internal-id' }, stale: false,
  receipt: { id: 'persisted-internal-receipt' }, createdAt: '2026-10-26T12:00:00Z', updatedAt: '2026-10-26T12:00:01Z' };

function request(path: string, method = 'GET', payload?: unknown, persona: string | null = 'maya', requestOrigin = origin) {
  return new Request(`${origin}/api/v1/customer-agent/${path}`, {
    method, headers: { origin: requestOrigin, ...(persona ? { cookie: issueSession(persona).cookie.split(';', 1)[0] } : {}),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
}
function actionInput(overrides: Record<string, unknown> = {}) {
  return { idempotencyKey: 'customer-a2ui-action-001', message: { version: 'v0.9.1', action: {
    name: 'resume_task', surfaceId: `task-${taskId}-v2`, sourceComponentId: 'resume-task',
    timestamp: '2026-10-26T12:00:00Z', context: { taskId, expectedVersion: 2 }, ...overrides,
  } } };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'route-test-session-secret-at-least-32-characters');
  mocks.configured.mockReturnValue(true);
  mocks.getTask.mockResolvedValue(task);
  mocks.advanceTask.mockResolvedValue({ ...task, state: 'input_required', version: 3 });
});
afterEach(() => vi.unstubAllEnvs());

describe('customer-agent HTTP boundary', () => {
  it('requires customer authentication and never falls back to public fixtures', async () => {
    expect((await surface(request(`tasks/${taskId}/surface`, 'GET', undefined, null), context())).status).toBe(403);
    expect((await brain(request('brain', 'GET', undefined, 'operator_demo'))).status).toBe(403);
    expect(mocks.getTask).not.toHaveBeenCalled();
    expect(mocks.getBrain).not.toHaveBeenCalled();
    mocks.configured.mockReturnValue(false);
    const result = await brain(request('brain', 'GET', undefined, null));
    expect(result.status).toBe(503);
    expect((await result.json()).error.code).toBe('NOT_CONFIGURED');
  });

  it('rejects caller identity and cross-origin writes before invoking services', async () => {
    expect((await bootstrap(request('bootstrap', 'POST', { idempotencyKey: 'bootstrap-test-001', customerId: 'jordan' }))).status).toBe(400);
    expect((await bootstrap(request('bootstrap', 'POST', { idempotencyKey: 'bootstrap-test-001' }, 'maya', 'https://example.com'))).status).toBe(403);
    expect(mocks.bootstrap).not.toHaveBeenCalled();
  });

  it('returns the frozen task DTO without internal receipts or consent identifiers', async () => {
    const result = await getTask(request(`tasks/${taskId}`), context());
    const { data } = await result.json();
    expect(data).toMatchObject({ id: taskId, version: 2, checkpoint: { step: 'profile_loaded', brainRevision: 4 } });
    expect(data).not.toHaveProperty('receipt');
    expect(data).not.toHaveProperty('memoryConsentId');
    expect(data.checkpoint).not.toHaveProperty('memoryConsentId');
  });

  it('binds a surface action to the verified owner and canonical task transition', async () => {
    const rendered = await surface(request(`tasks/${taskId}/surface`), context());
    expect((await rendered.json()).data.messages[0].version).toBe('v0.9.1');
    const result = await action(request(`tasks/${taskId}/actions`, 'POST', actionInput()), context());
    expect(result.status).toBe(200);
    expect(mocks.advanceTask).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'maya', customerId: 'maya', role: 'customer' }),
      taskId, { expectedVersion: 2, idempotencyKey: 'customer-a2ui-action-001' });
    expect(mocks.cancelTask).not.toHaveBeenCalled();
  });

  it('rejects unknown actions, forged components and cross-task context', async () => {
    expect((await action(request(`tasks/${taskId}/actions`, 'POST', actionInput({ name: 'create_simulated_order' })), context())).status).toBe(400);
    expect((await action(request(`tasks/${taskId}/actions`, 'POST', actionInput({ sourceComponentId: 'title' })), context())).status).toBe(400);
    expect((await action(request(`tasks/${taskId}/actions`, 'POST', actionInput({ context: {
      taskId: '5d083a90-9636-4fa9-9411-7a7069c6fe9c', expectedVersion: 2,
    } })), context())).status).toBe(403);
    expect(mocks.advanceTask).not.toHaveBeenCalled();
  });

  it('preserves canonical replay and stale-version errors at execution', async () => {
    mocks.getTask.mockResolvedValue({ ...task, version: 3, state: 'input_required' });
    const replay = await action(request(`tasks/${taskId}/actions`, 'POST', actionInput()), context());
    expect(replay.status).toBe(200);
    expect(mocks.advanceTask).toHaveBeenCalledWith(expect.anything(), taskId, expect.objectContaining({ expectedVersion: 2 }));
    mocks.advanceTask.mockRejectedValue(new AppError('CONFLICT', 'The task version is stale.'));
    const stale = await action(request(`tasks/${taskId}/actions`, 'POST', actionInput()), context());
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe('CONFLICT');
  });
});
