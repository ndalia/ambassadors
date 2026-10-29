import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Customer, CustomerContextView } from '../../contracts';
import type { Principal } from '../auth';
import { rpc } from '../db';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';
import { getCatalogWithStock, type ProductStock } from '../repositories/reads';
import { rankRecommendations } from '../domain/recommendation-ranking';

const preference = z.string().trim().min(1).max(40).transform(value => value.toLowerCase());
export const customerContextInput = z.object({
  name: z.string().trim().min(1).max(80),
  preferredStyles: z.array(preference).max(12),
  preferredColors: z.array(preference).max(12),
  size: z.string().trim().min(1).max(12),
  budgetCents: z.number().int().min(0).max(1_000_000),
  notes: z.string().trim().max(2000),
  consented: z.boolean(),
  messagePreference: z.enum(['proactive', 'transactional', 'none']).optional(),
  idempotencyKey,
}).strict();
export const customerContextUpdate = customerContextInput.extend({ expectedRevision: z.number().int().nonnegative() }).strict();

export function applyPurchaseSignals(customer: Customer, history: CustomerContextView['purchaseHistory'], inventory: ProductStock[]) {
  const purchased = new Set(history.map(item => item.productId));
  const previousProducts = inventory.filter(item => purchased.has(item.product.id)).map(item => item.product);
  return {
    customer: { ...customer, preferredStyles: [...new Set([...customer.preferredStyles, ...previousProducts.flatMap(item => item.tags)])] },
    inventory: inventory.filter(item => !purchased.has(item.product.id)),
  };
}

function access(principal: Principal, customerId?: string, mutation = false) {
  if (principal.orgId !== 'northline' || !['operator', 'manager', 'customer'].includes(principal.role)
    || (mutation && principal.role === 'customer')
    || (principal.role === 'customer' && principal.customerId !== customerId)) {
    throw new AppError('UNAUTHORIZED', 'This customer context is outside your workspace.');
  }
}

export async function getCustomerContext(principal: Principal, customerId: string): Promise<CustomerContextView> {
  access(principal, customerId);
  const saved = await rpc<Omit<CustomerContextView, 'recommendations'>>('ambassadors_local_context_get', {
    p_org: principal.orgId, p_actor: principal.actorId, p_customer: customerId,
  });
  const allInventory = await getCatalogWithStock();
  const purchaseHistory = saved.purchaseHistory ?? [];
  const signals = applyPurchaseSignals(saved.customer, purchaseHistory, allInventory);
  const inventory = signals.inventory.filter(item => item.product.priceCents <= saved.customer.budgetCents && item.onlineQty + item.storeQty > 0);
  const ranked = rankRecommendations(signals.customer, inventory);
  const recommendations = ranked.provenance.map(item => ({
    product: inventory.find(row => row.product.id === item.productId)!.product,
    score: item.score, reason: item.reason, factors: item.scoreComponents,
  }));
  return { ...saved, purchaseHistory, messagePreference: saved.messagePreference ?? 'proactive', recommendations };
}

export const customerMessagingInput = z.object({ messagePreference: z.enum(['proactive', 'transactional', 'none']), idempotencyKey }).strict();
export async function setCustomerMessagingPreference(principal: Principal, input: unknown): Promise<CustomerContextView> {
  if (principal.orgId !== 'northline' || principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId) {
    throw new AppError('UNAUTHORIZED', 'Only the customer can change their messaging preference.');
  }
  const parsed = customerMessagingInput.parse(input);
  await rpc('ambassadors_local_context_preference', { p_org: principal.orgId, p_actor: principal.actorId,
    p_preference: parsed.messagePreference, p_key: parsed.idempotencyKey });
  return getCustomerContext(principal, principal.customerId);
}

export async function saveCustomerContext(principal: Principal, input: unknown, customerId?: string): Promise<CustomerContextView> {
  access(principal, customerId, true);
  const parsed = customerId ? customerContextUpdate.parse(input) : customerContextInput.parse(input);
  const { idempotencyKey: key, ...data } = parsed;
  const fingerprint = createHash('sha256').update(JSON.stringify({ customerId: customerId ?? null, ...data })).digest('hex');
  const id = await rpc<string>('ambassadors_local_context_save', {
    p_org: principal.orgId, p_actor: principal.actorId, p_customer: customerId ?? null,
    p_key: key, p_fingerprint: fingerprint, p_input: data,
  });
  return getCustomerContext(principal, id);
}
