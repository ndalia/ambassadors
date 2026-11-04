import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';
import type { SmsReceipt } from '../../src/server/notifications/contracts';
import { createSmsWorker } from '../../src/server/notifications/worker';
import type { SmsWorkerClaim, SmsWorkerStore } from '../../src/server/notifications/worker-contracts';
import type { ProviderResult } from '../../src/server/notifications/twilio';

const id = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const claim: SmsWorkerClaim = {
  id: id(1), orgId: 'northline', customerId: 'maya', taskId: id(2), taskVersion: 3,
  contactId: id(3), contactRevision: 2, consentId: id(4), expiresAtMs: 301_000,
  revision: 7, attempt: 1, attemptId: id(5),
};
const receipt = (state: SmsReceipt['state'] = 'accepted'): SmsReceipt => ({ id: claim.id, taskId: claim.taskId, channel: 'sms', state });

function fixture(overrides: Partial<{
  now: () => number;
  providerResult: ProviderResult;
  begin: { kind: 'send'; phone: string } | { kind: 'observed'; receipt: SmsReceipt };
}> = {}) {
  const store: SmsWorkerStore = {
    claimNext: vi.fn(async () => claim),
    beginSend: vi.fn(async () => overrides.begin ?? { kind: 'send' as const, phone: '+12025550123' }),
    suppress: vi.fn(async () => receipt('suppressed')),
    settle: vi.fn(async (_claim, result) => receipt(result.kind === 'unknown' ? 'unknown' : result.kind === 'retry_safe' ? 'retry' : result.kind === 'rejected' && result.optedOut ? 'suppressed' : result.kind === 'accepted' ? 'accepted' : 'failed')),
    reconcileStaleSending: vi.fn(async () => ({ markedUnknown: 0 as const })),
  };
  const provider = {
    assertCustomSmsCapability: vi.fn(async () => {}),
    send: vi.fn(async (): Promise<ProviderResult> => overrides.providerResult ?? { kind: 'accepted', sid: `SM${'a'.repeat(32)}`, status: 'accepted' }),
  };
  const now = overrides.now ?? (() => 1_000);
  return { store, provider, now, worker: createSmsWorker({ store, provider, now, random: () => 0.5, appOrigin: 'https://demo.example' }) };
}

beforeEach(() => vi.restoreAllMocks());

