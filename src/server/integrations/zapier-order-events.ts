import { operationalRuntimeEnabled } from '../runtime';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CustomerContextView, MerchantOrderFact, ZapierOrderEventReceipt, ZapierOrderSource } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id } from '../validation';
import { merchantShipmentDelaySchema, shipmentDelayEndpoint, shipmentDelayReceiptSchema } from './zapier-shipment-delay-events';

const boundedId = z.string().min(1).max(160).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value));
const timestamp = z.string().datetime({ offset: true });
export const zapierOrderEventInput = z.object({ eventId: boundedId.refine(value => value.length >= 8), kind: z.literal('order.completed'), externalOrderId: boundedId,
  customerId: id, productId: id, quantity: z.number().int().min(1).max(100), paidTotalCents: z.number().int().min(0).max(100_000_000),
  currency: z.literal('USD'), occurredAt: timestamp.transform(value => new Date(value).toISOString()) }).strict();
export const merchantOrderFactSchema = z.object({ id: z.uuid(), customerId: id, externalOrderId: boundedId, productId: id, productName: z.string().min(1).max(300),
  quantity: z.number().int().min(1).max(100), paidTotalCents: z.number().int().min(0).max(100_000_000), currency: z.literal('USD'), source: z.literal('merchant_reported'), occurredAt: timestamp, receivedAt: timestamp });
const receipt = z.object({ id: z.uuid(), eventId: boundedId, externalOrderId: boundedId, customerId: id, status: z.enum(['recorded', 'duplicate_order', 'conflict']),
  reason: z.enum(['ORDER_SCOPE_CHANGED', 'EVENT_TIME_IN_FUTURE']).nullable(), purchaseFactId: z.uuid().nullable(), notificationIds: z.array(z.uuid()).max(2), occurredAt: timestamp, receivedAt: timestamp });
export const merchantOrderNotificationSchema = z.object({ id: z.uuid(), customerId: id, purchaseFactId: z.uuid(), workflowId: z.enum(['purchase_confirmation', 'personalized_followup', 'shipment_delay_update']), sourceDelayId: z.uuid().nullish(),
  state: z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']), step: z.enum(['queued', 'preparing', 'reasoning', 'delivery', 'done']),
  version: z.number().int().nonnegative(), attempt: z.number().int().nonnegative(), reasonCode: z.string().nullable(), taskId: z.uuid().nullable(), taskVersion: z.number().int().nonnegative().nullable(),
  reasoningReceiptId: z.uuid().nullable(), deliveryReceiptId: z.uuid().nullable(), createdAt: timestamp, updatedAt: timestamp })
  .refine(value => value.workflowId === 'shipment_delay_update' ? Boolean(value.sourceDelayId) : value.sourceDelayId == null);
