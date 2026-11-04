import { AppError } from '../errors';
import { idempotencyKey } from '../validation';
import { formatDemoSmsMessage } from './outbox';
import {
  smsWorkerBeginResultSchema,
  smsWorkerClaimSchema,
  smsWorkerProviderResultSchema,
  type SmsWorkerProvider,
  type SmsWorkerRunResult,
  type SmsWorkerStore,
} from './worker-contracts';

const EXPIRY_SAFETY_MS = 6_000;
const MAX_RETRY_JITTER_MS = 250;

function invalid(): never { throw new AppError('INVALID_INPUT', 'Invalid SMS worker input.'); }

function clock(now: () => number): number {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) throw new AppError('INVALID_INPUT', 'Invalid SMS worker clock.');
  return value;
}

function unknownResult() {
  return { kind: 'unknown' as const, code: 'PROVIDER_RESULT_UNKNOWN' as const };
}

function retryAtMs(claim: { attempt: number; expiresAtMs: number }, nowMs: number, random: () => number): number | null {
  if (claim.attempt >= 3) return null;
  const sampled = random();
  const bounded = Number.isFinite(sampled) ? Math.max(0, Math.min(0.999999, sampled)) : 0;
  const candidate = nowMs + (1_000 * 2 ** (claim.attempt - 1)) + Math.floor(bounded * MAX_RETRY_JITTER_MS);
  return candidate < claim.expiresAtMs - EXPIRY_SAFETY_MS ? candidate : null;
}

/** One bounded worker turn: reconcile one stale send, then claim and handle at most one due intent. */
export function createSmsWorker(options: {
  now: () => number;
  random?: () => number;
  appOrigin: string;
  store: SmsWorkerStore;
  provider: SmsWorkerProvider;
}) {
  const random = options.random ?? Math.random;

  return {
    async runOnce(key: string): Promise<SmsWorkerRunResult> {
      if (!idempotencyKey.safeParse(key).success) invalid();

      // Reconciliation is bound to the same global run key as the due claim. A retried
      // HTTP acknowledgement therefore replays the same classification rather than sweeping
      // a different sending row.
      await options.store.reconcileStaleSending(key);
      await options.provider.assertCustomSmsCapability();

      const raw = await options.store.claimNext(key);
      if (raw === null) return { idle: true, processed: false, receipt: null };
      const claim = smsWorkerClaimSchema.safeParse(raw);
      if (!claim.success) throw new AppError('INTERNAL_ERROR', 'The SMS worker claim is invalid.');

      let nowMs = clock(options.now);
      if (claim.data.expiresAtMs <= nowMs + EXPIRY_SAFETY_MS) {
        const receipt = await options.store.suppress(claim.data);
        return { idle: false, processed: true, receipt };
      }

      const begin = smsWorkerBeginResultSchema.safeParse(await options.store.beginSend(claim.data));
      if (!begin.success) throw new AppError('INTERNAL_ERROR', 'The SMS worker begin result is invalid.');
      if (begin.data.kind === 'observed') return { idle: false, processed: true, receipt: begin.data.receipt };

      // The SQL begin RPC fences this attempt. Recheck locally immediately before HTTP so a
      // near-expiry attempt is quarantined rather than sent with an invalid validity window.
      nowMs = clock(options.now);
      const remainingMs = claim.data.expiresAtMs - nowMs;
      if (remainingMs <= EXPIRY_SAFETY_MS) {
        const receipt = await options.store.settle(claim.data, unknownResult(), null);
        return { idle: false, processed: true, receipt };
      }

      const body = formatDemoSmsMessage(options.appOrigin, claim.data.customerId, claim.data.taskId);
      const validitySeconds = Math.min(300, Math.floor(remainingMs / 1_000));
      if (validitySeconds < 6) {
        const receipt = await options.store.settle(claim.data, unknownResult(), null);
        return { idle: false, processed: true, receipt };
      }

      let result: ReturnType<typeof unknownResult> | Awaited<ReturnType<SmsWorkerProvider['send']>>;
      try {
        result = await options.provider.send({
          to: begin.data.phone,
          body,
          notificationId: claim.data.id,
          attemptId: claim.data.attemptId,
          validitySeconds,
        });
      } catch {
        result = unknownResult();
      }
      const checked = smsWorkerProviderResultSchema.safeParse(result);
      const providerResult = checked.success ? checked.data : unknownResult();
      const retryAt = providerResult.kind === 'retry_safe' ? retryAtMs(claim.data, clock(options.now), random) : null;
      const receipt = await options.store.settle(claim.data, providerResult, retryAt);
      return { idle: false, processed: true, receipt };
    },
  };
}

export type SmsWorker = ReturnType<typeof createSmsWorker>;
