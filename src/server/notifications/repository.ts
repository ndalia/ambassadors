import { z } from 'zod';
import type {
  CustomerSmsConsentReceipt,
  CustomerSmsPreferences,
  CustomerSmsRevocationReceipt,
} from '../../contracts/portal-sms';
import type { Principal } from '../auth';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';
import { smsReceiptSchema, type SmsContact, type SmsOutboxStore, type SmsWebhookStore } from './contracts';
import { phone, twilioStatus, messageSid } from './twilio';

const customer = z.enum(['maya', 'jordan', 'priya']);
const scope = { orgId: z.literal('northline'), customerId: customer };
const contact = z.object({ id: z.uuid(), ...scope, revision: z.number().int().positive().safe(), phone, verified: z.literal(true),
  consentId: z.uuid(), purpose: z.literal('demo_notification'), expiresAtMs: z.number().int().positive().safe(), revoked: z.literal(false), optedOut: z.literal(false) }).strict();
const claim = z.object({ id: z.uuid(), ...scope, taskId: z.uuid(), taskVersion: z.number().int().nonnegative().safe(), contactId: z.uuid(),
  contactRevision: z.number().int().positive().safe(), consentId: z.uuid(), expiresAtMs: z.number().int().positive().safe(),
  revision: z.number().int().positive().safe(), attempt: z.number().int().min(1).max(3), attemptId: z.uuid() }).strict();
const enqueue = claim.omit({ id: true, revision: true, attempt: true, attemptId: true }).extend({ idempotencyKey, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const result = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('accepted'), sid: messageSid, status: twilioStatus }).strict(),
  z.object({ kind: z.literal('retry_safe'), code: z.literal('TWILIO_20429') }).strict(),
  z.object({ kind: z.literal('unknown'), code: z.literal('PROVIDER_RESULT_UNKNOWN') }).strict(),
  z.object({ kind: z.literal('rejected'), code: z.string().regex(/^TWILIO_[0-9]{1,8}$/), optedOut: z.boolean() }).strict(),
]);
const smsPreferencesStatus = z.object({
  asOf: z.string().datetime({ offset: true }),
  canGrant: z.boolean(),
  contact: z.object({
    id: z.uuid(),
    maskedPhone: z.string().regex(/^••••[0-9]{4}$/),
    verifiedUntil: z.string().datetime({ offset: true }),
    optedOut: z.boolean(),
  }).strict().nullable(),
  consent: z.object({
    id: z.uuid(),
    contactId: z.uuid(),
    expiresAt: z.string().datetime({ offset: true }),
    revoked: z.boolean(),
    used: z.boolean(),
  }).strict().nullable(),
  latestReceipt: smsReceiptSchema.nullable(),
}).strict();
const smsGrantInput = z.object({ contactId: z.uuid(), expiresInSeconds: z.number().int().min(60).max(3600), idempotencyKey }).strict();
const smsGrantReceipt = z.object({ id: z.uuid(), contactId: z.uuid(), purpose: z.literal('demo_notification'), expiresAtMs: z.number().int().positive().safe() }).strict();
const smsRevokeInput = z.object({ consentId: z.uuid(), idempotencyKey }).strict();
const smsRevokeReceipt = z.object({ id: z.uuid(), revoked: z.literal(true) }).strict();
const smsEnqueueReplayInput = z.object({ taskId: z.uuid(), idempotencyKey, expectedConsentId: z.uuid().optional() }).strict();
export type SmsRpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;
export type SmsDeliveryScope = { accountSid: string; messagingServiceSid: string };
const smsDeliveryScope = z.object({
  accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/),
  messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/),
}).strict();
function invalid(): never { throw new AppError('INVALID_INPUT', 'Invalid SMS repository input.'); }
function denied(): never { throw new AppError('UNAUTHORIZED', 'The SMS repository scope is unavailable.'); }
function decode<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value); if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The persisted SMS result is invalid.'); return parsed.data;
}
function transport(rpc: SmsRpc): SmsRpc {
  return async (name, args) => { try { return await rpc(name, args); } catch (error) {
    if (error instanceof AppError && ['UNAUTHORIZED', 'INVALID_INPUT', 'CONFLICT', 'NOT_FOUND', 'CONSENT_REQUIRED', 'NOT_CONFIGURED'].includes(error.code)) throw error;
    throw new AppError('INTERNAL_ERROR', 'The SMS database action could not be completed.');
  } };
}

/**
 * Read-only exact replay for a previously persisted admission. It deliberately
 * does not require the current SMS configuration, contact, or consent state.
 */
