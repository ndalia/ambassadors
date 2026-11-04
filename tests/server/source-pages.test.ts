import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));

import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { GET as catalogPage } from '../../src/app/api/v1/catalog-source/page/route';
import { GET as stockPage } from '../../src/app/api/v1/stock-source/page/route';
import { encodeCatalogSourceCursor, encodeStockSourceCursor, parseCatalogSourcePage, parseStockSourcePage } from '../../src/server/source-pages';

const origin = 'http://127.0.0.1:3000';
const token = 'source-page-unit-secret-' + 'a'.repeat(40);
const product = { id: 'sku-001', name: 'Alpha % Product', category: 'skincare', color: 'cream', tags: ['alpha'], priceCents: 2500, isSale: false, imageHint: 'cream skincare' };
const receipt = { id: '11111111-1111-4111-8111-111111111111', eventId: 'source-page-event-001', productId: product.id, status: 'applied', reason: null,
  expectedRevision: 0, revision: 1, appliedFields: [], occurredAt: '2026-11-04T18:00:01.123Z', receivedAt: '2026-11-04T18:00:02.000Z', appliedAt: '2026-11-04T18:00:02.000Z',
  fingerprint: 'private-fingerprint', token: 'private-token' };
const catalogData = {
  products: [{ product, revision: 1, lastSourceAt: receipt.occurredAt }], total: 1, limit: 20,
  nextCursor: null, receipts: [receipt], privateNote: 'must not escape',
};
const stockData = {
  rows: [{ productId: product.id, productName: product.name, locationId: 'ONLINE', revision: 1, quantity: 4, lastSourceAt: receipt.occurredAt }],
  total: 1, limit: 20, nextCursor: null, receipts: [{ ...receipt, locationId: 'ONLINE', quantityBefore: 3, quantityAfter: 4, adjustment: 1 }],
  privateNote: 'must not escape',
};

function staffRequest(actor = 'manager_demo', path = '/api/v1/catalog-source/page') {
  return new Request(origin + path, { headers: { cookie: issueSession(actor).cookie.split(';')[0]! } });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.configured = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'source-page-unit-session-secret-at-least-32-characters');
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token);
  vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED', 'true');
  m.rpc.mockImplementation(async (name: string) => name.includes('stock_source_page') ? stockData : catalogData);
});

afterEach(() => vi.unstubAllEnvs());

describe('bounded merchant source page parsing', () => {
  it('normalizes whitespace and literal punctuation without wildcard semantics', () => {
    const catalog = parseCatalogSourcePage(new Request(`${origin}/api/v1/catalog-source/page?q=%20%20Literal%25_%20&limit=7`));
    expect(catalog).toMatchObject({ q: 'literal%_', limit: 7, cursor: null, after: null });
    const stock = parseStockSourcePage(new Request(`${origin}/api/v1/stock-source/page?q=Alpha&location=SF-STORE&outOfStock=true&limit=3`));
    expect(stock).toMatchObject({ q: 'alpha', location: 'SF-STORE', outOfStock: true, limit: 3, after: null });
  });

  it('rejects unknown or duplicate query keys, controls and unbounded values', () => {
    for (const path of [
      '/api/v1/catalog-source/page?unknown=x',
      '/api/v1/catalog-source/page?limit=2&limit=3',
      '/api/v1/catalog-source/page?limit=0',
      `/api/v1/catalog-source/page?q=${'x'.repeat(161)}`,
      `/api/v1/catalog-source/page?q=${encodeURIComponent('x\u0000')}`,
      '/api/v1/stock-source/page?location=WAREHOUSE',
      '/api/v1/stock-source/page?outOfStock=1',
    ]) expect(() => (path.includes('stock-source') ? parseStockSourcePage : parseCatalogSourcePage)(new Request(origin + path))).toThrow(AppError);
  });

  it('binds opaque cursors to every filter and rejects malformed cursors', () => {
    const first = parseCatalogSourcePage(new Request(`${origin}/api/v1/catalog-source/page?q=Alpha&limit=2`));
    const cursor = encodeCatalogSourceCursor(first.scope, { name: 'Alpha', id: 'sku-001' });
    expect(parseCatalogSourcePage(new Request(`${origin}/api/v1/catalog-source/page?q=Alpha&limit=2&cursor=${cursor}`)).after)
      .toEqual({ name: 'Alpha', id: 'sku-001' });
    expect(() => parseCatalogSourcePage(new Request(`${origin}/api/v1/catalog-source/page?q=Beta&cursor=${cursor}`))).toThrow(AppError);
    const stock = parseStockSourcePage(new Request(`${origin}/api/v1/stock-source/page?q=Alpha&location=ONLINE&outOfStock=true&limit=2`));
    const stockCursor = encodeStockSourceCursor(stock.scope, { name: 'Alpha', productId: 'sku-001', locationId: 'ONLINE' });
    expect(() => parseStockSourcePage(new Request(`${origin}/api/v1/stock-source/page?q=Alpha&location=SF-STORE&outOfStock=true&cursor=${stockCursor}`))).toThrow(AppError);
    expect(() => parseCatalogSourcePage(new Request(`${origin}/api/v1/catalog-source/page?cursor=${encodeCatalogSourceCursor(first.scope, { name: 'bad\u0000name', id: 'sku-001' })}`))).toThrow(AppError);
    for (const value of ['', 'not-base64', 'e30', 'x'.repeat(1801)]) {
      expect(() => parseCatalogSourcePage(new Request(`${origin}/api/v1/catalog-source/page?cursor=${value}`))).toThrow(AppError);
    }
  });
});

