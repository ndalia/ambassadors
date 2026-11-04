import type { Page, PageQuery } from './pagination';

/** Additive aggregate read; the frozen skincare overview remains unchanged. */
export type SkincareAnalyticsQuery = PageQuery;
export type SkincareAnalyticsReceipt = {
  id: string;
  runId: string;
  productId: string;
  productName: string;
  totalCents: number;
  completedAt: string;
  offer?: { campaignId: string; generatedAt: string };
};
export type SkincareAnalytics = {
  asOf: string;
  scenarioStartedAt: string;
  audience: { total: number; vip: number; returning: number; new: number; eligible: number };
  totals: {
    completedOrders: number;
    revenueCents: number;
    linkedOrders: number;
    linkedRevenueCents: number;
    otherOrders: number;
    otherRevenueCents: number;
    recoveryOrders: number;
    recoveryRevenueCents: number;
    resolvedCases: number;
    playbookReuses: number;
    seedHistoryOrders: number;
    totalAttempts: number;
    completedAttempts: number;
  };
  days: { date: string; orders: number; revenueCents: number }[];
  receipts: Page<SkincareAnalyticsReceipt>;
};