export function createSmsEnqueueReplayRepository(options: { rpc: SmsRpc }) {
  const call = transport(options.rpc);
  return {
    async lookup(principal: Principal, input: unknown) {
      const now = Date.now();
      if (!Number.isSafeInteger(now) || now < 0 || principal.orgId !== 'northline' || principal.role !== 'customer'
        || principal.actorId !== principal.customerId || !customer.safeParse(principal.customerId).success
        || !Number.isSafeInteger(principal.expiresAt) || principal.expiresAt <= now) denied();
      const parsed = smsEnqueueReplayInput.safeParse(input);
      if (!parsed.success) invalid();
      const value = await call('ambassadors_sms_enqueue_replay', {
        p_org: principal.orgId,
        p_actor: principal.actorId,
        p_task: parsed.data.taskId,
        p_key: parsed.data.idempotencyKey,
        p_expected_consent: parsed.data.expectedConsentId ?? null,
      });
      if (value === null) return null;
      const row = decode(smsReceiptSchema, value);
      if (row.taskId !== parsed.data.taskId) throw new AppError('INTERNAL_ERROR', 'The persisted SMS replay binding is invalid.');
      return row;
    },
  };
}

/** Real RPC mapping. Explicit transport/session; production additionally requires the server notification opt-in. */
export function createSmsRepository(options: { enabled?: boolean; request: Request; now: () => number; rpc: SmsRpc;
  resolvePrincipal(request: Request): Promise<Principal>; assertSameOrigin(request: Request): void; deliveryScope: { accountSid: string; messagingServiceSid: string } }) {
  if (options.enabled !== true || (process.env.NODE_ENV !== 'test' && process.env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true')) return null;
  const delivery = z.object({ accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/), messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/) }).strict().safeParse(options.deliveryScope);
  if (!delivery.success) invalid();
  const call = transport(options.rpc);
  async function actor(role: 'customer' | 'manager', mutation = true) {
    if (mutation) options.assertSameOrigin(options.request);
    const p = await options.resolvePrincipal(options.request); const now = options.now();
    if (!Number.isSafeInteger(now) || now < 0 || p.orgId !== 'northline' || p.role !== role || !Number.isSafeInteger(p.expiresAt) || p.expiresAt <= now
      || (role === 'customer' ? !customer.safeParse(p.customerId).success || p.actorId !== p.customerId : p.actorId !== 'manager_demo')) denied();
    return p;
  }
  async function owned(value: unknown) { const p = await actor('customer'); const item = decode(claim, value); if (item.customerId !== p.customerId) denied(); return { p, item }; }
  function locator(item: z.infer<typeof claim>) { return { p_id: item.id, p_revision: item.revision, p_attempt: item.attemptId }; }
  function receipt(value: unknown, taskId?: string, id?: string) {
    const row = decode(smsReceiptSchema, value); if ((taskId && row.taskId !== taskId) || (id && row.id !== id)) throw new AppError('INTERNAL_ERROR', 'The notification receipt binding is invalid.'); return row;
  }
  const outbox: SmsOutboxStore = {
    async enqueue(input) {
      const p = await actor('customer'); const parsed = enqueue.safeParse(input); if (!parsed.success) invalid();
      if (parsed.data.customerId !== p.customerId) denied();
      const { orgId: _org, customerId: _customer, ...payload } = parsed.data;
      return receipt(await call('ambassadors_sms_enqueue', { p_org: p.orgId, p_actor: p.actorId, p_payload: payload }), input.taskId);
    },
    async claim(principal, id, key, _nowMs) {
      const p = await actor('customer'); if (principal.orgId !== p.orgId || principal.actorId !== p.actorId || principal.customerId !== p.customerId || principal.role !== p.role) denied();
      if (!z.uuid().safeParse(id).success || !idempotencyKey.safeParse(key).success) invalid();
      const value = await call('ambassadors_sms_claim', { p_org: p.orgId, p_actor: p.actorId, p_id: id, p_key: key });
      if (value === null) return null; const item = decode(claim, value); if (item.id !== id || item.customerId !== p.customerId) denied(); return item;
    },
    async beginSend(input, _nowMs) {
      const { p, item } = await owned(input); return decode(z.boolean(), await call('ambassadors_sms_begin_send', { p_org: p.orgId, p_actor: p.actorId, ...locator(item) }));
    },
    async suppress(input, reason) {
      if (reason !== 'CONSENT_OR_TASK_CHANGED') invalid(); const { p, item } = await owned(input);
      return receipt(await call('ambassadors_sms_suppress', { p_org: p.orgId, p_actor: p.actorId, ...locator(item) }), item.taskId, item.id);
    },
    async settle(input, response, retryAtMs) {
      const { p, item } = await owned(input); const parsed = result.safeParse(response); if (!parsed.success) invalid();
      if (retryAtMs !== null && (!Number.isSafeInteger(retryAtMs) || retryAtMs < 0 || !Number.isFinite(new Date(retryAtMs).getTime()))) invalid();
      return receipt(await call('ambassadors_sms_settle', { p_org: p.orgId, p_actor: p.actorId, ...locator(item), p_result: parsed.data,
        p_requested_at: retryAtMs === null ? null : new Date(retryAtMs).toISOString() }), item.taskId, item.id);
    },
  };
  return {
    outbox,
    async loadSmsContact(principal: Principal): Promise<SmsContact | null> {
      const p = await actor('customer', false); if (principal.actorId !== p.actorId || principal.customerId !== p.customerId || principal.orgId !== p.orgId || principal.role !== 'customer') denied();
      const value = await call('ambassadors_sms_load_contact', { p_org: p.orgId, p_actor: p.actorId, p_account: delivery.data.accountSid, p_service: delivery.data.messagingServiceSid });
      if (value === null) return null; const row = decode(contact, value); if (row.customerId !== p.customerId || row.expiresAtMs <= options.now()) denied(); return row;
    },
    async registerVerifiedContact(input: unknown) {
      const p = await actor('manager'); const parsed = z.object({ customerId: customer, phone, accountSid: z.literal(delivery.data.accountSid),
        messagingServiceSid: z.literal(delivery.data.messagingServiceSid), evidenceId: z.uuid(), verifiedUntilMs: z.number().int().positive().safe(), idempotencyKey }).strict().safeParse(input);
      if (!parsed.success || !Number.isFinite(new Date(parsed.data.verifiedUntilMs).getTime())) invalid(); const i = parsed.data;
      const value = await call('ambassadors_sms_register_contact', { p_org: p.orgId, p_actor: p.actorId, p_customer: i.customerId, p_phone: i.phone,
        p_account: i.accountSid, p_service: i.messagingServiceSid, p_evidence: i.evidenceId, p_verified_until: new Date(i.verifiedUntilMs).toISOString(), p_key: i.idempotencyKey });
      return decode(z.object({ id: z.uuid(), customerId: z.literal(i.customerId), verifiedUntil: z.string().datetime({ offset: true }) }).strict(), value);
    },
    async grantConsent(input: unknown) {
      const p = await actor('customer'); const parsed = z.object({ contactId: z.uuid(), expiresInSeconds: z.number().int().min(60).max(3600), idempotencyKey }).strict().safeParse(input);
      if (!parsed.success) invalid(); const i = parsed.data;
      return decode(z.object({ id: z.uuid(), contactId: z.literal(i.contactId), purpose: z.literal('demo_notification'), expiresAtMs: z.number().int().positive().safe() }).strict(),
        await call('ambassadors_sms_grant_consent', { p_org: p.orgId, p_actor: p.actorId, p_contact: i.contactId, p_seconds: i.expiresInSeconds, p_key: i.idempotencyKey }));
    },
    async revokeConsent(input: unknown) {
      const p = await actor('customer'); const parsed = z.object({ consentId: z.uuid(), idempotencyKey }).strict().safeParse(input); if (!parsed.success) invalid();
      return decode(z.object({ id: z.literal(parsed.data.consentId), revoked: z.literal(true) }).strict(),
        await call('ambassadors_sms_revoke_consent', { p_org: p.orgId, p_actor: p.actorId, p_consent: parsed.data.consentId, p_key: parsed.data.idempotencyKey }));
    },
    async getReceipt(id: string) {
      const p = await actor('customer', false); if (!z.uuid().safeParse(id).success) invalid();
      return receipt(await call('ambassadors_sms_get_receipt', { p_org: p.orgId, p_actor: p.actorId, p_id: id }), undefined, id);
    },
    async scrubExpired(input: unknown) {
      const p = await actor('manager'); const parsed = z.object({ limit: z.number().int().min(1).max(100), idempotencyKey }).strict().safeParse(input); if (!parsed.success) invalid();
      return decode(z.object({ contactsScrubbed: z.number().int().nonnegative(), callbacksPurged: z.number().int().nonnegative(), providerIdsScrubbed: z.number().int().nonnegative() }).strict(),
        await call('ambassadors_sms_scrub_expired', { p_org: p.orgId, p_actor: p.actorId, p_key: parsed.data.idempotencyKey, p_limit: parsed.data.limit }));
    },
  };
}

