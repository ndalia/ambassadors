import { operationalRuntimeEnabled } from './runtime';
import { z } from 'zod';
import type { PortalOrderHistory } from '../contracts';
import type { PortalOrderHistoryPage } from '../contracts/portal-order-history';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { id } from './validation';

const timestamp = z.string().datetime({ offset: true });
const amount = z.number().int().positive().max(2_147_483_647);
const receipt = z.object({ id: z.uuid(), runId: z.uuid(), kind: z.enum(['simulated_order', 'simulated_store_fulfillment']),
  completedAt: timestamp, simulated: z.literal(true), totalCents: amount, status: z.literal('completed'), productId: id });
const entry = z.object({ orderId: z.uuid(), runId: z.uuid(), state: z.enum(['requested', 'running', 'needs_human', 'completed', 'failed']),
  totalCents: amount, receipt: receipt.nullable(), productId: id, productName: z.string().nullable(), quantity: z.number().int().positive().max(2_147_483_647), requestedAt: timestamp });
const history = z.object({ customerId: id, asOf: timestamp, limit: z.literal(20), total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), orders: z.array(entry).max(20) });
const pageResult = z.object({ customerId: id, asOf: timestamp, limit: z.number().int().min(1).max(50), total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), orders: z.array(entry).max(51), hasMore: z.boolean() });

export type PortalOrderHistoryPageQuery = { customerId: string; limit: number; cursor?: string | null };
type PortalOrderHistoryCursor = { requestedAt: string; orderId: string };

function invalidPage(message = 'Order history page parameters are invalid.'): never {
  throw new AppError('INVALID_INPUT', message);
}

function pageScope(customerId: string): string {
  return JSON.stringify([ORG_ID, 'portal-order-history', customerId]);
}

function decodePageCursor(value: string | null, customerId: string): PortalOrderHistoryCursor | null {
  if (value === null) return null;
  if (!value || value.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(value)) invalidPage('The order history cursor is invalid.');
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,scope,v' || decoded.v !== 1
      || decoded.scope !== pageScope(customerId) || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) throw new Error('invalid cursor');
    const after = decoded.after as Record<string, unknown>;
    if (Object.keys(after).sort().join(',') !== 'orderId,requestedAt' || typeof after.requestedAt !== 'string'
      || !timestamp.safeParse(after.requestedAt).success || typeof after.orderId !== 'string' || !z.uuid().safeParse(after.orderId).success) throw new Error('invalid cursor');
    return { requestedAt: after.requestedAt, orderId: after.orderId };
  } catch {
    invalidPage('The order history cursor is invalid.');
  }
}

function encodePageCursor(customerId: string, after: PortalOrderHistoryCursor): string {
  return Buffer.from(JSON.stringify({ v: 1, scope: pageScope(customerId), after }), 'utf8').toString('base64url');
}

export function parsePortalOrderHistoryPage(request: Request): PortalOrderHistoryPageQuery {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['customerId', 'limit', 'cursor'].includes(key) || params.getAll(key).length !== 1)) invalidPage();
  const customer = id.safeParse(params.get('customerId'));
  if (!customer.success) invalidPage('Exactly one customer is required.');
  const rawLimit = params.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50) invalidPage('Order history pages accept a limit from 1 to 50.');
  const cursor = params.get('cursor');
  decodePageCursor(cursor, customer.data);
  return { customerId: customer.data, limit: Number(rawLimit), cursor };
}

function checkedPageQuery(query: PortalOrderHistoryPageQuery): PortalOrderHistoryPageQuery {
  if (!query || typeof query !== 'object') invalidPage();
  const customer = id.safeParse(query.customerId);
  if (!customer.success || !Number.isInteger(query.limit) || query.limit < 1 || query.limit > 50
    || query.cursor !== undefined && query.cursor !== null && typeof query.cursor !== 'string') invalidPage();
  const cursor = query.cursor ?? null;
  decodePageCursor(cursor, customer.data);
  return { customerId: customer.data, limit: query.limit, cursor };
}

