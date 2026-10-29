import { z } from 'zod';
import type { PortalOrderHistory } from '../contracts';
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

// Preserve PostgreSQL sub-millisecond ordering when validating the newest-first projection.
function instant(value: string): bigint {
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? '';
  return BigInt(Date.parse(value.replace(/\.\d+(?=Z|[+-]\d\d:\d\d$)/, ''))) * BigInt(1_000_000) + BigInt(fraction.padEnd(9, '0').slice(0, 9));
}

export async function getPortalOrderHistory(principal: Principal): Promise<PortalOrderHistory> {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Order history requires the configured local database.');
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  const parsed = history.safeParse(await rpc('ambassadors_local_portal_order_history', { p_org: ORG_ID, p_customer: principal.customerId }));
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'Order history could not be verified.');
  const result = parsed.data; const orders = new Set<string>(); const runs = new Set<string>(); const receipts = new Set<string>();
  if (result.customerId !== principal.customerId || result.orders.length !== Math.min(result.total, 20)) throw new AppError('INTERNAL_ERROR', 'Order history could not be verified.');
  for (const [index, order] of result.orders.entries()) {
    const previous = result.orders[index - 1]; const proof = order.receipt;
    if (orders.has(order.orderId) || runs.has(order.runId) || instant(order.requestedAt) > instant(result.asOf)
      || (previous && (instant(previous.requestedAt) < instant(order.requestedAt)
        || (instant(previous.requestedAt) === instant(order.requestedAt) && previous.orderId.toLowerCase() <= order.orderId.toLowerCase())))
      || (order.state === 'completed') !== Boolean(proof)
      || (proof && (receipts.has(proof.id) || proof.runId !== order.runId || proof.productId !== order.productId || proof.totalCents !== order.totalCents || instant(proof.completedAt) > instant(result.asOf)))) throw new AppError('INTERNAL_ERROR', 'Order history could not be verified.');
    orders.add(order.orderId); runs.add(order.runId); if (proof) receipts.add(proof.id);
  }
  return result;
}
