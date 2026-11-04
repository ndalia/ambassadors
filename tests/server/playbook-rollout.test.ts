import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ configured: true, operational: true, rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/runtime', () => ({ operationalRuntimeEnabled: () => m.operational }));

import type { Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import {
  applyPlaybookRollout,
  getPlaybookRollbackTargetsPage,
  getPlaybookVersionPage,
  parsePlaybookRollbackTargetsPage,
  parsePlaybookVersionPage,
} from '../../src/server/playbook-rollout';

const origin = 'http://127.0.0.1:3000';
const playbookId = '11111111-1111-4111-8111-111111111111';
const secondPlaybookId = '22222222-2222-4222-8222-222222222222';
const caseId = '33333333-3333-4333-8333-333333333333';
const rolloutId = '44444444-4444-4444-8444-444444444444';
const evaluationId = '55555555-5555-4555-8555-555555555555';
const auditId = '66666666-6666-4666-8666-666666666666';
const targetId = '77777777-7777-4777-8777-777777777777';
const at = '2026-11-04T06:00:00.123456Z';
const older = '2026-11-04T05:59:59.123456Z';
const digest = 'a'.repeat(64);
const principal: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const manager: Principal = { ...principal, actorId: 'manager_demo', role: 'manager' };

const playbook = {
  id: playbookId, code: 'TRANSFER_FROM_STORE_UNDER_LIMIT', status: 'approved',
  description: 'Fulfill from verified store inventory.',
  constraints: { maxOrderValueCents: 10_000, storeStockGte: 1, customerConsentRequired: true },
  approvedBy: 'manager_demo', sourceCaseId: caseId, enabled: false,
};
const vectors = Array.from({ length: 6 }, (_, index) => ({ name: `vector_${index}`, expectedAllowed: index === 0, actualAllowed: index === 0, passed: true }));
const evaluation = { id: evaluationId, policyDigest: digest, vectorSet: 'store-transfer-v1', status: 'passed', vectors, evaluatedBy: 'manager_demo', createdAt: older };
const rollout = { id: rolloutId, playbookId, playbookRevision: 1, version: 1, state: 'staged', evaluationId, policyDigest: digest, updatedAt: older, updatedBy: 'manager_demo' };
const audit = { id: auditId, action: 'stage', actorId: 'manager_demo', rolloutVersion: 1, fromState: null, toState: 'staged', targetPlaybookId: null, createdAt: older };
const rawPage = { asOf: at, playbook, revision: 1, policyDigest: digest, evaluation, rollout, activeVersion: null,
  audit: { items: [audit], total: 1, nextCursor: null, limit: 20 } };
const request = (path: string) => new Request(origin + path);

beforeEach(() => {
  vi.clearAllMocks();
  m.configured = true; m.operational = true;
  m.rpc.mockResolvedValue(rawPage);
});

describe('playbook rollout read service', () => {
  it('parses strict bounded microsecond audit cursors and scopes them to the playbook', () => {
    const page = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?limit=50`), playbookId);
    expect(page).toMatchObject({ limit: 50, after: null });
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: page.scope, after: { createdAt: at, id: auditId } }), 'utf8').toString('base64url');
    expect(parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?limit=1&cursor=${cursor}`), playbookId).after)
      .toEqual({ createdAt: at, id: auditId });
    const targetPage = parsePlaybookRollbackTargetsPage(request(`/api/v1/playbooks/${playbookId}/rollback-targets/page`), playbookId);
    const oversizedTargetCursor = Buffer.from(JSON.stringify({ v: 1, scope: targetPage.scope, after: { revision: 2_147_483_648, id: targetId } }), 'utf8').toString('base64url');
    expect(() => parsePlaybookRollbackTargetsPage(request(`/api/v1/playbooks/${playbookId}/rollback-targets/page?cursor=${oversizedTargetCursor}`), playbookId)).toThrow(AppError);
    for (const query of ['limit=0', 'limit=51', 'limit=01', 'limit=1&limit=2', 'offset=1', 'cursor=bad']) {
      expect(() => parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?${query}`), playbookId)).toThrow(AppError);
    }
  });

  it('verifies a bounded version detail and forwards the exact raw cursor to SQL', async () => {
    const page = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page`), playbookId);
    const result = await getPlaybookVersionPage(principal, playbookId, page);
    expect(result).toMatchObject({ playbook: { id: playbookId }, revision: 1, policyDigest: digest, audit: { total: 1, limit: 20, nextCursor: null } });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_playbook_version_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_playbook: playbookId, p_limit: 20, p_after_at: null, p_after_id: null,
    });
    expect(result.audit.items[0]!.createdAt).toBe(older);
  });

  it('preserves a raw microsecond next cursor and advances by exact timestamp/id', async () => {
    const firstRaw = { ...rawPage, audit: { items: [{ ...audit, createdAt: at }], total: 2, nextCursor: { createdAt: at, id: auditId }, limit: 1 } };
    m.rpc.mockResolvedValueOnce(firstRaw);
    const firstQuery = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?limit=1`), playbookId);
    const first = await getPlaybookVersionPage(principal, playbookId, firstQuery);
    expect(first.audit.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = JSON.parse(Buffer.from(first.audit.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded.after).toEqual({ createdAt: at, id: auditId });
    const secondRaw = { ...rawPage, audit: { items: [{ ...audit, id: targetId, createdAt: older }], total: 2, nextCursor: null, limit: 1 } };
    m.rpc.mockResolvedValueOnce(secondRaw);
    const secondQuery = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?limit=1&cursor=${encodeURIComponent(first.audit.nextCursor!)}`), playbookId);
    await expect(getPlaybookVersionPage(principal, playbookId, secondQuery)).resolves.toMatchObject({ audit: { items: [{ id: targetId }] } });
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_playbook_version_page', expect.objectContaining({ p_after_at: at, p_after_id: auditId }));
  });

  it('rejects malformed, duplicated, future, and repeated audit rows before publishing them', async () => {
    const page = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?limit=1`), playbookId);
    m.rpc.mockResolvedValueOnce({ ...rawPage, audit: { ...rawPage.audit, items: [{ ...audit, secret: 'private' }], limit: 1 } });
    await expect(getPlaybookVersionPage(principal, playbookId, page)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: page.scope, after: { createdAt: at, id: auditId } }), 'utf8').toString('base64url');
    const cursorPage = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page?limit=1&cursor=${cursor}`), playbookId);
    m.rpc.mockResolvedValueOnce({ ...rawPage, audit: { ...rawPage.audit, items: [{ ...audit, createdAt: at }], limit: 1 } });
    await expect(getPlaybookVersionPage(principal, playbookId, cursorPage)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('allows failed evaluations on non-active historical rollouts but never on an active rollout', async () => {
    const page = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page`), playbookId);
    const failedEvaluation = {
      ...evaluation,
      status: 'failed' as const,
      vectors: evaluation.vectors.map((vector, index) => index === 0 ? { ...vector, actualAllowed: false, passed: false } : vector),
    };
    const historical = {
      ...rawPage,
      evaluation: failedEvaluation,
      rollout: { ...rollout, state: 'rolled_back' as const },
      audit: { ...rawPage.audit, items: [{ ...audit, action: 'rollback' as const, fromState: 'active' as const, toState: 'rolled_back' as const, targetPlaybookId: secondPlaybookId }] },
    };
    m.rpc.mockResolvedValueOnce(historical);
    await expect(getPlaybookVersionPage(principal, playbookId, page)).resolves.toMatchObject({
      evaluation: { status: 'failed' }, rollout: { state: 'rolled_back' },
    });

    m.rpc.mockResolvedValueOnce({
      ...historical,
      rollout: { ...historical.rollout, state: 'active' as const },
      activeVersion: { playbookId, revision: 1, rolloutId },
      audit: { ...historical.audit, items: [{ ...audit, action: 'activate' as const, fromState: 'staged' as const, toState: 'active' as const, targetPlaybookId: null }] },
    });
    await expect(getPlaybookVersionPage(principal, playbookId, page)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('accepts target rollback activation audits but rejects source audits pointing at themselves', async () => {
    const page = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page`), playbookId);
    m.rpc.mockResolvedValueOnce({ ...rawPage, audit: { ...rawPage.audit, items: [{ ...audit, action: 'rollback', fromState: 'rolled_back', toState: 'active', targetPlaybookId: playbookId }] } });
    await expect(getPlaybookVersionPage(principal, playbookId, page)).resolves.toMatchObject({ audit: { items: [{ toState: 'active', targetPlaybookId: playbookId }] } });
    m.rpc.mockResolvedValueOnce({ ...rawPage, audit: { ...rawPage.audit, items: [{ ...audit, action: 'rollback', fromState: 'active', toState: 'rolled_back', targetPlaybookId: playbookId }] } });
    await expect(getPlaybookVersionPage(principal, playbookId, page)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.rpc.mockResolvedValueOnce({ ...rawPage, audit: { ...rawPage.audit, items: [{ ...audit, action: 'rollback', fromState: 'active', toState: 'rolled_back', targetPlaybookId: secondPlaybookId }] } });
    await expect(getPlaybookVersionPage(principal, playbookId, page)).resolves.toMatchObject({ audit: { items: [{ toState: 'rolled_back', targetPlaybookId: secondPlaybookId }] } });
  });

  it('pages rollback targets in descending revision/id order with a scoped cursor', async () => {
    const rawTargets = { asOf: at, playbookId, targets: { items: [{ playbookId: targetId, revision: 2, rolloutVersion: 4, policyDigest: digest }], total: 2,
      nextCursor: { revision: 2, id: targetId }, limit: 1 } };
    m.rpc.mockResolvedValueOnce(rawTargets);
    const query = parsePlaybookRollbackTargetsPage(request(`/api/v1/playbooks/${playbookId}/rollback-targets/page?limit=1`), playbookId);
    const result = await getPlaybookRollbackTargetsPage(principal, playbookId, query);
    const cursor = JSON.parse(Buffer.from(result.targets.nextCursor!, 'base64url').toString('utf8'));
    expect(cursor.after).toEqual({ revision: 2, id: targetId });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_playbook_rollback_targets_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_playbook: playbookId, p_limit: 1, p_after_revision: null, p_after_id: null,
    });
  });
});

