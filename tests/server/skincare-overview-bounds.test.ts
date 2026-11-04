import { beforeEach, expect, it, vi } from 'vitest';
import type { Product } from '../../src/contracts';
const state = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../src/server/db', () => ({ getDb: () => ({ from: state.from }), isDbConfigured: () => true, ORG_ID: 'northline', rpc: vi.fn() }));
import { getSkincareAudience, getSkincareComparisonCustomers } from '../../src/server/repositories/reads';
const product: Product = { id: 'drop', name: 'Drop', category: 'skincare', color: '', tags: [], priceCents: 1000, isSale: false, imageHint: '', beauty: { routineStep: 'lip', benefits: [], features: [], launch: { campaignId: 'launch', earlyAccessAt: '2026-11-01T00:00:00Z', publicReleaseAt: '2026-11-05T00:00:00Z' } } };
type MockQuery = Record<'select' | 'eq' | 'neq' | 'not' | 'or' | 'contains' | 'in' | 'order' | 'limit', ReturnType<typeof vi.fn>> & { then: (resolve: (value: unknown) => unknown) => Promise<unknown> };
const queries: MockQuery[] = [];
function query(result: Record<string, unknown>) {
  const value = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(), contains: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue(result), then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve) };
  queries.push(value); return value;
}
beforeEach(() => { state.from.mockReset(); queries.length = 0; });
it('uses tenant-bound exact head counts rather than capped directory rows', async () => {
  for (const count of [10_000, 2000, 3000, 5000, 1500]) state.from.mockReturnValueOnce(query({ count, error: null }));
  expect(await getSkincareAudience(product, '2026-11-03T00:00:00Z')).toEqual({ total: 10_000, vip: 2000, new: 3000, returning: 5000, eligible: 1500 });
  for (const request of queries) {
    expect(request.select).toHaveBeenCalledWith('id', { count: 'exact', head: true });
    expect(request.eq).toHaveBeenCalledWith('org_id', 'northline');
    expect(request.not).toHaveBeenCalledWith('beauty', 'is', null);
    expect(request.limit).not.toHaveBeenCalled();
  }
  expect(queries[2].or).toHaveBeenCalledWith('beauty->>vipEarlyAccess.is.null,beauty->>vipEarlyAccess.neq.true');
  expect(queries[4].eq).toHaveBeenCalledWith('consented', true);
  expect(queries[4].contains).toHaveBeenCalledWith('beauty', { vipEarlyAccess: true });
});
it('does not count eligibility before a valid launch, and public eligibility includes all consented beauty customers', async () => {
  state.from.mockImplementation(() => query({ count: 0, error: null }));
  expect((await getSkincareAudience(product, '2026-10-01T00:00:00Z')).eligible).toBe(0);
  expect(queries).toHaveLength(5); expect(queries[3].then).toBeTypeOf('function');
  queries.length = 0;
  await getSkincareAudience(product, '2026-11-06T00:00:00Z');
  expect(queries[4].eq).toHaveBeenCalledWith('consented', true);
  expect(queries[4].contains).not.toHaveBeenCalled();
});
it('refuses unavailable counts instead of reporting zero', async () => {
  state.from.mockImplementation(() => query({ count: null, error: null }));
  await expect(getSkincareAudience(product, '2026-11-03T00:00:00Z')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
});
it('bounds comparison reads to three rows with stable tie ordering and preserves requested order', async () => {
  const rows = ['a', 'b', 'c'].map(id => ({ id, name: 'Same name', segment: 'new', size: 'N/A', budget_cents: 1000, consented: true, beauty: { vipEarlyAccess: false } }));
  const request = query({ data: rows, error: null }); state.from.mockReturnValue(request);
  expect((await getSkincareComparisonCustomers(['c', 'a', 'b'])).map(customer => customer.id)).toEqual(['c', 'a', 'b']);
  expect(request.in).toHaveBeenCalledWith('id', ['c', 'a', 'b']);
  expect(request.eq).toHaveBeenCalledWith('org_id', 'northline');
  expect(request.order.mock.calls).toEqual([['name'], ['id']]); expect(request.limit).toHaveBeenCalledWith(3);
});
