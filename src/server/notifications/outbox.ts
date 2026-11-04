import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../auth';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';
import { enqueueSmsInput, smsReceiptSchema, type SmsClaim, type SmsContact, type SmsOutboxStore, type SmsReceipt, type SmsServerPorts } from './contracts';
import { httpsOrigin, phone, type ProviderResult } from './twilio';

const customer = z.enum(['maya', 'jordan', 'priya']);
const contactSchema = z.object({ id: z.uuid(), orgId: z.literal('northline'), customerId: customer, revision: z.number().int().positive().safe(),
  phone, verified: z.literal(true), consentId: z.uuid(), purpose: z.literal('demo_notification'), expiresAtMs: z.number().int().positive().safe(),
  revoked: z.literal(false), optedOut: z.literal(false) }).strict();
const claimSchema = z.object({ id: z.uuid(), orgId: z.literal('northline'), customerId: customer, taskId: z.uuid(),
  taskVersion: z.number().int().nonnegative().safe(), contactId: z.uuid(), contactRevision: z.number().int().positive().safe(),
  consentId: z.uuid(), expiresAtMs: z.number().int().positive().safe(), revision: z.number().int().positive().safe(),
  attempt: z.number().int().min(1).max(3), attemptId: z.uuid() }).strict();
const dispatchInput = z.object({ notificationId: z.uuid(), idempotencyKey }).strict();
const names = { maya: 'Maya', jordan: 'Jordan', priya: 'Priya' };
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** The fixed demo copy/link shared by the customer dispatcher and the internal worker. */
export function formatDemoSmsMessage(appOrigin: string, customerId: keyof typeof names, taskId: string): string {
  const origin = httpsOrigin(appOrigin);
  const link = new URL(`/shop/${customerId}`, origin);
  link.searchParams.set('taskId', taskId);
  return `Dew Edit demo: ${names[customerId]}, review your task: ${link.href} Reply STOP to opt out.`;
}

