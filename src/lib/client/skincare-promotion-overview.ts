import type { SkincareAnalyticsQuery } from '@/contracts/skincare-analytics';
import type { SkincarePromotionOverview, SkincarePromotionOverviewOptions } from '@/contracts/skincare-promotion-overview';
import { request } from '@/lib/api-client';
import { getSkincareAnalytics } from './skincare-analytics';

export const SKINCARE_PROMOTION_PREVIEW_LIMIT = 3;
export const SKINCARE_PROMOTION_RECEIPT_PAGE_SIZE = 6;

export function getSkincarePromotionOverview(options: SkincarePromotionOverviewOptions = {}, signal?: AbortSignal) {
  const params = new URLSearchParams();
  options.customerIds?.forEach(id => params.append('customerId', id));
  if (options.includePreviews === false) params.set('includePreviews', 'false');
  const suffix = params.size ? '?' + params.toString() : '';
  return request<SkincarePromotionOverview>('/demo/skincare/promotion-overview' + suffix, undefined, undefined, signal);
}

export function getSkincarePromotionAnalytics(query: SkincareAnalyticsQuery = {}, signal?: AbortSignal) {
  return getSkincareAnalytics({ ...query, limit: query.limit ?? SKINCARE_PROMOTION_RECEIPT_PAGE_SIZE }, signal);
}