describe('bounded merchant source page routes', () => {
  it('reads only the new bounded catalog RPC and preserves source metadata/flags', async () => {
    const response = await catalogPage(staffRequest('operator_demo', '/api/v1/catalog-source/page?q=Alpha%25&limit=20'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toMatchObject({ products: [{ product }], total: 1, limit: 20, nextCursor: null, enabled: true, configured: true,
      endpoint: '/api/integrations/zapier/catalog-updates' });
    expect(JSON.stringify(body)).not.toMatch(/private-fingerprint|private-token|privateNote/);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_zapier_catalog_source_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_q: 'alpha%', p_after_name: null, p_after_id: null, p_limit: 20,
    });
  });

  it('reads stock filters through the new bounded RPC and denies customers before storage', async () => {
    const response = await stockPage(staffRequest('manager_demo', '/api/v1/stock-source/page?q=Alpha&location=SF-STORE&outOfStock=true'));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ rows: [{ productId: product.id, locationId: 'ONLINE' }], total: 1, limit: 20, enabled: true });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_zapier_stock_source_page', {
      p_org: 'northline', p_actor: 'manager_demo', p_q: 'alpha', p_location: 'SF-STORE', p_out_of_stock: true,
      p_after_name: null, p_after_product_id: null, p_after_location: null, p_limit: 20,
    });
    expect((await stockPage(new Request(origin + '/api/v1/stock-source/page', { headers: { cookie: issueSession('maya').cookie.split(';')[0]! } }))).status).toBe(403);
    expect(m.rpc).toHaveBeenCalledTimes(1);
  });

  it('fails closed on duplicate, unsorted and inconsistent page responses', async () => {
    for (const value of [
      { ...catalogData, total: 0 },
      { ...catalogData, products: [catalogData.products[0], catalogData.products[0]], total: 2 },
      { ...catalogData, products: [{ ...catalogData.products[0], revision: -1 }] },
      { ...catalogData, products: [{ ...catalogData.products[0], product: { ...product, name: 'Zed' } }, { ...catalogData.products[0], product: { ...product, id: 'sku-002', name: 'Alpha' } }], total: 2, limit: 2 },
      { ...catalogData, nextCursor: { name: 'Wrong', id: product.id } },
    ]) {
      m.rpc.mockResolvedValueOnce(value);
      expect((await catalogPage(staffRequest())).status).toBe(500);
    }
  });

  it('fails closed when storage is not configured or returns an error', async () => {
    m.configured = false;
    expect((await catalogPage(staffRequest())).status).toBe(503);
    m.configured = true;
    m.rpc.mockRejectedValueOnce(new Error('private source failure'));
    const response = await catalogPage(staffRequest());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private source failure');
  });
});