function local() { return process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'; }
function verify<T>(schema: z.ZodType<T>, value: unknown): T { const result = schema.safeParse(value); if (!result.success) throw new AppError('INTERNAL_ERROR', 'The merchant order result could not be verified.'); return result.data; }
export type ZapierOrderEventIngestOptions = { notifications?: boolean };
export async function ingestZapierOrderEvent(input: z.infer<typeof zapierOrderEventInput>, options: ZapierOrderEventIngestOptions = {}): Promise<ZapierOrderEventReceipt> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const validToken = typeof token === 'string' && /^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token);
  const transportEnabled = options.notifications !== false && local() && process.env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true'
    && process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true' && Boolean(validToken)
    && Boolean(process.env.AMBASSADORS_SESSION_SECRET && process.env.AMBASSADORS_SESSION_SECRET.length >= 32);
  const result = verify(receipt, await rpc('ambassadors_local_zapier_order_event', { p_org: ORG_ID, p_event_id: input.eventId, p_external_order_id: input.externalOrderId,
    p_customer: input.customerId, p_product: input.productId, p_quantity: input.quantity, p_paid_total_cents: input.paidTotalCents, p_currency: input.currency, p_occurred_at: input.occurredAt,
    p_transport_enabled: transportEnabled, p_bot_digest: options.notifications === false ? null : validToken ? createHash('sha256').update(token).digest('hex') : null }));
  if (result.eventId !== input.eventId || result.customerId !== input.customerId || result.externalOrderId !== input.externalOrderId) throw new AppError('INTERNAL_ERROR', 'The merchant order receipt could not be verified.');
  return result;
}
export async function getMerchantOrderHistory(principal: Principal, customerId: string): Promise<MerchantOrderFact[]> {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Merchant order history is unavailable.');
  if (!principal || principal.orgId !== ORG_ID || (principal.role === 'customer' ? principal.customerId !== customerId || principal.actorId !== customerId : !['operator', 'manager'].includes(principal.role))) throw new AppError('UNAUTHORIZED', 'The merchant order history is outside this session.');
  const result = verify(z.array(merchantOrderFactSchema), await rpc('ambassadors_local_merchant_order_history', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customerId }));
  if (result.some(item => item.customerId !== customerId)) throw new AppError('INTERNAL_ERROR', 'The merchant order history could not be verified.');
  return result;
}
export function merchantHistoryRows(facts: MerchantOrderFact[]): CustomerContextView['purchaseHistory'] {
  return facts.map(item => ({ orderId: item.id, productId: item.productId, productName: item.productName, totalCents: item.paidTotalCents,
    purchasedAt: item.occurredAt, source: item.source, externalOrderId: item.externalOrderId, quantity: item.quantity, currency: item.currency }));
}
export async function getZapierOrderSource(principal: Principal, customerId: string): Promise<ZapierOrderSource> {
  const customer = id.parse(customerId);
  if (!local() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Merchant order source is unavailable.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  const result = verify(z.object({ customerId: id, purchases: z.array(merchantOrderFactSchema).max(20), receipts: z.array(receipt).max(20), notifications: z.array(merchantOrderNotificationSchema).max(40),
    shipmentDelays: z.object({ delays: z.array(merchantShipmentDelaySchema).max(20), receipts: z.array(shipmentDelayReceiptSchema).max(20) }).optional() }),
    await rpc('ambassadors_local_merchant_order_source', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customer }));
  const { shipmentDelays: delays, ...source } = result;
  const facts = new Map(result.purchases.map(item => [item.id, item]));
  const decisions = new Map(result.notifications.map(item => [item.id, item]));
  const delayById = new Map(delays?.delays.map(item => [item.id, item]) ?? []);
  const invalidDelay = delays?.delays.some(item => {
    const fact = facts.get(item.purchaseFactId); const decision = decisions.get(item.notificationId);
    return (fact && (fact.externalOrderId !== item.externalOrderId || fact.productName !== item.productName))
      || (decision && (decision.workflowId !== 'shipment_delay_update' || decision.sourceDelayId !== item.id || decision.purchaseFactId !== item.purchaseFactId));
  });
  const invalidReceipt = delays?.receipts.some(item => {
    const fact = facts.get(item.purchaseFactId); const delay = item.delayId ? delayById.get(item.delayId) : undefined;
    return (fact && fact.externalOrderId !== item.externalOrderId)
      || (delay && (delay.purchaseFactId !== item.purchaseFactId || delay.externalOrderId !== item.externalOrderId
        || delay.notificationId !== item.notificationId || Date.parse(delay.expiresAt) !== Date.parse(item.expiresAt!)));
  });
  const invalidDecision = result.notifications.some(item => {
    const delay = item.sourceDelayId ? delayById.get(item.sourceDelayId) : undefined;
    return delay && (delay.notificationId !== item.id || delay.purchaseFactId !== item.purchaseFactId);
  });
  if (result.customerId !== customer || [...result.purchases, ...result.receipts, ...result.notifications, ...(delays?.delays ?? []), ...(delays?.receipts ?? [])].some(item => item.customerId !== customer)
    || invalidDelay || invalidReceipt || invalidDecision) throw new AppError('INTERNAL_ERROR', 'The merchant order source could not be verified.');
  const token = process.env.AMBASSADORS_ZAPIER_TOKEN;
  const configured = Boolean(token && token.length >= 32 && token.trim() === token);
  return { ...source, ...(delays ? { shipmentDelays: { ...delays, enabled: process.env.AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED === 'true', configured, endpoint: shipmentDelayEndpoint } } : {}),
    enabled: process.env.AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED === 'true', configured, endpoint: '/api/integrations/zapier/order-events' };
}