describe('bounded SMS worker', () => {
  it('reconciles and capability-checks before claiming, then reports idle without private data', async () => {
    const f = fixture(); f.store.claimNext = vi.fn(async () => null);
    const result = await f.worker.runOnce('sms-worker-idle-key');
    expect(result).toEqual({ idle: true, processed: false, receipt: null });
    expect(f.store.reconcileStaleSending).toHaveBeenCalledExactlyOnceWith('sms-worker-idle-key');
    expect(f.provider.assertCustomSmsCapability).toHaveBeenCalledOnce();
    expect(f.store.claimNext).toHaveBeenCalledExactlyOnceWith('sms-worker-idle-key');
    expect(f.provider.send).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/phone|body|attemptId|consentId/);
  });

  it('sends only a fresh claimed attempt using the fixed link copy and settles the redacted receipt', async () => {
    const f = fixture();
    const result = await f.worker.runOnce('sms-worker-send-key');
    expect(result).toMatchObject({ idle: false, processed: true, receipt: { id: claim.id, taskId: claim.taskId, channel: 'sms', state: 'accepted' } });
    expect(f.provider.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: '+12025550123', notificationId: claim.id, attemptId: claim.attemptId, validitySeconds: 300,
      body: 'Dew Edit demo: Maya, review your task: https://demo.example/shop/maya?taskId=60000000-0000-4000-8000-000000000002 Reply STOP to opt out.',
    }));
    expect(f.store.settle).toHaveBeenCalledExactlyOnceWith(claim, { kind: 'accepted', sid: `SM${'a'.repeat(32)}`, status: 'accepted' }, null);
  });

  it('observes the durable status for a duplicate run key and never sends again', async () => {
    const f = fixture({ begin: { kind: 'observed', receipt: receipt('sending') } });
    await expect(f.worker.runOnce('sms-worker-replay-key')).resolves.toEqual({ idle: false, processed: true, receipt: receipt('sending') });
    expect(f.provider.send).not.toHaveBeenCalled();
    expect(f.store.settle).not.toHaveBeenCalled();
  });

  it('suppresses an already-expiring claim before begin/send', async () => {
    const f = fixture(); const expiring = { ...claim, expiresAtMs: 7_000 }; f.store.claimNext = vi.fn(async () => expiring);
    const result = await f.worker.runOnce('sms-worker-expiring-key');
    expect(result.receipt?.state).toBe('suppressed');
    expect(f.store.suppress).toHaveBeenCalledExactlyOnceWith(expiring);
    expect(f.store.beginSend).not.toHaveBeenCalled(); expect(f.provider.send).not.toHaveBeenCalled();
  });

  it('uses bounded jitter only for safe 20429 retry and never after attempt three', async () => {
    const retry = fixture({ providerResult: { kind: 'retry_safe', code: 'TWILIO_20429' } });
    await retry.worker.runOnce('sms-worker-retry-key');
    expect(retry.store.settle).toHaveBeenCalledExactlyOnceWith(claim, { kind: 'retry_safe', code: 'TWILIO_20429' }, 2_125);

    const third = fixture({ providerResult: { kind: 'retry_safe', code: 'TWILIO_20429' } });
    third.store.claimNext = vi.fn(async () => ({ ...claim, attempt: 3 }));
    await third.worker.runOnce('sms-worker-third-key');
    expect(third.store.settle).toHaveBeenCalledExactlyOnceWith({ ...claim, attempt: 3 }, { kind: 'retry_safe', code: 'TWILIO_20429' }, null);
  });

  it('quarantines thrown or malformed provider outcomes without an in-memory resend', async () => {
    const thrown = fixture(); thrown.provider.send.mockRejectedValue(new Error('provider response unavailable'));
    await thrown.worker.runOnce('sms-worker-unknown-key');
    expect(thrown.store.settle).toHaveBeenCalledWith(claim, { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }, null);

    const malformed = fixture(); malformed.provider.send.mockResolvedValue({ kind: 'accepted', sid: 'private', status: 'accepted' } as never);
    await malformed.worker.runOnce('sms-worker-malformed-key');
    expect(malformed.store.settle).toHaveBeenCalledWith(claim, { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }, null);

    const inconsistentOptOut = fixture();
    inconsistentOptOut.provider.send.mockResolvedValue({ kind: 'rejected', code: 'TWILIO_21610', optedOut: false } as never);
    await inconsistentOptOut.worker.runOnce('sms-worker-inconsistent-rejection-key');
    expect(inconsistentOptOut.store.settle).toHaveBeenCalledWith(claim, { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }, null);
  });

  it('quarantines a claim that crosses the expiry safety window after begin', async () => {
    let tick = 0;
    const f = fixture({ now: () => [1_000, 7_000][tick++] ?? 7_000 });
    f.store.claimNext = vi.fn(async () => ({ ...claim, expiresAtMs: 8_000 }));
    await f.worker.runOnce('sms-worker-race-expiry-key');
    expect(f.provider.send).not.toHaveBeenCalled();
    expect(f.store.settle).toHaveBeenCalledWith(expect.objectContaining({ id: claim.id }), { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }, null);
  });

  it('does not claim when provider capability verification fails', async () => {
    const f = fixture(); f.provider.assertCustomSmsCapability.mockRejectedValue(new AppError('NOT_CONFIGURED', 'unsupported account'));
    await expect(f.worker.runOnce('sms-worker-capability-key')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(f.store.claimNext).not.toHaveBeenCalled(); expect(f.provider.send).not.toHaveBeenCalled();
  });
});
