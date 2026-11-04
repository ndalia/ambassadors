import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  getDb: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: mocks.isDbConfigured,
  getDb: mocks.getDb,
  ORG_ID: 'northline',
  rpc: mocks.rpc,
}));

import { getCatalogWithStockByIds, getDashboardMetrics, getRun } from '../../src/server/repositories/reads';
import { seededMetrics } from '../../src/fixtures/demo-data';

describe('dashboard read adapter', () => {
  beforeEach(() => vi.resetAllMocks());

  it('uses seeded metrics only when no database is configured', async () => {
    mocks.isDbConfigured.mockReturnValue(false);
    await expect(getDashboardMetrics()).resolves.toBe(seededMetrics);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('uses one tenant-scoped aggregate RPC so PostgREST row caps cannot truncate counts', async () => {
    const metrics = {
      totalRequests: 2401,
      completedOutcomes: 1812,
      orders: 905,
      escalations: 127,
      operatorMinutes: 412,
      automatedPlaybookReuses: 83,
      a2aRequests: 119,
      topFailureCodes: [{ code: 'STORE_FULFILLMENT_RULE_MISSING', count: 120 }],
      dataMode: 'live_demo' as const,
    };
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.rpc.mockResolvedValue(metrics);

    await expect(getDashboardMetrics()).resolves.toEqual(metrics);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_dashboard_metrics', { p_org: 'northline' });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it('loads only the requested tenant products and canonical stock locations', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    const productQuery = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), limit: vi.fn() };
    const inventoryQuery = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), limit: vi.fn() };
    for (const query of [productQuery, inventoryQuery]) {
      query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.in.mockReturnValue(query);
    }
    productQuery.limit.mockResolvedValue({ data: [{ id: 'denim', name: 'Denim', category: 'jeans', color: 'navy', tags: ['wide-leg'], price_cents: 8900, is_sale: false }], error: null });
    inventoryQuery.limit.mockResolvedValue({ data: [{ product_id: 'denim', location_id: 'ONLINE', qty: 2 }, { product_id: 'denim', location_id: 'SF-STORE', qty: 3 }], error: null });
    mocks.getDb.mockReturnValue({ from: vi.fn((table: string) => table === 'products' ? productQuery : inventoryQuery) });

    await expect(getCatalogWithStockByIds(['denim', 'missing'])).resolves.toEqual([{
      product: { id: 'denim', name: 'Denim', category: 'jeans', color: 'navy', tags: ['wide-leg'], priceCents: 8900, isSale: false, imageHint: 'navy jeans' },
      onlineQty: 2, storeQty: 3,
    }]);
    expect(productQuery.in).toHaveBeenCalledExactlyOnceWith('id', ['denim', 'missing']);
    expect(productQuery.limit).toHaveBeenCalledExactlyOnceWith(5);
    expect(inventoryQuery.in).toHaveBeenNthCalledWith(1, 'product_id', ['denim', 'missing']);
    expect(inventoryQuery.in).toHaveBeenNthCalledWith(2, 'location_id', ['ONLINE', 'SF-STORE']);
    expect(inventoryQuery.limit).toHaveBeenCalledExactlyOnceWith(10);
  });

  it('returns fixture stock for an empty or local bounded lookup without database access', async () => {
    mocks.isDbConfigured.mockReturnValue(false);
    await expect(getCatalogWithStockByIds([])).resolves.toEqual([]);
    await expect(getCatalogWithStockByIds(['denim-wide-01'])).resolves.toMatchObject([{ product: { id: 'denim-wide-01' }, onlineQty: 0, storeQty: 3 }]);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it.each([
    ['too many IDs', Array.from({ length: 6 }, (_, index) => `product-${index}`)],
    ['duplicate IDs', ['denim', 'denim']],
    ['invalid ID', ['']],
  ])('rejects %s before any database read', async (_label, ids) => {
    mocks.isDbConfigured.mockReturnValue(true);
    await expect(getCatalogWithStockByIds(ids)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it('fails closed if the bounded adapter returns an unrequested product row', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    const query = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), limit: vi.fn() };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.in.mockReturnValue(query);
    query.limit.mockResolvedValue({ data: [{ id: 'foreign', name: 'Foreign', category: 'jeans', color: 'navy', tags: [], price_cents: 1, is_sale: false }], error: null });
    const inventoryQuery = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), limit: vi.fn() };
    inventoryQuery.select.mockReturnValue(inventoryQuery); inventoryQuery.eq.mockReturnValue(inventoryQuery); inventoryQuery.in.mockReturnValue(inventoryQuery);
    inventoryQuery.limit.mockResolvedValue({ data: [], error: null });
    mocks.getDb.mockReturnValue({ from: vi.fn((table: string) => table === 'products' ? query : inventoryQuery) });
    await expect(getCatalogWithStockByIds(['denim'])).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});


describe('persisted event mapping', () => {
  it('preserves the dedicated checkout closure event rather than relabeling it as a tool call', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    const event = { id: 'closure-event', run_id: null, event_type: 'checkout_request_closed', actor_type: 'customer',
      created_at: '2026-10-29T19:00:00Z', summary: 'Saved checkout closed.',
      redacted_data: { closureId: 'closure-id', customerId: 'maya', productId: 'saved-product' } };
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'run-id', customer_id: 'maya', state: 'requested', task: 'Inspect' }, error: null }) };
    query.order.mockReturnValueOnce(query).mockResolvedValueOnce({ data: [event], error: null });
    mocks.getDb.mockReturnValue({ from: vi.fn().mockReturnValue(query) });
    const result = await getRun('run-id');
    expect(result?.events).toEqual([{ id: 'closure-event', runId: '', type: 'checkout_request_closed', actor: 'customer',
      timestamp: event.created_at, summary: event.summary, metadata: event.redacted_data }]);
  });
});
