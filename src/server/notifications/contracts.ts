import { z } from 'zod';
import type { Principal } from '../auth';
import { idempotencyKey } from '../validation';
import type { getCustomer } from '../repositories/reads';
import type { getTask } from '../agents/customer-agent';
import type { ProviderResult, TwilioStatus } from './twilio';

export const enqueueSmsInput = z.object({ taskId: z.uuid(), idempotencyKey, expectedConsentId: z.uuid().optional() }).strict();
export const smsReceiptSchema = z.object({ id: z.uuid(), taskId: z.uuid(), channel: z.literal('sms'),
  state: z.enum(['ready', 'claimed', 'sending', 'retry', 'accepted', 'delivered', 'failed', 'suppressed', 'unknown', 'delivery_conflict']) }).strict();
export type SmsReceipt = z.infer<typeof smsReceiptSchema>;
export type SmsContact = {
  id: string; orgId: 'northline'; customerId: string; revision: number; phone: string; verified: boolean;
  consentId: string; purpose: 'demo_notification'; expiresAtMs: number; revoked: boolean; optedOut: boolean;
};
export type SmsClaim = {
  id: string; orgId: 'northline'; customerId: string; taskId: string; taskVersion: number;
  contactId: string; contactRevision: number; consentId: string; expiresAtMs: number;
  revision: number; attempt: number; attemptId: string;
};
export type SmsEnqueue = Omit<SmsClaim, 'id' | 'revision' | 'attempt' | 'attemptId'> & { idempotencyKey: string; fingerprint: string };
/** Persistence contracts for the separately proposed private-schema RPCs. No schema is applied and no in-memory production fallback exists.
 * Every method must append redacted trace evidence atomically with its CAS/receipt.
 */
export type SmsOutboxStore = {
  enqueue(input: SmsEnqueue): Promise<SmsReceipt>; // Unique org/customer/key; exact replay, changed fingerprint CONFLICT.
  claim(principal: Principal, id: string, idempotencyKey: string, nowMs: number): Promise<SmsClaim | null>; // One winner; due, TTL, <=3 attempts; never reclaim sending/unknown.
  beginSend(claim: SmsClaim, nowMs: number): Promise<boolean>; // CAS + live base/SMS consent/contact/task version under locks; persist sending BEFORE HTTP.
  suppress(claim: SmsClaim, reason: 'CONSENT_OR_TASK_CHANGED'): Promise<SmsReceipt>;
  settle(claim: SmsClaim, result: ProviderResult, retryAtMs: number | null): Promise<SmsReceipt>; // CAS; no automatic retry after ambiguous send; 21610 suppresses contact.
};
export type SmsServerPorts = {
  resolvePrincipal(request: Request): Promise<Principal>;
  assertSameOrigin(request: Request): void;
  getCustomer: typeof getCustomer;
  getTask: typeof getTask;
  loadSmsContact(principal: Principal): Promise<SmsContact | null>;
};
export type StatusEvent = {
  orgId: 'northline'; notificationId: string; attemptId: string; accountSid: string; messageSid: string; status: TwilioStatus;
  errorCode: string | null; fingerprint: string;
};
export type SmsWebhookStore = {
  // Bind org/attempt/account/SID to one durable send; attach early callbacks only to that sending/unknown attempt.
  // Deduplicate fingerprint; apply reduceTwilioStatus under lock; retain conflict evidence; no business completion.
  applyStatus(event: StatusEvent): Promise<void>;
  // Atomic account/service/phone match + incoming message-SID dedupe; revoke SMS consent and suppress unsent rows.
  // START never renews application consent. Never persist the raw inbound body/phone in event logs.
  suppressContact(input: { orgId: 'northline'; accountSid: string; messagingServiceSid: string; from: string; inboundSid: string }): Promise<void>;
};