/** Customer-owned preference/consent reads and mutations. This composition never selects a provider. */
export function createSmsCustomerControls(options: { enabled?: boolean; now: () => number; rpc: SmsRpc; principal: Principal; deliveryScope?: SmsDeliveryScope | null }) {
  if (options.enabled !== true) return null;
  const call = transport(options.rpc);
  const scoped = options.deliveryScope === undefined || options.deliveryScope === null
    ? null
    : smsDeliveryScope.safeParse(options.deliveryScope).success
      ? options.deliveryScope
      : invalid();
  function actor(): Principal & { customerId: z.infer<typeof customer> } {
    const p = options.principal;
    const now = options.now();
    if (!Number.isSafeInteger(now) || now < 0 || !p || p.orgId !== 'northline' || p.role !== 'customer'
      || !customer.safeParse(p.customerId).success || p.actorId !== p.customerId
      || !Number.isSafeInteger(p.expiresAt) || p.expiresAt <= now) denied();
    return p as Principal & { customerId: z.infer<typeof customer> };
  }
  return {
    async getPreferences(): Promise<Omit<CustomerSmsPreferences, 'configuration'>> {
      const p = actor();
      const args = { p_org: p.orgId, p_actor: p.actorId };
      return decode(smsPreferencesStatus, await call(scoped ? 'ambassadors_sms_preferences_scoped' : 'ambassadors_sms_preferences', scoped
        ? { ...args, p_account: scoped.accountSid, p_service: scoped.messagingServiceSid }
        : args));
    },
    async grantConsent(input: unknown): Promise<CustomerSmsConsentReceipt> {
      const p = actor();
      const parsed = smsGrantInput.safeParse(input);
      if (!parsed.success) invalid();
      const i = parsed.data;
      if (scoped) {
        const status = decode(smsPreferencesStatus, await call('ambassadors_sms_preferences_scoped', {
          p_org: p.orgId, p_actor: p.actorId, p_account: scoped.accountSid, p_service: scoped.messagingServiceSid,
        }));
        if (!status.canGrant || status.contact?.id !== i.contactId) {
          throw new AppError('CONSENT_REQUIRED', 'The verified SMS contact is unavailable.');
        }
      }
      return decode(smsGrantReceipt.extend({ contactId: z.literal(i.contactId) }), await call('ambassadors_sms_grant_consent', {
        p_org: p.orgId, p_actor: p.actorId, p_contact: i.contactId, p_seconds: i.expiresInSeconds, p_key: i.idempotencyKey,
      }));
    },
    async revokeConsent(input: unknown): Promise<CustomerSmsRevocationReceipt> {
      const p = actor();
      const parsed = smsRevokeInput.safeParse(input);
      if (!parsed.success) invalid();
      const i = parsed.data;
      return decode(smsRevokeReceipt.extend({ id: z.literal(i.consentId) }), await call('ambassadors_sms_revoke_consent', {
        p_org: p.orgId, p_actor: p.actorId, p_consent: i.consentId, p_key: i.idempotencyKey,
      }));
    },
    async getReceipt(id: string): Promise<CustomerSmsPreferences['latestReceipt']> {
      const p = actor();
      if (!z.uuid().safeParse(id).success) invalid();
      return decode(smsReceiptSchema, await call('ambassadors_sms_get_receipt', { p_org: p.orgId, p_actor: p.actorId, p_id: id }));
    },
  };
}

