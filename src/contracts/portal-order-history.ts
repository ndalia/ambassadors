import type { PortalOrderHistoryEntry } from './index';
import type { PageQuery } from './pagination';

export type PortalOrderHistoryQuery = PageQuery;
export type PortalOrderHistoryPage = {
  customerId: string;
  asOf: string;
  limit: number;
  total: number;
  orders: PortalOrderHistoryEntry[];
  nextCursor: string | null;
};
