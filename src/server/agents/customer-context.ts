import { operationalRuntimeEnabled } from '../runtime';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { beautyPreferencePatch } from '../beauty-validation';
import type { CustomerContextView } from '../../contracts';
import type { Principal } from '../auth';
import { rpc } from '../db';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';
import { getCatalogWithStock } from '../repositories/reads';
import type { ProductStock } from '../repositories/reads';
import { rankPurchaseRecommendations } from './recommendation-personalization';
import { getRecommendationFeedback, recommendationFeedbackSignals } from './recommendation-feedback';
import { getMerchantOrderHistory, merchantHistoryRows } from '../integrations/zapier-order-events';

export { applyPurchaseSignals } from '../domain/purchase-signals';

const preference = z.string().trim().min(1).max(40).transform(value => value.toLowerCase());
export const customerContextInput = z.object({
  name: z.string().trim().min(1).max(80),
  beauty: beautyPreferencePatch.optional(),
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

function access(principal: Principal, customerId?: string, mutation = false) {
  if (principal.orgId !== 'northline' || !['operator', 'manager', 'customer'].includes(principal.role)
    || (mutation && principal.role === 'customer')
    || (principal.role === 'customer' && principal.customerId !== customerId)) {
    throw new AppError('UNAUTHORIZED', 'This customer context is outside your workspace.');
  }
}

type PreparedRecommendationInventory = ProductStock[];

export async function getCustomerRecommendationSnapshot(principal: Principal, customerId: string, preparedInventory?: PreparedRecommendationInventory) {
  access(principal, customerId);
  const saved = await rpc<Omit<CustomerContextView, 'recommendations' | 'feedbackRevision'>>('ambassadors_local_context_get', {
    p_org: principal.orgId, p_actor: principal.actorId, p_customer: customerId,
  });
  const allInventory = preparedInventory ?? await getCatalogWithStock();
  const feedback = await getRecommendationFeedback(principal, customerId);
  const feedbackSignals = recommendationFeedbackSignals(feedback, allInventory);
  const merchant = operationalRuntimeEnabled()
    ? merchantHistoryRows(await getMerchantOrderHistory(principal, customerId)) : [];
  const purchaseHistory = [...(saved.purchaseHistory ?? []), ...merchant].sort((a, b) => Date.parse(b.purchasedAt) - Date.parse(a.purchasedAt) || a.orderId.localeCompare(b.orderId));
  const recommendations = saved.customer.consented ? rankPurchaseRecommendations(saved.customer, purchaseHistory, allInventory, feedbackSignals).entries : [];
  const context: CustomerContextView = { ...saved, purchaseHistory, messagePreference: saved.messagePreference ?? 'proactive',
    feedbackRevision: feedback.revision, recommendations };
  return { context, inventory: allInventory, feedback: feedbackSignals };
}

function recommendationContextEnabled() {
  return process.env.AMBASSADORS_CONTEXT_LAYER_ENABLED === 'true'
    && operationalRuntimeEnabled();
}

export async function getFreshRecommendationInputs(principal: Principal, customerId: string, savedHistory?: CustomerContextView['purchaseHistory']) {
  if (recommendationContextEnabled() && savedHistory === undefined) {
    const snapshot = await getCustomerRecommendationSnapshot(principal, customerId);
    return { inventory: snapshot.inventory, feedback: snapshot.feedback, history: snapshot.context.purchaseHistory,
      feedbackRevision: snapshot.context.feedbackRevision };
  }
  const inventory = await getCatalogWithStock();
  const local = operationalRuntimeEnabled();
  const feedback = local ? await getRecommendationFeedback(principal, customerId) : null;
  const merchant = local ? merchantHistoryRows(await getMerchantOrderHistory(principal, customerId)) : [];
  const history = [...(recommendationContextEnabled() ? savedHistory ?? [] : []), ...merchant]
    .sort((a, b) => Date.parse(b.purchasedAt) - Date.parse(a.purchasedAt) || a.orderId.localeCompare(b.orderId));
  return { inventory, feedback: feedback ? recommendationFeedbackSignals(feedback, inventory) : [], history,
    feedbackRevision: feedback?.revision ?? 0 };
}

export async function getCustomerContext(principal: Principal, customerId: string, preparedInventory?: PreparedRecommendationInventory): Promise<CustomerContextView> {
  return (await getCustomerRecommendationSnapshot(principal, customerId, preparedInventory)).context;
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
