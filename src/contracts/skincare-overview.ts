import type { SkincareOverview } from './index';

export type SkincareOverviewOptions = { customerIds?: string[]; includePreviews?: boolean };
export type BoundedSkincareOverview = SkincareOverview & { comparison: { limit: 3; total: number; hasMore: boolean } };