describe('playbook rollout commands', () => {
  it('forwards a strict manager activation and verifies the typed receipt', async () => {
    const receipt = { id: auditId, playbookId, action: 'activate', rollout: { ...rollout, state: 'active', version: 2, updatedAt: at },
      activeVersion: { playbookId, revision: 1, rolloutId }, createdAt: at };
    m.rpc.mockResolvedValueOnce(receipt);
    await expect(applyPlaybookRollout(manager, playbookId, {
      action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: digest, idempotencyKey: 'rollout-activate-001',
    })).resolves.toMatchObject({ action: 'activate', rollout: { state: 'active' } });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_playbook_rollout', {
      p_org: 'northline', p_actor: 'manager_demo', p_playbook_id: playbookId,
      p_payload: { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: digest, idempotencyKey: 'rollout-activate-001' },
    });
  });

  it('enforces manager/actor/runtime boundaries and strict action target rules before RPC', async () => {
    const query = parsePlaybookVersionPage(request(`/api/v1/playbooks/${playbookId}/version/page`), playbookId);
    await expect(getPlaybookVersionPage({ ...principal, role: 'customer', customerId: 'maya' }, playbookId, query)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(applyPlaybookRollout(principal, playbookId, {
      action: 'activate', expectedActorId: 'operator_demo', expectedVersion: 1, policyDigest: digest, idempotencyKey: 'rollout-activate-002',
    })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(applyPlaybookRollout(manager, playbookId, {
      action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: 'bad', idempotencyKey: 'rollout-activate-003',
    } as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(applyPlaybookRollout(manager, playbookId, {
      action: 'rollback', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: digest, idempotencyKey: 'rollout-rollback-001',
    } as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    m.configured = false;
    await expect(getPlaybookVersionPage(principal, playbookId, query)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('rejects a malformed command receipt rather than publishing it', async () => {
    m.rpc.mockResolvedValueOnce({ id: auditId, playbookId, action: 'activate', rollout: { ...rollout, state: 'paused' }, activeVersion: null, createdAt: at });
    await expect(applyPlaybookRollout(manager, playbookId, {
      action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: digest, idempotencyKey: 'rollout-activate-004',
    })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('rejects cross-version, cross-digest, and cross-actor command receipts', async () => {
    const input = { action: 'activate' as const, expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: digest, idempotencyKey: 'rollout-activate-005' };
    const receipt = { id: auditId, playbookId, action: 'activate' as const, rollout: { ...rollout, state: 'active' as const, version: 2, updatedAt: at },
      activeVersion: { playbookId, revision: 1, rolloutId }, createdAt: at };
    for (const malformed of [
      { ...receipt, rollout: { ...receipt.rollout, version: 1 } },
      { ...receipt, rollout: { ...receipt.rollout, policyDigest: 'b'.repeat(64) } },
      { ...receipt, rollout: { ...receipt.rollout, updatedBy: 'operator_demo' } },
      { ...receipt, activeVersion: { ...receipt.activeVersion, revision: 2 } },
      { ...receipt, activeVersion: { ...receipt.activeVersion, rolloutId: secondPlaybookId } },
    ]) {
      m.rpc.mockResolvedValueOnce(malformed);
      await expect(applyPlaybookRollout(manager, playbookId, input)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    }
  });

  it('rejects expected versions outside the PostgreSQL integer range before RPC', async () => {
    await expect(applyPlaybookRollout(manager, playbookId, {
      action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 2_147_483_648, policyDigest: digest, idempotencyKey: 'rollout-activate-006',
    } as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
