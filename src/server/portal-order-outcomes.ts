import { z } from 'zod';
import type { PortalOrderRequestOutcome } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { id, idempotencyKey } from './validation';

const state = z.enum(['requested', 'running', 'needs_human', 'completed', 'failed']);
const total = z.number().int().positive().max(2_147_483_647);
const receipt = z.object({ id: z.uuid(), runId: z.uuid(), kind: z.enum(['simulated_order', 'simulated_store_fulfillment']),
  completedAt: z.string().datetime({ offset: true }), simulated: z.literal(true), totalCents: total, status: z.literal('completed'), productId: id });
const outcome = z.object({ customerId: id, productId: id, orderKey: idempotencyKey, checkedAt: z.string().datetime({ offset: true }), recordedState: state.nullable(),
  current: z.object({ orderId: z.uuid(), runId: z.uuid(), state, totalCents: total, receipt: receipt.nullable() }).nullable() });

export async function getPortalOrderOutcome(principal: Principal, productId: string, orderKey: string): Promise<PortalOrderRequestOutcome> {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Saved order outcomes require the configured local database.');
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer storefront session is required.');
  const product = id.parse(productId); const key = idempotencyKey.parse(orderKey);
  const parsed = outcome.safeParse(await rpc('ambassadors_local_portal_order_outcome', { p_org: ORG_ID, p_customer: principal.customerId, p_product: product, p_key: key }));
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The saved order outcome could not be verified.');
  const result = parsed.data; const current = result.current;
  if (result.customerId !== principal.customerId || result.productId !== product || result.orderKey !== key || (result.recordedState === null) !== (current === null)
    || (current && ((current.state === 'completed') !== Boolean(current.receipt) || (current.receipt && (current.receipt.runId !== current.runId
      || current.receipt.productId !== product || current.receipt.totalCents !== current.totalCents))))
    || (result.recordedState === 'completed' && current?.state !== 'completed')) throw new AppError('INTERNAL_ERROR', 'The saved order outcome could not be verified.');
  return result;
}
