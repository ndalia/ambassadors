import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';

const state = vi.hoisted(() => ({ role: 'operator', version: vi.fn(), targets: vi.fn(), apply: vi.fn() }));
vi.mock('../../src/server/auth', () => ({
  isSupabaseAuthMode: () => false,
  assertSameOrigin: vi.fn(),
  resolvePrincipal: async () => ({ role: state.role, actorId: state.role === 'manager' ? 'manager_demo' : 'operator_demo', orgId: 'northline', expiresAt: Date.now() + 60_000 }),
  requireRole: (principal: { role: string }, role: string) => {
    if (role === 'staff' && !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access required.');
    if (role === 'manager' && principal.role !== 'manager') throw new AppError('UNAUTHORIZED', 'Manager access required.');
  },
}));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true }));
vi.mock('../../src/server/runtime', () => ({
  assertOperationalStaffRequest: vi.fn(),
  assertHostedRuntimeReady: vi.fn(),
  hostedPilotEnabled: () => false,
}));
vi.mock('../../src/server/playbook-rollout', async () => {
  const actual = await vi.importActual<typeof import('../../src/server/playbook-rollout')>('../../src/server/playbook-rollout');
  return { ...actual, getPlaybookVersionPage: state.version, getPlaybookRollbackTargetsPage: state.targets, applyPlaybookRollout: state.apply };
});

import { GET as versionPage } from '../../src/app/api/v1/playbooks/[id]/version/page/route';
import { GET as rollbackTargetsPage } from '../../src/app/api/v1/playbooks/[id]/rollback-targets/page/route';
import { POST as rollout } from '../../src/app/api/v1/playbooks/[id]/rollout/route';

const playbookId = '11111111-1111-4111-8111-111111111111';
const context = { params: Promise.resolve({ id: playbookId }) };

beforeEach(() => {
  vi.clearAllMocks();
  state.role = 'operator';
  state.version.mockResolvedValue({ playbook: { id: playbookId }, audit: { items: [] } });
  state.targets.mockResolvedValue({ playbookId, targets: { items: [] } });
  state.apply.mockResolvedValue({ action: 'activate', playbookId });
});

it('serves staff version and rollback-target pages with parsed scoped queries', async () => {
  const versionResponse = await versionPage(new Request(`http://localhost/api/v1/playbooks/${playbookId}/version/page?limit=50`), context);
  expect(versionResponse.status).toBe(200);
  expect(state.version).toHaveBeenCalledWith(expect.objectContaining({ role: 'operator' }), playbookId, expect.objectContaining({ limit: 50, after: null }));
  expect((await rollbackTargetsPage(new Request(`http://localhost/api/v1/playbooks/${playbookId}/rollback-targets/page?limit=1`), context)).status).toBe(200);
  expect(state.targets).toHaveBeenCalledWith(expect.objectContaining({ role: 'operator' }), playbookId, expect.objectContaining({ limit: 1, after: null }));
});

it('rejects malformed read queries before invoking the service', async () => {
  for (const query of ['limit=0', 'limit=51', 'limit=01', 'offset=1', 'cursor=bad']) {
    expect((await versionPage(new Request(`http://localhost/api/v1/playbooks/${playbookId}/version/page?${query}`), context)).status).toBe(400);
  }
  expect(state.version).not.toHaveBeenCalled();
});

it('keeps rollout mutation manager-only and forwards the strict body', async () => {
  const request = new Request(`http://localhost/api/v1/playbooks/${playbookId}/rollout`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' },
    body: JSON.stringify({ action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'a'.repeat(64), idempotencyKey: 'route-rollout-001' }),
  });
  expect((await rollout(request, context)).status).toBe(403);
  state.role = 'manager';
  expect((await rollout(request, context)).status).toBe(200);
  expect(state.apply).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'manager_demo' }), playbookId, {
    action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'a'.repeat(64), idempotencyKey: 'route-rollout-001',
  });
});

it('rejects rollout bodies with invalid action, digest, or target shape before service', async () => {
  state.role = 'manager';
  for (const body of [
    { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'bad', idempotencyKey: 'route-rollout-002' },
    { action: 'rollback', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'a'.repeat(64), idempotencyKey: 'route-rollout-003' },
    { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'a'.repeat(64), targetPlaybookId: playbookId, idempotencyKey: 'route-rollout-004' },
  ]) {
    const response = await rollout(new Request(`http://localhost/api/v1/playbooks/${playbookId}/rollout`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' }, body: JSON.stringify(body),
    }), context);
    expect(response.status).toBe(400);
  }
  expect(state.apply).not.toHaveBeenCalled();
});
