import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';
import { createSmsWorkerRepository } from '../../src/server/notifications/worker-repository';
import type { SmsWorkerClaim } from '../../src/server/notifications/worker-contracts';
import type { SmsRpc } from '../../src/server/notifications/repository';

const accountSid = `AC${'a'.repeat(32)}`;
const serviceSid = `MG${'b'.repeat(32)}`;
const id = (n: number) => `61000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const claim: SmsWorkerClaim = {
  id: id(1), orgId: 'northline', customerId: 'maya', taskId: id(2), taskVersion: 0,
  contactId: id(3), contactRevision: 1, consentId: id(4), expiresAtMs: 301_000, revision: 2, attempt: 1, attemptId: id(5),
};
const receipt = { id: claim.id, taskId: claim.taskId, channel: 'sms' as const, state: 'sending' as const };

function repository(rpc: ReturnType<typeof vi.fn>) {
  return createSmsWorkerRepository({ enabled: true, rpc: rpc as unknown as SmsRpc, deliveryScope: { accountSid, messagingServiceSid: serviceSid } })!;
}

describe('SMS worker RPC repository', () => {
  it('uses the fixed global scope/key claim RPC and validates the claim DTO', async () => {
    const rpc = vi.fn(async () => claim);
    await expect(repository(rpc).claimNext('sms-worker-claim-key')).resolves.toEqual(claim);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_sms_worker_claim', {
      p_org: 'northline', p_account: accountSid, p_service: serviceSid, p_key: 'sms-worker-claim-key',
    });
  });

  it('maps send and observed begin results without accepting customer selectors', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ kind: 'send', phone: '+12025550123' })
      .mockResolvedValueOnce({ kind: 'observed', receipt });
    const store = repository(rpc);
    await expect(store.beginSend(claim)).resolves.toEqual({ kind: 'send', phone: '+12025550123' });
    await expect(store.beginSend(claim)).resolves.toEqual({ kind: 'observed', receipt });
    expect(rpc.mock.calls[0]).toEqual(['ambassadors_sms_worker_begin', {
      p_org: 'northline', p_id: claim.id, p_revision: claim.revision, p_attempt: claim.attemptId, p_account: accountSid, p_service: serviceSid,
    }]);
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(/customer|phone/);
  });

  it('maps suppression, settlement and same-key stale reconciliation with redacted DTOs', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce(receipt)
      .mockResolvedValueOnce({ id: claim.id, taskId: claim.taskId, channel: 'sms', state: 'retry' })
      .mockResolvedValueOnce({ markedUnknown: 1 });
    const store = repository(rpc);
    await expect(store.suppress(claim)).resolves.toEqual(receipt);
    await expect(store.settle(claim, { kind: 'retry_safe', code: 'TWILIO_20429' }, 2_125)).resolves.toMatchObject({ state: 'retry' });
    await expect(store.reconcileStaleSending('sms-worker-same-key')).resolves.toEqual({ markedUnknown: 1 });
    expect(rpc.mock.calls[1]).toEqual(['ambassadors_sms_worker_settle', {
      p_org: 'northline', p_id: claim.id, p_revision: claim.revision, p_attempt: claim.attemptId,
      p_result: { kind: 'retry_safe', code: 'TWILIO_20429' }, p_requested_at: '1970-01-01T00:00:02.125Z',
    }]);
    expect(rpc.mock.calls[2]).toEqual(['ambassadors_sms_worker_reconcile', { p_org: 'northline', p_key: 'sms-worker-same-key' }]);
  });

  it.each([
    ['bad key', async () => repository(vi.fn()).claimNext('bad')],
    ['bad claim', async () => repository(vi.fn(async () => ({ ...claim, customerId: 'foreign' }))).claimNext('sms-worker-key')],
    ['bad begin', async () => repository(vi.fn(async () => ({ kind: 'send', phone: 'not-a-phone' }))).beginSend(claim)],
    ['bad reconcile', async () => repository(vi.fn(async () => ({ markedUnknown: 2 }))).reconcileStaleSending('sms-worker-key')],
  ])('fails closed on %s', async (_label, action) => {
    await expect(action()).rejects.toMatchObject({ code: expect.any(String) });
  });

  it('redacts unknown transport errors while preserving typed application errors', async () => {
    const internal = repository(vi.fn(async () => { throw new Error('private SQL details'); }));
    await expect(internal.claimNext('sms-worker-key')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const conflict = repository(vi.fn(async () => { throw new AppError('CONFLICT', 'same run key'); }));
    await expect(conflict.claimNext('sms-worker-key')).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
