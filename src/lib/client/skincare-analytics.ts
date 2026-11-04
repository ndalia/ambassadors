import { request } from '@/lib/api-client';
import type { SkincareAnalytics, SkincareAnalyticsQuery } from '@/contracts/skincare-analytics';

export function getSkincareAnalytics(query: SkincareAnalyticsQuery = {}, signal?: AbortSignal) {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  const suffix = params.size ? '?' + params.toString() : '';
  return request<SkincareAnalytics>('/demo/skincare/analytics' + suffix, undefined, undefined, signal);
}