/** Supply only to the signature-verified webhook processor, never a first-party request body. */
export function createSmsWebhookRepository(options: { enabled?: boolean; allowProduction?: boolean; rpc: SmsRpc; accountSid: string; messagingServiceSid: string }): SmsWebhookStore | null {
  if (options.enabled !== true || (process.env.NODE_ENV !== 'test' && options.allowProduction !== true)) return null;
  if (!/^AC[0-9a-fA-F]{32}$/.test(options.accountSid) || !/^MG[0-9a-fA-F]{32}$/.test(options.messagingServiceSid)) invalid();
  const call = transport(options.rpc);
  return {
    async applyStatus(event) {
      const parsed = z.object({ orgId: z.literal('northline'), notificationId: z.uuid(), attemptId: z.uuid(), accountSid: z.literal(options.accountSid),
        messageSid, status: twilioStatus, errorCode: z.string().regex(/^[0-9]{1,8}$/).nullable(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict().safeParse(event);
      if (!parsed.success) denied(); const i = parsed.data;
      await call('ambassadors_sms_apply_status', { p_org: i.orgId, p_id: i.notificationId, p_attempt: i.attemptId, p_account: i.accountSid, p_service: options.messagingServiceSid, p_sid: i.messageSid, p_status: i.status, p_error: i.errorCode });
    },
    async suppressContact(input) {
      const parsed = z.object({ orgId: z.literal('northline'), accountSid: z.literal(options.accountSid), messagingServiceSid: z.literal(options.messagingServiceSid), from: phone, inboundSid: messageSid }).strict().safeParse(input);
      if (!parsed.success) denied(); const i = parsed.data;
      await call('ambassadors_sms_opt_out', { p_org: i.orgId, p_account: i.accountSid, p_service: i.messagingServiceSid, p_phone: i.from, p_inbound_sid: i.inboundSid });
    },
  };
}
