import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ZapierShipmentDelayEventReceipt } from '../../contracts';
import { ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id } from '../validation';

const sourceId = z.string().min(1).max(160).refine(value => value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value));
const timestamp = z.string().datetime({ offset: true });
export const shipmentDelayEndpoint = '/api/integrations/zapier/shipment-delay-events';
export const zapierShipmentDelayEventInput = z.object({ eventId: sourceId.refine(value => value.length >= 8),
  kind: z.literal('shipment.delayed'), externalOrderId: sourceId,
  occurredAt: timestamp.transform(value => new Date(value).toISOString()) }).strict();
export const merchantShipmentDelaySchema = z.object({ id: z.uuid(), customerId: id, purchaseFactId: z.uuid(), externalOrderId: sourceId,
  productName: z.string().min(1).max(300), occurredAt: timestamp, receivedAt: timestamp, expiresAt: timestamp, notificationId: z.uuid(),
}).refine(value => Date.parse(value.expiresAt) === Date.parse(value.occurredAt) + 24 * 60 * 60 * 1000);
export const shipmentDelayReceiptSchema = z.object({ id: z.uuid(), eventId: sourceId, externalOrderId: sourceId, customerId: id,
  purchaseFactId: z.uuid(), status: z.enum(['recorded', 'duplicate_delay', 'conflict']),
  reason: z.enum(['DELAY_SCOPE_CHANGED', 'EVENT_TIME_IN_FUTURE', 'DELAY_BEFORE_PURCHASE']).nullable(),
  delayId: z.uuid().nullable(), notificationId: z.uuid().nullable(), occurredAt: timestamp, receivedAt: timestamp, expiresAt: timestamp.nullable(),
}).refine(value => value.status === 'conflict'
  ? value.reason !== null && value.delayId === null && value.notificationId === null && value.expiresAt === null
  : value.reason === null && value.delayId !== null && value.notificationId !== null && value.expiresAt !== null
    && Date.parse(value.expiresAt) === Date.parse(value.occurredAt) + 24 * 60 * 60 * 1000);

export async function ingestZapierShipmentDelayEvent(raw: z.infer<typeof zapierShipmentDelayEventInput>): Promise<ZapierShipmentDelayEventReceipt> {
  const input = zapierShipmentDelayEventInput.parse(raw);
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const validToken = typeof token === 'string' && /^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token);
  const enabled = process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'
    && process.env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true' && process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true'
    && validToken && Boolean(process.env.AMBASSADORS_SESSION_SECRET && process.env.AMBASSADORS_SESSION_SECRET.length >= 32);
  const result = await rpc('ambassadors_local_zapier_shipment_delay_event', { p_org: ORG_ID, p_event_id: input.eventId,
    p_external_order_id: input.externalOrderId, p_occurred_at: input.occurredAt, p_transport_enabled: Boolean(enabled),
    p_bot_digest: validToken ? createHash('sha256').update(token).digest('hex') : null });
  if (result === null) throw new AppError('CONFLICT', 'Record the merchant purchase fact before retrying this shipment delay.',
    { reason: 'PURCHASE_FACT_REQUIRED', retryable: true });
  const parsed = shipmentDelayReceiptSchema.safeParse(result);
  if (!parsed.success || parsed.data.eventId !== input.eventId || parsed.data.externalOrderId !== input.externalOrderId
    || Date.parse(parsed.data.occurredAt) !== Date.parse(input.occurredAt)) {
    throw new AppError('INTERNAL_ERROR', 'The merchant shipment-delay receipt could not be verified.');
  }
  return parsed.data;
}
