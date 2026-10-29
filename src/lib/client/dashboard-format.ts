import type { DashboardMetrics } from '../../contracts';

/** Whole-number percentage of requests that reached a receipt-backed outcome, or null when there are no requests. */
export function completionRate(metrics: Pick<DashboardMetrics, 'totalRequests' | 'completedOutcomes'>): number | null {
  if (!Number.isFinite(metrics.totalRequests) || metrics.totalRequests <= 0) return null;
  const rate = Math.round((metrics.completedOutcomes / metrics.totalRequests) * 100);
  return Math.min(100, Math.max(0, rate));
}

/** Bar width (0–100) for a failure code relative to the most frequent code. */
export function failureShare(count: number, codes: { count: number }[]): number {
  const max = Math.max(0, ...codes.map((item) => item.count));
  if (max <= 0 || count <= 0) return 0;
  return Math.round((count / max) * 100);
}

/** STORE_FULFILLMENT_RULE_MISSING -> "Store fulfillment rule missing". */
export function formatCode(code: string): string {
  const words = code.toLowerCase().split('_').filter(Boolean).join(' ');
  return words ? words[0].toUpperCase() + words.slice(1) : code;
}
