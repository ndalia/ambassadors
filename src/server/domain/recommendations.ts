import type { RecommendationSet } from '../../contracts';
import { isSupabaseAuthMode, type Principal } from '../auth';
import { ORG_ID } from '../db';
import { AppError } from '../http';
import { campaignExists, getCatalogWithStock, getCustomer, saveRecommendationSet } from '../repositories/reads';
import { getRecommendationFeedback, recommendationFeedbackSignals } from '../agents/recommendation-feedback';
import { getCustomerRecommendationSnapshot } from '../agents/customer-context';
import { rankPurchaseRecommendations } from '../agents/recommendation-personalization';
import { rankRecommendations } from './recommendation-ranking';
export { rankRecommendations } from './recommendation-ranking';

export async function previewCampaign(campaignId: string, customerId: string, principal: Principal): Promise<RecommendationSet> {
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A staff session is required to preview campaigns.');
  const hosted = isSupabaseAuthMode();
  if (!(await campaignExists(campaignId))) throw new AppError('NOT_FOUND', 'Campaign not found.');
  const customer = await getCustomer(customerId);
  if (!customer) throw new AppError('NOT_FOUND', 'Customer not found.');
  const inventory = await getCatalogWithStock();
  const feedback = hosted ? [] : recommendationFeedbackSignals(await getRecommendationFeedback(principal, customerId), inventory);
  const snapshot = customer.beauty ? await getCustomerRecommendationSnapshot(principal, customerId) : null;
  const ranked = snapshot
    ? rankPurchaseRecommendations(snapshot.context.customer, snapshot.context.purchaseHistory, snapshot.inventory, snapshot.feedback)
    : rankRecommendations(customer, inventory, feedback);
  const set: RecommendationSet = {
    campaignId,
    customerId,
    generatedAt: new Date().toISOString(),
    recommendations: ranked.recommendations,
  };
  const generatedAt = await saveRecommendationSet(set, ranked.provenance, principal.actorId);
  return { ...set, generatedAt };
}
