import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { createSmsEnqueueReplayRepository } from '../../src/server/notifications/repository';

const uuid = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const principal: Principal = { actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const input = { taskId: uuid(1), idempotencyKey: 'replay-key-001', expectedConsentId: uuid(2) };
const receipt = { id: uuid(3), taskId: uuid(1), channel: 'sms' as const, state: 'suppressed' as const };

afterEach(() => vi.restoreAllMocks());

describe('SMS admission replay repository', () => {
  it('returns only the persisted receipt without current SMS/provider reads', async () => {
    const rpc = vi.fn(async () => receipt);
    const replay = createSmsEnqueueReplayRepository({ rpc });
    await expect(replay.lookup(principal, input)).resolves.toEqual(receipt);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_enqueue_replay', {
      p_org: 'northline', p_actor: 'maya', p_task: uuid(1), p_key: input.idempotencyKey, p_expected_consent: uuid(2),
    });
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(/phone|body|provider|token/i);
  });

  it('returns null for an absent key and rejects malformed or foreign replay input before RPC', async () => {
    const rpc = vi.fn(async () => null);
    const replay = createSmsEnqueueReplayRepository({ rpc });
    await expect(replay.lookup(principal, input)).resolves.toBeNull();
    await expect(replay.lookup(principal, { ...input, taskId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(replay.lookup({ ...principal, actorId: 'manager_demo', customerId: undefined, role: 'manager' }, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('rejects a persisted receipt bound to another task or sanitizes an unavailable RPC', async () => {
    const rpc = vi.fn(async () => ({ ...receipt, taskId: uuid(9) }));
    const replay = createSmsEnqueueReplayRepository({ rpc });
    await expect(replay.lookup(principal, input)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    rpc.mockRejectedValue(new Error('private SQL/provider detail'));
    await expect(replay.lookup(principal, input)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('preserves typed database conflicts', async () => {
    const rpc = vi.fn(async () => { throw new AppError('CONFLICT', 'Changed notification replay.'); });
    const replay = createSmsEnqueueReplayRepository({ rpc });
    await expect(replay.lookup(principal, input)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
