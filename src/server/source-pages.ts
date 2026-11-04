import type { SourcePageQuery, StockSourcePageQuery } from '../contracts/source-pages';
import { ORG_ID } from './db';
import { AppError } from './errors';
import { id } from './validation';

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const MAX_CURSOR = 4096;
const hasControl = (value: string) => /[\u0000-\u001f\u007f]/.test(value);
const invalid = (): never => { throw new AppError('INVALID_INPUT', 'Use valid source page filters and a cursor from the same search.'); };
const exactKeys = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).sort().join(',') === keys.slice().sort().join(',');

type CatalogAfter = { name: string; id: string };
type StockAfter = { name: string; productId: string; locationId: 'ONLINE' | 'SF-STORE' };

export type ParsedCatalogSourcePage = {
  q: string;
  limit: number;
  cursor: string | null;
  scope: string;
  after: CatalogAfter | null;
};

export type ParsedStockSourcePage = {
  q: string;
  location: 'all' | 'ONLINE' | 'SF-STORE';
  outOfStock: boolean;
  limit: number;
  cursor: string | null;
  scope: string;
  after: StockAfter | null;
};

function normalizeQuery(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized.length > 160 || hasControl(normalized)) invalid();
  return normalized;
}

function parseLimit(value: string | null): number {
  const raw = value ?? String(DEFAULT_LIMIT);
  if (!/^(?:[1-9]|[1-4]\d|50)$/.test(raw)) invalid();
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) invalid();
  return limit;
}

function parseBase(request: Request, allowed: string[]): { params: URLSearchParams; q: string; limit: number; cursor: string | null } {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1)) invalid();
  return { params, q: normalizeQuery(params.get('q') ?? ''), limit: parseLimit(params.get('limit')), cursor: params.get('cursor') };
}

function cursorValue(value: string | null): Record<string, unknown> {
  if (value === null || !value || value.length > MAX_CURSOR || !/^[A-Za-z0-9_-]+$/.test(value)) return invalid();
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return invalid();
    return decoded as Record<string, unknown>;
  } catch { return invalid(); }
}

function decodeCatalogCursor(value: string | null, scope: string): CatalogAfter | null {
  if (value === null) return null;
  const decoded = cursorValue(value);
  if (!exactKeys(decoded, ['after', 'scope', 'v']) || decoded.v !== 1 || decoded.scope !== scope
    || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) return invalid();
  const after = decoded.after as Record<string, unknown>;
  if (!exactKeys(after, ['id', 'name']) || typeof after.name !== 'string' || !after.name || after.name.length > 300 || hasControl(after.name)
    || typeof after.id !== 'string' || hasControl(after.id) || !id.safeParse(after.id).success) return invalid();
  return { name: after.name as string, id: after.id as string };
}

function decodeStockCursor(value: string | null, scope: string): StockAfter | null {
  if (value === null) return null;
  const decoded = cursorValue(value);
  if (!exactKeys(decoded, ['after', 'scope', 'v']) || decoded.v !== 1 || decoded.scope !== scope
    || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) return invalid();
  const after = decoded.after as Record<string, unknown>;
  if (!exactKeys(after, ['locationId', 'name', 'productId']) || typeof after.name !== 'string' || !after.name || after.name.length > 300 || hasControl(after.name)
    || typeof after.productId !== 'string' || hasControl(after.productId) || !id.safeParse(after.productId).success
    || after.locationId !== 'ONLINE' && after.locationId !== 'SF-STORE') return invalid();
  return { name: after.name as string, productId: after.productId as string, locationId: after.locationId as StockAfter['locationId'] };
}

export function parseCatalogSourcePage(request: Request): ParsedCatalogSourcePage {
  const parsed = parseBase(request, ['q', 'limit', 'cursor']);
  const scope = JSON.stringify(['catalog-source-page', ORG_ID, { q: parsed.q }]);
  return { ...parsed, scope, after: decodeCatalogCursor(parsed.cursor, scope) };
}

export function parseStockSourcePage(request: Request): ParsedStockSourcePage {
  const parsed = parseBase(request, ['q', 'location', 'outOfStock', 'limit', 'cursor']);
  const rawLocation = parsed.params.get('location') ?? 'all';
  if (rawLocation !== 'all' && rawLocation !== 'ONLINE' && rawLocation !== 'SF-STORE') invalid();
  const rawOutOfStock = parsed.params.get('outOfStock');
  const outOfStock = rawOutOfStock === null ? false : rawOutOfStock === 'true' ? true : rawOutOfStock === 'false' ? false : invalid();
  const location = rawLocation as ParsedStockSourcePage['location'];
  const scope = JSON.stringify(['stock-source-page', ORG_ID, { q: parsed.q, location, outOfStock }]);
  return { ...parsed, location, outOfStock, scope, after: decodeStockCursor(parsed.cursor, scope) };
}

export function encodeCatalogSourceCursor(scope: string, after: CatalogAfter): string {
  return Buffer.from(JSON.stringify({ v: 1, scope, after }), 'utf8').toString('base64url');
}

export function encodeStockSourceCursor(scope: string, after: StockAfter): string {
  return Buffer.from(JSON.stringify({ v: 1, scope, after }), 'utf8').toString('base64url');
}

export type { SourcePageQuery, StockSourcePageQuery };
