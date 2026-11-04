import { z } from 'zod';
import { rpc } from '../db';
import { AppError } from '../errors';
import type { SmsRpc } from './repository';
import {
  smsWorkerBeginResultSchema,
  smsWorkerClaimSchema,
  smsWorkerKey,
  smsWorkerProviderResultSchema,
  smsWorkerReconcileResultSchema,
  type SmsWorkerClaim,
  type SmsWorkerStore,
} from './worker-contracts';
import { smsReceiptSchema, type SmsReceipt } from './contracts';

const scopeSchema = z.object({
  accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/),
  messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/),
}).strict();

function invalid(): never { throw new AppError('INVALID_INPUT', 'Invalid SMS worker input.'); }

function decode<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The persisted SMS worker result is invalid.');
  return parsed.data;
}

function transport(callRpc: SmsRpc): SmsRpc {
  return async (name, args) => {
    try { return await callRpc(name, args); }
    catch (error) {
      if (error instanceof AppError && ['INVALID_INPUT', 'UNAUTHORIZED', 'CONSENT_REQUIRED', 'CONFLICT', 'NOT_FOUND', 'NOT_CONFIGURED'].includes(error.code)) throw error;
      throw new AppError('INTERNAL_ERROR', 'The SMS worker database action could not be completed.');
    }
  };
}

function receipt(value: unknown, claim: SmsWorkerClaim): SmsReceipt {
  const row = decode(smsReceiptSchema, value);
  if (row.id !== claim.id || row.taskId !== claim.taskId) throw new AppError('INTERNAL_ERROR', 'The SMS worker receipt binding is invalid.');
  return row;
}

/** Service-role-only mapping for the worker RPCs. No customer or task selector is accepted. */
export function createSmsWorkerRepository(options: {
  enabled?: boolean;
  rpc?: SmsRpc;
  deliveryScope: { accountSid: string; messagingServiceSid: string };
}): SmsWorkerStore | null {
  if (options.enabled !== true) return null;
  const scope = scopeSchema.safeParse(options.deliveryScope);
  if (!scope.success) invalid();
  const call = transport(options.rpc ?? rpc);

  return {
    async claimNext(key) {
      if (!smsWorkerKey.safeParse(key).success) invalid();
      const value = await call('ambassadors_sms_worker_claim', {
        p_org: 'northline', p_account: scope.data.accountSid, p_service: scope.data.messagingServiceSid, p_key: key,
      });
      if (value === null) return null;
      return decode(smsWorkerClaimSchema, value);
    },
    async beginSend(claim) {
      const checked = decode(smsWorkerClaimSchema, claim);
      const value = await call('ambassadors_sms_worker_begin', {
        p_org: 'northline', p_id: checked.id, p_revision: checked.revision, p_attempt: checked.attemptId,
        p_account: scope.data.accountSid, p_service: scope.data.messagingServiceSid,
      });
      const result = decode(smsWorkerBeginResultSchema, value);
      if (result.kind === 'observed' && (result.receipt.id !== checked.id || result.receipt.taskId !== checked.taskId)) {
        throw new AppError('INTERNAL_ERROR', 'The observed SMS worker receipt binding is invalid.');
      }
      return result;
    },
    async suppress(claim) {
      const checked = decode(smsWorkerClaimSchema, claim);
      return receipt(await call('ambassadors_sms_worker_suppress', {
        p_org: 'northline', p_id: checked.id, p_revision: checked.revision, p_attempt: checked.attemptId,
      }), checked);
    },
    async settle(claim, result, retryAtMs) {
      const checked = decode(smsWorkerClaimSchema, claim);
      const providerResult = decode(smsWorkerProviderResultSchema, result);
      if (retryAtMs !== null && (!Number.isSafeInteger(retryAtMs) || retryAtMs < 0 || !Number.isFinite(new Date(retryAtMs).getTime()))) invalid();
      return receipt(await call('ambassadors_sms_worker_settle', {
        p_org: 'northline', p_id: checked.id, p_revision: checked.revision, p_attempt: checked.attemptId,
        p_result: providerResult, p_requested_at: retryAtMs === null ? null : new Date(retryAtMs).toISOString(),
      }), checked);
    },
    async reconcileStaleSending(key) {
      if (!smsWorkerKey.safeParse(key).success) invalid();
      return decode(smsWorkerReconcileResultSchema, await call('ambassadors_sms_worker_reconcile', { p_org: 'northline', p_key: key }));
    },
  };
}
