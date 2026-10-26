import type { RecommendationSet } from '../../contracts';
import { AppError } from '../http';
import { campaignExists, getCatalogWithStock, getCustomer, saveRecommendationSet } from '../repositories/reads';
import { rankRecommendations } from './recommendation-ranking';
export { rankRecommendations } from './recommendation-ranking';

export async function previewCampaign(campaignId: string, customerId: string, actorId: string): Promise<RecommendationSet> {
  if (!(await campaignExists(campaignId))) throw new AppError('NOT_FOUND', 'Campaign not found.');
  const customer = await getCustomer(customerId);
  if (!customer) throw new AppError('NOT_FOUND', 'Customer not found.');
  const ranked = rankRecommendations(customer, await getCatalogWithStock());
  const set: RecommendationSet = {
    campaignId,
    customerId,
    generatedAt: new Date().toISOString(),
    recommendations: ranked.recommendations,
  };
  const generatedAt = await saveRecommendationSet(set, ranked.provenance, actorId);
  return { ...set, generatedAt };
}