/** Explicit server composition or test opt-in. No store fallback, SDK, credential, timer or registration default. */
export function createSmsOutbox(options: { enabled?: boolean; now: () => number; appOrigin: string;
  ports: SmsServerPorts; store: SmsOutboxStore;
  provider: { assertCustomSmsCapability(): Promise<void>; send(input: { to: string; body: string; notificationId: string; attemptId: string; validitySeconds: number }): Promise<ProviderResult> };
}) {
  if (options.enabled !== true || (process.env.NODE_ENV !== 'test' && process.env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true')) return null;
  const origin = httpsOrigin(options.appOrigin); const { ports, store } = options;
  const now = () => { const value = options.now(); if (!Number.isSafeInteger(value) || value < 0) throw new AppError('INVALID_INPUT', 'Invalid notification clock.'); return value; };
  async function owner(request: Request): Promise<Principal & { customerId: keyof typeof names }> {
    ports.assertSameOrigin(request); const principal = await ports.resolvePrincipal(request);
    if (principal.role !== 'customer' || principal.orgId !== 'northline' || principal.actorId !== principal.customerId
      || !customer.safeParse(principal.customerId).success || !Number.isSafeInteger(principal.expiresAt) || principal.expiresAt <= now()) {
      throw new AppError('UNAUTHORIZED', 'A current customer session is required.');
    }
    return principal as Principal & { customerId: keyof typeof names };
  }
  async function context(principal: Principal, taskId: string, expectedConsentId?: string) {
    const profile = await ports.getCustomer(principal.customerId!);
    if (!profile?.consented || profile.id !== principal.customerId) throw new AppError('CONSENT_REQUIRED', 'Current profile consent is required.');
    const task = await ports.getTask(principal, taskId);
    if (task.id !== taskId || task.customerId !== principal.customerId || task.kind !== 'prepare_recommendations' || task.stale
      || !['queued', 'running', 'input_required'].includes(task.state) || !Number.isSafeInteger(task.version) || task.version < 0) throw new AppError('CONFLICT', 'The notification task changed.');
    const parsed = contactSchema.safeParse(await ports.loadSmsContact(principal));
    if (!parsed.success || parsed.data.customerId !== principal.customerId || parsed.data.expiresAtMs <= now()) {
      throw new AppError('CONSENT_REQUIRED', 'An explicitly confirmed, current SMS contact and consent are required.');
    }
    if (expectedConsentId !== undefined && parsed.data.consentId !== expectedConsentId) {
      throw new AppError('CONFLICT', 'The SMS consent changed; refresh before admitting this notification.');
    }
    return { task, contact: parsed.data };
  }
  function receipt(value: unknown, taskId: string, notificationId?: string): SmsReceipt {
    const parsed = smsReceiptSchema.safeParse(value);
    if (!parsed.success || parsed.data.taskId !== taskId || (notificationId && parsed.data.id !== notificationId)) throw new AppError('INTERNAL_ERROR', 'A persisted notification receipt is unavailable.');
    return parsed.data;
  }
  function matches(claim: SmsClaim, contact: SmsContact, version: number) {
    return claim.taskVersion === version && claim.contactId === contact.id && claim.contactRevision === contact.revision && claim.consentId === contact.consentId;
  }
  return {
    async enqueue(request: Request, input: unknown): Promise<SmsReceipt> {
      const principal = await owner(request); const parsed = enqueueSmsInput.safeParse(input);
      if (!parsed.success) throw new AppError('INVALID_INPUT', 'A task and idempotency key are required.');
      const current = await context(principal, parsed.data.taskId, parsed.data.expectedConsentId); const after = await owner(request);
      if (after.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The customer session changed.');
      const binding = { orgId: 'northline' as const, customerId: principal.customerId, taskId: current.task.id, taskVersion: current.task.version,
        contactId: current.contact.id, contactRevision: current.contact.revision, consentId: current.contact.consentId };
      return receipt(await store.enqueue({ ...binding, expiresAtMs: Math.min(now() + 300_000, principal.expiresAt, current.contact.expiresAtMs),
        idempotencyKey: parsed.data.idempotencyKey, fingerprint: fingerprint(binding) }), current.task.id);
    },
    async dispatch(request: Request, input: unknown): Promise<SmsReceipt> {
      const principal = await owner(request); const parsed = dispatchInput.safeParse(input);
      if (!parsed.success) throw new AppError('INVALID_INPUT', 'A notification and idempotency key are required.');
      if (typeof options.provider.assertCustomSmsCapability !== 'function') throw new AppError('NOT_CONFIGURED', 'Custom-link SMS capability verification is required.');
      await options.provider.assertCustomSmsCapability(); // No claim or send if trial/unknown/unsupported.
      const raw = await store.claim(principal, parsed.data.notificationId, parsed.data.idempotencyKey, now());
      if (!raw) throw new AppError('CONFLICT', 'This notification is not eligible for a new send attempt.');
      const checked = claimSchema.safeParse(raw);
      if (!checked.success || checked.data.id !== parsed.data.notificationId || checked.data.customerId !== principal.customerId) {
        throw new AppError('UNAUTHORIZED', 'The notification claim is outside the customer scope.');
      }
      const claim = checked.data; let current;
      try {
        current = await context(principal, claim.taskId);
        if (!matches(claim, current.contact, current.task.version) || claim.expiresAtMs <= now() + 6_000) throw new AppError('CONFLICT', 'The notification context changed.');
      } catch (error) {
        const after = await owner(request); if (after.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The customer session changed.');
        if (!(error instanceof AppError) || !['CONSENT_REQUIRED', 'CONFLICT', 'UNAUTHORIZED', 'NOT_FOUND'].includes(error.code)) throw error;
        return receipt(await store.suppress(claim, 'CONSENT_OR_TASK_CHANGED'), claim.taskId, claim.id);
      }
      const after = await owner(request);
      if (after.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The customer session changed.');
      if (!await store.beginSend(claim, now())) throw new AppError('CONFLICT', 'Current send authorization or claim changed.');
      const sendOwner = await owner(request);
      if (sendOwner.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The customer session changed.');
      const body = formatDemoSmsMessage(origin, principal.customerId, claim.taskId);
      // No phone, body, auth, private memory or link parameters are logged. SDK ambiguity must not trigger a second send.
      let result: ProviderResult;
      try { result = await options.provider.send({ to: current.contact.phone, body, notificationId: claim.id, attemptId: claim.attemptId,
        validitySeconds: Math.min(300, Math.floor((claim.expiresAtMs - now()) / 1000)) }); }
      catch { result = { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' }; }
      const retryAt = result.kind === 'retry_safe' && claim.attempt < 3 ? now() + 1000 * 2 ** (claim.attempt - 1) : null;
      return receipt(await store.settle(claim, result, retryAt !== null && retryAt < claim.expiresAtMs ? retryAt : null), claim.taskId, claim.id);
    },
  };
}
