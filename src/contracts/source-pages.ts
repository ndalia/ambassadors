import type { StockLocation, ZapierCatalogSource, ZapierStockSource } from './index';

export type SourcePageQuery = {
  q?: string;
  limit?: number;
  cursor?: string;
};

export type StockSourcePageQuery = SourcePageQuery & {
  location?: 'all' | StockLocation;
  outOfStock?: boolean;
};

export type ZapierCatalogSourcePage = Omit<ZapierCatalogSource, 'products' | 'total' | 'limit'> & {
  products: ZapierCatalogSource['products'];
  total: number;
  limit: number;
  nextCursor: string | null;
};

export type ZapierStockSourcePage = Omit<ZapierStockSource, 'rows' | 'total' | 'limit'> & {
  rows: ZapierStockSource['rows'];
  total: number;
  limit: number;
  nextCursor: string | null;
};
