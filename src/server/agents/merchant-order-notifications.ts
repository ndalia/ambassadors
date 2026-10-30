import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../auth';
import { ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { merchantOrderFactSchema, merchantOrderNotificationSchema } from '../integrations/zapier-order-events';
import { merchantShipmentDelaySchema } from '../integrations/zapier-shipment-delay-events';
import { getCustomer } from '../repositories/reads';
import * as agents from './customer-agent';
import { generateTaskReasoning, getOptionalTaskReasoning } from './task-reasoning';
import { createLocalOutreachTelegramService } from '../notifications/local-outreach-telegram';
import { resolveTelegramContact } from '../notifications/telegram-contacts';

const claimSchema = z.object({ notification: merchantOrderNotificationSchema, purchase: merchantOrderFactSchema, delay: merchantShipmentDelaySchema.nullish(), owner: z.uuid(), fence: z.number().int().positive().safe(), leaseExpiresAt: z.string().nullable(),
  contactId: z.uuid(), contactRevision: z.number().int().positive(), contactPurpose: z.enum(['transactional', 'transactional_and_proactive']), botDigest: z.string().regex(/^[a-f0-9]{64}$/),
  taskKey: z.string().min(1), reasoningKey: z.string().min(1), deliveryKey: z.string().min(1),
  checkpoint: z.object({ taskId: z.uuid().optional(), taskVersion: z.number().int().nonnegative().optional(), reasoningReceiptId: z.uuid().optional(), deliveryReceiptId: z.uuid().optional(),
    requiredProductIds: z.array(z.string()).max(3).optional(), modelStarted: z.boolean().optional(), deliveryStarted: z.boolean().optional() }).strict() });
type Claim = z.infer<typeof claimSchema>;
class Stopped extends Error {}
function parseClaim(value: unknown): Claim {
  const parsed = claimSchema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The merchant notification claim could not be verified.');
  const claim = parsed.data; const delay = claim.delay;
  if (claim.notification.workflowId === 'shipment_delay_update' ? !delay || delay.id !== claim.notification.sourceDelayId
    || delay.purchaseFactId !== claim.purchase.id || delay.customerId !== claim.notification.customerId
    || delay.externalOrderId !== claim.purchase.externalOrderId || delay.productName !== claim.purchase.productName
    || delay.notificationId !== claim.notification.id || Date.parse(delay.occurredAt) < Date.parse(claim.purchase.occurredAt)
    : delay != null) throw new AppError('INTERNAL_ERROR', 'The merchant shipment-delay claim binding is invalid.');
  return claim;
}
async function sendConfirmation(token: string, chatId: string, text: string): Promise<{ status: 'accepted' | 'failed' | 'unknown'; messageId: string | null; errorCode: string | null }> {
  const unknown = { status: 'unknown' as const, messageId: null, errorCode: 'PROVIDER_OUTCOME_UNKNOWN' };
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }), signal: AbortSignal.timeout(10_000) });
    const body: unknown = await response.json();
    if (!response.ok) return response.status >= 400 && response.status < 500 && response.status !== 408 ? { status: 'failed', messageId: null, errorCode: 'PROVIDER_REJECTED' } : unknown;
    const result = z.object({ ok: z.literal(true), result: z.object({ message_id: z.number().int().positive().safe(), chat: z.object({ id: z.union([z.number().int().safe(), z.string()]) }) }) }).safeParse(body);
    return result.success && String(result.data.result.chat.id) === chatId ? { status: 'accepted', messageId: String(result.data.result.message_id), errorCode: null } : unknown;
  } catch { return unknown; }
}
export async function processNextMerchantOrderNotification(lane?: 'transactional' | 'recommendation'): Promise<{ processed: boolean; state?: string }> {
  if (lane !== undefined && lane !== 'transactional' && lane !== 'recommendation') throw new AppError('INVALID_INPUT', 'The merchant workflow lane is invalid.');
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED !== 'true') throw new AppError('NOT_CONFIGURED', 'The local workflow worker is disabled.');
  const origin = process.env.AMBASSADORS_APP_ORIGIN!;
  const url = new URL(origin);
  const request = new Request(`${origin}/api/v1/workflow-jobs`, { method: 'POST', headers: { host: url.host, origin } });
  const configured = createLocalOutreachTelegramService().getStatus(request);
  if (!configured.enabled || !configured.configured || !process.env.TELEGRAM_BOT_TOKEN?.trim()) throw new AppError('NOT_CONFIGURED', 'Telegram transport is not configured.');
  const owner = randomUUID();
  const raw = await rpc<unknown>(lane === undefined ? 'ambassadors_local_merchant_order_claim' : 'ambassadors_local_merchant_order_claim_lane',
    { p_owner: owner, p_lease_seconds: 120, ...(lane === undefined ? {} : { p_lane: lane }) });
  if (!raw) return { processed: false };
  let claim = parseClaim(raw);
  const classification = ['purchase_confirmation', 'shipment_delay_update'].includes(claim.notification.workflowId) ? 'transactional'
    : claim.notification.workflowId === 'personalized_followup' ? 'recommendation' : null;
  if (classification === null || lane !== undefined && classification !== lane) throw new AppError('INTERNAL_ERROR', 'The claimed merchant workflow does not match the requested lane.');
  const initial = claim;
  if (claim.owner !== owner || claim.purchase.id !== claim.notification.purchaseFactId || claim.purchase.customerId !== claim.notification.customerId) throw new AppError('INTERNAL_ERROR', 'The merchant notification binding is invalid.');
  const binding = { p_id: claim.notification.id, p_owner: owner, p_fence: claim.fence };
  const accept = (value: unknown) => {
    const next = parseClaim(value);
    if (next.owner !== owner || next.fence !== binding.p_fence || next.notification.id !== binding.p_id || next.notification.customerId !== initial.notification.customerId
      || next.notification.purchaseFactId !== initial.notification.purchaseFactId || next.notification.workflowId !== initial.notification.workflowId
      || next.notification.sourceDelayId !== initial.notification.sourceDelayId || JSON.stringify(next.delay ?? null) !== JSON.stringify(initial.delay ?? null)
      || JSON.stringify(next.purchase) !== JSON.stringify(initial.purchase) || next.contactId !== initial.contactId || next.contactRevision !== initial.contactRevision
      || next.contactPurpose !== initial.contactPurpose || next.botDigest !== initial.botDigest || next.taskKey !== initial.taskKey || next.reasoningKey !== initial.reasoningKey || next.deliveryKey !== initial.deliveryKey) throw new AppError('INTERNAL_ERROR', 'The merchant notification lease binding changed.');
    claim = next; if (claim.notification.state !== 'running') throw new Stopped();
  };
  const guard = async () => accept(await rpc('ambassadors_local_merchant_order_guard', binding));
  const checkpoint = async (data: Record<string, unknown>) => accept(await rpc('ambassadors_local_merchant_order_checkpoint', { ...binding, p_checkpoint: data }));
  const finish = (state: 'accepted' | 'needs_attention' | 'failed', reason: string | null) => rpc<{ state: string }>('ambassadors_local_merchant_order_finish', { ...binding, p_state: state, p_reason: reason });
  const transportToken = () => {
    const status = createLocalOutreachTelegramService().getStatus(request);
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!status.enabled || !status.configured || !token || createHash('sha256').update(token).digest('hex') !== claim.botDigest) throw new AppError('CONFLICT', 'The Telegram transport changed.');
    if (claim.notification.workflowId === 'shipment_delay_update' && (process.env.AMBASSADORS_AUTH_MODE !== 'local'
      || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED !== 'true')) throw new AppError('CONFLICT', 'The shipment-delay worker was disabled.');
    return token;
  };
  const contactCurrent = async (intent: 'transactional' | 'proactive') => {
    await guard();
    const contact = await resolveTelegramContact(claim.notification.customerId, intent, { contactId: claim.contactId, revision: claim.contactRevision });
    const token = transportToken();
    if (!contact || contact.id !== claim.contactId || contact.revision !== claim.contactRevision || contact.purpose !== claim.contactPurpose || contact.botDigest !== claim.botDigest) throw new AppError('CONSENT_REQUIRED', 'The Telegram contact changed.');
    return { token, contact };
  };
  try {
    await guard();
    const principal: Principal = { actorId: claim.notification.customerId, customerId: claim.notification.customerId, role: 'customer', orgId: ORG_ID, expiresAt: Date.now() + 3600000 };
    if (claim.notification.workflowId === 'purchase_confirmation' || claim.notification.workflowId === 'shipment_delay_update') {
      const delay = claim.notification.workflowId === 'shipment_delay_update' ? claim.delay! : null;
      const requireDeadline = () => {
        if (delay && Date.parse(delay.expiresAt) <= Date.now()) throw new AppError('CONFLICT', 'The shipment-delay notification deadline has passed.');
      };
      requireDeadline();
      const customer = await getCustomer(principal.customerId!);
      if (!customer?.consented) throw new AppError('CONSENT_REQUIRED', 'Customer consent is required.');
      const first = await contactCurrent('transactional');
      const reservation = await rpc<unknown>('ambassadors_local_merchant_order_confirmation_reserve', binding);
      const parsedReservation = z.object({ reservationId: z.uuid().nullable(), newlyReserved: z.boolean() }).passthrough().safeParse(reservation);
      if (!parsedReservation.success) throw new AppError('INTERNAL_ERROR', 'The confirmation reservation could not be verified.');
      accept(reservation);
      if (!parsedReservation.data.newlyReserved) return { processed: true, state: (await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN')).state };
      if (!parsedReservation.data.reservationId) throw new AppError('INTERNAL_ERROR', 'The confirmation reservation could not be verified.');
      const current = await contactCurrent('transactional');
      if (first.contact.chatId !== current.contact.chatId || first.token !== current.token) throw new AppError('CONFLICT', 'The Telegram contact changed.');
      await guard();
      if (transportToken() !== current.token) throw new AppError('CONFLICT', 'The Telegram transport changed.');
      requireDeadline();
      const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(claim.purchase.paidTotalCents / 100);
      const text = delay
        ? `Hi ${customer.name.split(' ')[0]}, the shipment for order ${claim.purchase.externalOrderId} (${claim.purchase.quantity} × ${claim.purchase.productName}) has been reported as delayed. We’re sorry for the delay.`
        : `Hi ${customer.name.split(' ')[0]}, order ${claim.purchase.externalOrderId} is confirmed: ${claim.purchase.quantity} × ${claim.purchase.productName}. Total ${amount}.`;
      const outcome = await sendConfirmation(current.token, current.contact.chatId, text);
      const settled = await rpc<unknown>('ambassadors_local_merchant_order_confirmation_settle', { ...binding, p_reservation: parsedReservation.data.reservationId,
        p_status: outcome.status, p_message_id: outcome.messageId, p_error_code: outcome.errorCode });
      const result = merchantOrderNotificationSchema.safeParse(settled);
      if (!result.success || result.data.id !== binding.p_id || result.data.customerId !== initial.notification.customerId
        || result.data.purchaseFactId !== initial.notification.purchaseFactId || result.data.workflowId !== initial.notification.workflowId
        || result.data.sourceDelayId !== initial.notification.sourceDelayId) throw new AppError('INTERNAL_ERROR', 'The transactional message result could not be verified.');
      return { processed: true, state: (await finish(outcome.status === 'accepted' ? 'accepted' : 'needs_attention', outcome.status === 'accepted' ? null : outcome.errorCode)).state };
    }
    if (claim.notification.workflowId !== 'personalized_followup') throw new AppError('INVALID_INPUT', 'This merchant workflow kind is unsupported.');
    const expected = { contactId: claim.contactId, revision: claim.contactRevision };
    let task = claim.checkpoint.taskId ? await agents.getTask(principal, claim.checkpoint.taskId) : await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: claim.taskKey });
    for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) { await guard(); task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${claim.taskKey}-advance-${task.version}` }); }
    if (task.state !== 'input_required' || task.stale || task.checkpoint?.step !== 'proposals_ready') throw new AppError('CONFLICT', 'A current proposals checkpoint is required.');
    if (claim.checkpoint.taskId && (claim.checkpoint.taskId !== task.id || claim.checkpoint.taskVersion !== task.version)) throw new AppError('CONFLICT', 'The saved task changed.');
    await checkpoint({ taskId: task.id, taskVersion: task.version });
    let reasoning = await getOptionalTaskReasoning(principal, task.id);
    if (!reasoning && claim.checkpoint.modelStarted) return { processed: true, state: (await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN')).state };
    if (!reasoning) {
      if (!process.env.OPENAI_API_KEY?.trim()) throw new AppError('NOT_CONFIGURED', 'OpenAI configuration is required.');
      await contactCurrent('proactive'); await checkpoint({ modelStarted: true }); await contactCurrent('proactive');
      reasoning = await generateTaskReasoning(principal, task.id, { expectedVersion: task.version, idempotencyKey: claim.reasoningKey }, { beforeEffect: async () => { await contactCurrent('proactive'); }, afterEffect: guard });
    }
    if (reasoning.status !== 'ready' || reasoning.taskVersion !== task.version || !reasoning.result || (claim.checkpoint.reasoningReceiptId && claim.checkpoint.reasoningReceiptId !== reasoning.id)) return { processed: true, state: (await finish('needs_attention', 'REASONING_FAILED')).state };
    await checkpoint({ reasoningReceiptId: reasoning.id });
    if (claim.checkpoint.deliveryStarted) {
      try { return { processed: true, state: (await finish('accepted', null)).state }; }
      catch (error) { if (!(error instanceof AppError) || error.code !== 'CONFLICT') throw error; return { processed: true, state: (await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN')).state }; }
    }
    const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal,
      resolveContact: async (customer, purpose) => resolveTelegramContact(customer, purpose, expected), beforeEffect: async () => { await contactCurrent('proactive'); }, afterEffect: guard });
    const preview = await telegram.getPreview(request, task.id);
    const products = preview.productCards?.map(card => card.productId) ?? [];
    if (!products.length || products.length > 3) throw new AppError('CONFLICT', 'Required product cards are unavailable.');
    await checkpoint({ deliveryStarted: true, requiredProductIds: products }); await contactCurrent('proactive');
    const sent = await telegram.send(request, task.id, { expectedVersion: task.version, idempotencyKey: claim.deliveryKey });
    if (sent.status === 'accepted') {
      try { await checkpoint({ deliveryReceiptId: sent.id }); } catch (error) { if (!(error instanceof Stopped)) throw error; }
      return { processed: true, state: (await finish('accepted', null)).state };
    }
    await checkpoint({ deliveryReceiptId: sent.id });
    return { processed: true, state: (await finish('needs_attention', 'DELIVERY_FAILED')).state };
  } catch (error) {
    if (error instanceof Stopped) return { processed: true, state: claim.notification.state };
    try { await guard(); return { processed: true, state: (await finish(claim.checkpoint.modelStarted || claim.checkpoint.deliveryStarted ? 'needs_attention' : 'failed', 'INTERNAL_ERROR')).state }; }
    catch { return { processed: true, state: claim.notification.state }; }
  }
}
