import { z } from 'zod';
import { idempotencyKey } from '../validation';
import { smsReceiptSchema, type SmsClaim, type SmsReceipt } from './contracts';
import { phone, type ProviderResult, twilioStatus } from './twilio';

const customer = z.enum(['maya', 'jordan', 'priya']);

export const smsWorkerKey = idempotencyKey;
export const smsWorkerRunInput = z.object({ key: smsWorkerKey }).strict();

/** The only persisted work selector returned by the worker claim RPC. */
export const smsWorkerClaimSchema = z.object({
  id: z.uuid(),
  orgId: z.literal('northline'),
  customerId: customer,
  taskId: z.uuid(),
  taskVersion: z.number().int().nonnegative().safe(),
  contactId: z.uuid(),
  contactRevision: z.number().int().positive().safe(),
  consentId: z.uuid(),
  expiresAtMs: z.number().int().positive().safe(),
  revision: z.number().int().positive().safe(),
  attempt: z.number().int().min(1).max(3),
  attemptId: z.uuid(),
}).strict();

export const smsWorkerProviderResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('accepted'), sid: z.string().regex(/^SM[a-fA-F0-9]{32}$/), status: twilioStatus }).strict(),
  z.object({ kind: z.literal('retry_safe'), code: z.literal('TWILIO_20429') }).strict(),
  z.object({ kind: z.literal('rejected'), code: z.string().regex(/^TWILIO_[0-9]{1,8}$/), optedOut: z.boolean() }).strict()
    .refine(result => result.optedOut === (result.code === 'TWILIO_21610'), { message: 'The opt-out disposition must match the Twilio rejection code.' }),
  z.object({ kind: z.literal('unknown'), code: z.literal('PROVIDER_RESULT_UNKNOWN') }).strict(),
]);

export const smsWorkerBeginResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('send'), phone }).strict(),
  z.object({ kind: z.literal('observed'), receipt: smsReceiptSchema }).strict(),
]);

export const smsWorkerReconcileResultSchema = z.object({ markedUnknown: z.union([z.literal(0), z.literal(1)]) }).strict();

export type SmsWorkerClaim = z.infer<typeof smsWorkerClaimSchema> & SmsClaim;
export type SmsWorkerProvider = {
  assertCustomSmsCapability(): Promise<void>;
  send(input: { to: string; body: string; notificationId: string; attemptId: string; validitySeconds: number }): Promise<ProviderResult>;
};
export type SmsWorkerBeginResult = z.infer<typeof smsWorkerBeginResultSchema>;
export type SmsWorkerStore = {
  claimNext(key: string): Promise<SmsWorkerClaim | null>;
  beginSend(claim: SmsWorkerClaim): Promise<SmsWorkerBeginResult>;
  suppress(claim: SmsWorkerClaim): Promise<SmsReceipt>;
  settle(claim: SmsWorkerClaim, result: ProviderResult, retryAtMs: number | null): Promise<SmsReceipt>;
  reconcileStaleSending(key: string): Promise<{ markedUnknown: 0 | 1 }>;
};
export type SmsWorkerRunResult = {
  idle: boolean;
  processed: boolean;
  receipt: SmsReceipt | null;
};

export type SmsWorkerProviderResult = z.infer<typeof smsWorkerProviderResultSchema>;