function verifyEntries(result: { customerId: string; asOf: string; total: number; orders: z.infer<typeof entry>[] }, customerId: string, limit: number, firstPage: boolean): void {
  const orders = new Set<string>(); const runs = new Set<string>(); const receipts = new Set<string>();
  if (result.customerId !== customerId || result.orders.length > Math.min(result.total, limit)
    || firstPage && result.orders.length !== Math.min(result.total, limit)) throw new AppError('INTERNAL_ERROR', 'Order history could not be verified.');
  for (const [index, order] of result.orders.entries()) {
    const previous = result.orders[index - 1]; const proof = order.receipt;
    if (orders.has(order.orderId) || runs.has(order.runId) || instant(order.requestedAt) > instant(result.asOf)
      || (previous && (instant(previous.requestedAt) < instant(order.requestedAt)
        || (instant(previous.requestedAt) === instant(order.requestedAt) && previous.orderId.toLowerCase() <= order.orderId.toLowerCase())))
      || (order.state === 'completed') !== Boolean(proof)
      || (proof && (receipts.has(proof.id) || proof.runId !== order.runId || proof.productId !== order.productId || proof.totalCents !== order.totalCents || instant(proof.completedAt) > instant(result.asOf)))) throw new AppError('INTERNAL_ERROR', 'Order history could not be verified.');
    orders.add(order.orderId); runs.add(order.runId); if (proof) receipts.add(proof.id);
  }
}

// Preserve PostgreSQL sub-millisecond ordering when validating the newest-first projection.
function instant(value: string): bigint {
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? '';
  return BigInt(Date.parse(value.replace(/\.\d+(?=Z|[+-]\d\d:\d\d$)/, ''))) * BigInt(1_000_000) + BigInt(fraction.padEnd(9, '0').slice(0, 9));
}

function isAtOrAfterCursor(order: z.infer<typeof entry>, cursor: PortalOrderHistoryCursor): boolean {
  const orderTime = instant(order.requestedAt);
  const cursorTime = instant(cursor.requestedAt);
  return orderTime > cursorTime || orderTime === cursorTime && order.orderId.toLowerCase() >= cursor.orderId.toLowerCase();
}

export async function getPortalOrderHistory(principal: Principal): Promise<PortalOrderHistory> {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Order history requires the configured local database.');
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  const parsed = history.safeParse(await rpc('ambassadors_local_portal_order_history', { p_org: ORG_ID, p_customer: principal.customerId }));
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'Order history could not be verified.');
  const result = parsed.data;
  verifyEntries(result, principal.customerId, 20, true);
  return result;
}

export async function getPortalOrderHistoryPage(principal: Principal, query: PortalOrderHistoryPageQuery | Request): Promise<PortalOrderHistoryPage> {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Order history requires the configured local database.');
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  const page = checkedPageQuery(query instanceof Request ? parsePortalOrderHistoryPage(query) : query);
  if (page.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The storefront session changed. Reopen the displayed customer before continuing.');
  const after = decodePageCursor(page.cursor ?? null, principal.customerId);
  const parsed = pageResult.safeParse(await rpc('ambassadors_local_portal_order_history_page', {
    p_org: ORG_ID,
    p_customer: principal.customerId,
    p_limit: page.limit,
    p_page_after_timestamp: after?.requestedAt ?? null,
    p_page_after_order_id: after?.orderId ?? null,
  }));
  if (!parsed.success || parsed.data.limit !== page.limit || parsed.data.orders.length > page.limit + 1
    || parsed.data.hasMore !== parsed.data.orders.length > page.limit) throw new AppError('INTERNAL_ERROR', 'Order history page could not be verified.');
  const raw = parsed.data;
  // The RPC returns one look-ahead row so the server can derive an opaque cursor.
  if (after && raw.orders.some(order => isAtOrAfterCursor(order, after))) throw new AppError('INTERNAL_ERROR', 'Order history page could not be verified.');
  verifyEntries(raw, principal.customerId, page.limit + 1, after === null);
  const orders = raw.orders.slice(0, page.limit);
  const nextCursor = raw.hasMore && orders.length ? encodePageCursor(principal.customerId, { requestedAt: orders[orders.length - 1]!.requestedAt, orderId: orders[orders.length - 1]!.orderId }) : null;
  return { customerId: raw.customerId, asOf: raw.asOf, limit: page.limit, total: raw.total, orders, nextCursor };
}
