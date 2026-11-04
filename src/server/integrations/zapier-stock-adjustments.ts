import { hostedPilotEnabled, operationalRuntimeEnabled } from '../runtime';
import { z } from 'zod';
import type { StockLocation, ZapierStockAdjustmentReceipt, ZapierStockRevision, ZapierStockSource } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { encodeStockSourceCursor, type ParsedStockSourcePage } from '../source-pages';
import { id } from '../validation';

const location = z.enum(['ONLINE', 'SF-STORE']);
const int32 = z.number().int().nonnegative().max(2_147_483_647);
const adjustment = z.number().int().min(-1_000_000).max(1_000_000).refine(value => value !== 0);
const eventId = z.string().min(8).max(160).refine(value => value === value.trim());
const timestamp = z.string().datetime({ offset: true });
export const zapierStockAdjustmentInput = z.object({ eventId, productId: id, locationId: location,
  occurredAt: timestamp.transform(value => new Date(value).toISOString()), expectedRevision: int32, adjustment }).strict();
const revision = z.object({ productId: id, locationId: location, revision: int32, quantity: int32 });
const receipt = z.object({ id: z.uuid(), eventId, productId: id, locationId: location, status: z.enum(['applied', 'conflict']),
  reason: z.enum(['REVISION_MISMATCH', 'EVENT_TIME_IN_FUTURE', 'INSUFFICIENT_STOCK', 'QUANTITY_LIMIT']).nullable(),
  adjustment, expectedRevision: int32, revision: int32, quantityBefore: int32, quantityAfter: int32,
  occurredAt: timestamp, receivedAt: timestamp, appliedAt: timestamp.nullable() });
const source = z.object({ rows: z.array(revision.extend({ productName: z.string().min(1).max(300), lastSourceAt: timestamp.nullable() })).max(400),
  total: z.number().int().nonnegative().safe(), limit: z.literal(400), receipts: z.array(receipt).max(20) });
const sourcePageRow = revision.extend({ productName: z.string().min(1).max(300), lastSourceAt: timestamp.nullable() });
const sourcePage = z.object({
  rows: z.array(sourcePageRow).max(50),
  total: z.number().int().nonnegative().safe(),
  limit: z.number().int().min(1).max(50),
  nextCursor: z.object({ name: z.string().min(1).max(300), productId: id, locationId: location }).strict().nullable(),
  receipts: z.array(receipt).max(20),
});
function verify<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The stock source could not be verified.');
  return parsed.data;
}
function verifyReceipt(value: z.infer<typeof receipt>): ZapierStockAdjustmentReceipt {
  if (value.status === 'applied'
    ? value.reason !== null || value.appliedAt === null || value.revision !== value.expectedRevision + 1 || value.quantityAfter !== value.quantityBefore + value.adjustment
    : value.reason === null || value.appliedAt !== null || value.quantityBefore !== value.quantityAfter) {
    throw new AppError('INTERNAL_ERROR', 'The stock adjustment receipt could not be verified.');
  }
  return value;
}
export async function applyZapierStockAdjustment(input: z.infer<typeof zapierStockAdjustmentInput>): Promise<ZapierStockAdjustmentReceipt> {
  const result = verifyReceipt(verify(receipt, await rpc('ambassadors_local_zapier_stock_adjustment', { p_org: ORG_ID, p_event_id: input.eventId,
    p_product: input.productId, p_location: input.locationId, p_occurred_at: input.occurredAt, p_expected_revision: input.expectedRevision, p_adjustment: input.adjustment })));
  if (result.eventId !== input.eventId || result.productId !== input.productId || result.locationId !== input.locationId
    || result.expectedRevision !== input.expectedRevision || result.adjustment !== input.adjustment || Date.parse(result.occurredAt) !== Date.parse(input.occurredAt)) {
    throw new AppError('INTERNAL_ERROR', 'The stock adjustment receipt could not be verified.');
  }
  return result;
}
export async function getZapierStockRevision(productId: string, locationId: StockLocation): Promise<ZapierStockRevision> {
  const product = id.parse(productId); const mappedLocation = location.parse(locationId);
  const result = verify(revision, await rpc('ambassadors_local_zapier_stock_revision', { p_org: ORG_ID, p_product: product, p_location: mappedLocation }));
  if (result.productId !== product || result.locationId !== mappedLocation) throw new AppError('INTERNAL_ERROR', 'The stock mapping could not be verified.');
  return result;
}
export async function getZapierStockSource(principal: Principal): Promise<ZapierStockSource> {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The stock source requires the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  const result = verify(source, await rpc('ambassadors_local_zapier_stock_source', { p_org: ORG_ID, p_actor: principal.actorId }));
  if (result.rows.length > result.total || new Set(result.rows.map(row => JSON.stringify([row.productId, row.locationId]))).size !== result.rows.length
    || new Set(result.receipts.map(row => row.id)).size !== result.receipts.length) throw new AppError('INTERNAL_ERROR', 'The stock source could not be verified.');
  result.receipts.forEach(verifyReceipt);
  const hosted = hostedPilotEnabled();
  const token = hosted ? undefined : process.env.AMBASSADORS_ZAPIER_TOKEN;
  return { ...result, enabled: !hosted && process.env.AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED === 'true', configured: Boolean(token && token.length >= 32 && token.trim() === token),
    endpoint: '/api/integrations/zapier/stock-adjustments', revisionEndpointTemplate: '/api/integrations/zapier/stock/{productId}/{locationId}/revision' };
}

export async function getZapierStockSourcePage(principal: Principal, page: ParsedStockSourcePage) {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The stock source requires the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  const result = verifyPage(await rpc<unknown>('ambassadors_local_zapier_stock_source_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_q: page.q || null,
    p_location: page.location === 'all' ? null : page.location,
    p_out_of_stock: page.outOfStock,
    p_after_name: page.after?.name ?? null,
    p_after_product_id: page.after?.productId ?? null,
    p_after_location: page.after?.locationId ?? null,
    p_limit: page.limit,
  }));
  if (result.limit !== page.limit || result.rows.length > page.limit || result.rows.length > result.total
    || new Set(result.rows.map(row => JSON.stringify([row.productId, row.locationId]))).size !== result.rows.length
    || (result.nextCursor !== null && (result.rows.length !== page.limit
      || result.nextCursor.name !== result.rows[result.rows.length - 1]?.productName
      || result.nextCursor.productId !== result.rows[result.rows.length - 1]?.productId
      || result.nextCursor.locationId !== result.rows[result.rows.length - 1]?.locationId))) {
    throw new AppError('INTERNAL_ERROR', 'The stock source page could not be verified.');
  }
  result.receipts.forEach(verifyReceipt);
  const hosted = hostedPilotEnabled();
  const token = hosted ? undefined : process.env.AMBASSADORS_ZAPIER_TOKEN;
  return {
    rows: result.rows,
    total: result.total,
    limit: result.limit,
    nextCursor: result.nextCursor ? encodeStockSourceCursor(page.scope, result.nextCursor) : null,
    receipts: result.receipts,
    enabled: !hosted && process.env.AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED === 'true',
    configured: Boolean(token && token.length >= 32 && token.trim() === token),
    endpoint: '/api/integrations/zapier/stock-adjustments',
    revisionEndpointTemplate: '/api/integrations/zapier/stock/{productId}/{locationId}/revision',
  };
}

function verifyPage(value: unknown): z.infer<typeof sourcePage> {
  const parsed = sourcePage.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The stock source page could not be verified.');
  return parsed.data;
}
