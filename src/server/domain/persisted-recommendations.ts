import type { Recommendation, RecommendationSet } from '../../contracts';
import type { Principal } from '../auth';
import { getDb, isDbConfigured, ORG_ID } from '../db';
import { AppError } from '../errors';

type StoredRecommendation = {
  productId?: unknown;
  score?: unknown;
  reason?: unknown;
  styleMatches?: unknown;
  colorMatch?: unknown;
  withinBudget?: unknown;
  sale?: unknown;
  onlineQty?: unknown;
  storeQty?: unknown;
};

function notFound(): never {
  throw new AppError('NOT_FOUND', 'Recommendation set not found.');
}

function unauthorized(): never {
  throw new AppError('UNAUTHORIZED', 'This persona cannot access the requested campaign recommendations.');
}

function internalError(): never {
  throw new AppError('INTERNAL_ERROR', 'The saved campaign recommendation snapshot is invalid.');
}

function storedReason(item: StoredRecommendation): string {
  if (typeof item.reason === 'string' && item.reason.length > 0) return item.reason;

  const factors: string[] = [];
  if (Array.isArray(item.styleMatches) && item.styleMatches.every((style) => typeof style === 'string') && item.styleMatches.length > 0) {
    factors.push(`matched the saved ${item.styleMatches.join(' and ')} style preferences`);
  }
  if (item.colorMatch === true) factors.push('matched a saved preferred color');
  if (item.withinBudget === true) factors.push('was within the saved budget');
  else if (item.withinBudget === false) factors.push('was above the saved budget');
  if (item.sale === true) factors.push('was on sale');

  const onlineQty = typeof item.onlineQty === 'number' ? item.onlineQty : undefined;
  const storeQty = typeof item.storeQty === 'number' ? item.storeQty : undefined;
  if (onlineQty !== undefined && onlineQty > 0) factors.push('was available online');
  else if (storeQty !== undefined && storeQty > 0) factors.push(`was available at SF-STORE (${storeQty} in stock)`);
  else if (onlineQty !== undefined && storeQty !== undefined) factors.push('was out of stock');

  return factors.length
    ? `Recommended because it ${factors.join(', ')}.`
    : 'Original explanation was not captured.';
}

function mapRecommendation(value: unknown): Recommendation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) internalError();
  const item = value as StoredRecommendation;
  if (typeof item.productId !== 'string' || item.productId.trim().length === 0
    || typeof item.score !== 'number' || !Number.isFinite(item.score)) internalError();
  return {
    productId: item.productId,
    score: item.score,
    reason: storedReason(item),
  };
}

function canonicalTimestamp(value: unknown): string {
  const date = new Date(String(value));
  if (!Number.isFinite(date.getTime())) internalError();
  return date.toISOString();
}

export async function getPersistedRecommendationSet(
  campaignId: string,
  customerId: string,
  principal: Principal,
): Promise<RecommendationSet> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Saved campaign recommendations require the demo database.');

  if (principal.orgId !== ORG_ID) unauthorized();
  const isStaff = principal.role === 'operator' || principal.role === 'manager';
  if (!isStaff && (principal.role !== 'customer' || principal.customerId !== customerId)) unauthorized();

  const db = getDb();
  const { data: campaign, error: campaignError } = await db.from('campaigns')
    .select('status')
    .eq('org_id', ORG_ID)
    .eq('id', campaignId)
    .maybeSingle();
  if (campaignError) throw new AppError('INTERNAL_ERROR', 'Could not load campaign recommendations.');
  if (!campaign) notFound();
  if (!isStaff && campaign.status !== 'sent') unauthorized();

  const { data: saved, error: recommendationError } = await db.from('recommendation_sets')
    .select('campaign_id,customer_id,generated_at,ranked_products')
    .eq('org_id', ORG_ID)
    .eq('campaign_id', campaignId)
    .eq('customer_id', customerId)
    .maybeSingle();
  if (recommendationError) throw new AppError('INTERNAL_ERROR', 'Could not load campaign recommendations.');
  if (!saved) notFound();

  if (!Array.isArray(saved.ranked_products) || saved.ranked_products.length === 0) internalError();
  const generatedAt = canonicalTimestamp(saved.generated_at);
  return {
    campaignId: String(saved.campaign_id),
    customerId: String(saved.customer_id),
    generatedAt,
    recommendations: saved.ranked_products.map(mapRecommendation),
  };
}
