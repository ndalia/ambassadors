import { afterEach, expect, it, vi } from 'vitest';
import { applyPlaybookRollout, getPlaybookVersionPage } from '../../src/lib/client/playbook-rollout';

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../src/lib/api-client', () => ({
  request: api.request,
  ApiError: class ApiError extends Error { constructor(readonly code: string, message: string) { super(message); } },
}));

const stamp = '2026-11-04T12:00:00.000Z';
const detail = {
  asOf: stamp,
  playbook: { id: 'playbook-2' },
  revision: 2,
  policyDigest: 'sha256:current',
  evaluation: null,
  rollout: null,
  activeVersion: { playbookId: 'playbook-1', revision: 1, rolloutId: 'rollout-1' },
  audit: { items: [], total: 0, nextCursor: null, limit: 20 },
};
const receipt = {
  id: 'receipt-1', playbookId: 'playbook-2', action: 'activate' as const,
  rollout: { id: 'rollout-2', playbookId: 'playbook-2', playbookRevision: 2, version: 2, state: 'active' as const, evaluationId: 'evaluation-2', policyDigest: 'sha256:current', updatedAt: stamp, updatedBy: 'manager_demo' },
  activeVersion: { playbookId: 'playbook-2', revision: 2, rolloutId: 'rollout-2' }, createdAt: stamp,
};

afterEach(() => vi.restoreAllMocks());

it('accepts an active version or receipt bound to another current playbook revision', async () => {
  api.request.mockResolvedValueOnce({ data: detail, dataMode: 'live_demo' });
  await expect(getPlaybookVersionPage('playbook-2')).resolves.toMatchObject({ data: detail });
  api.request.mockResolvedValueOnce({ data: receipt, dataMode: 'live_demo' });
  await expect(applyPlaybookRollout('playbook-2', { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'sha256:current', idempotencyKey: 'rollout-key-1' })).resolves.toMatchObject({ data: receipt });
});

it('requires rollback receipts to identify the rolled-back source and active target', async () => {
  const input = {
    action: 'rollback' as const, expectedActorId: 'manager_demo', expectedVersion: 1,
    policyDigest: 'sha256:current', targetPlaybookId: 'playbook-1', idempotencyKey: 'rollout-key-2',
  };
  const rollbackReceipt = {
    ...receipt,
    id: 'receipt-rollback',
    action: 'rollback' as const,
    rollout: { ...receipt.rollout, state: 'rolled_back' as const },
    activeVersion: { playbookId: 'playbook-1', revision: 1, rolloutId: 'rollout-1' },
  };
  api.request.mockResolvedValueOnce({ data: rollbackReceipt, dataMode: 'live_demo' });
  await expect(applyPlaybookRollout('playbook-2', input)).resolves.toMatchObject({ data: rollbackReceipt });

  for (const malformed of [
    { ...rollbackReceipt, rollout: { ...rollbackReceipt.rollout, state: 'active' as const } },
    { ...rollbackReceipt, activeVersion: null },
    { ...rollbackReceipt, activeVersion: { ...rollbackReceipt.activeVersion, playbookId: 'playbook-2' } },
  ]) {
    api.request.mockResolvedValueOnce({ data: malformed, dataMode: 'live_demo' });
    await expect(applyPlaybookRollout('playbook-2', input)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  }
});
