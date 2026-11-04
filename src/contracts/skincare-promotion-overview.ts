import type { BoundedSkincareOverview, SkincareOverviewOptions } from './skincare-overview';

/** Promotion preparation contains bounded previews; recorded outcomes use Analytics. */
export type SkincarePromotionOverview = Omit<BoundedSkincareOverview, 'outcomes' | 'scenarioStartedAt'>;
export type SkincarePromotionOverviewOptions = SkincareOverviewOptions;
