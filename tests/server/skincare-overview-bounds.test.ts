import { beforeEach, expect, it, vi } from 'vitest';
import type { Product } from '../../src/contracts';
const state = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ getDb: () => ({ from: state.from }), isDbConfigured: () => true, ORG_ID: 'northline', rpc: state.rpc }));
import { getSkincareAudience, getSkincareComparisonCustomers } from '../../src/server/repositories/reads';
const product: Product = { id: 'drop', name: 'Drop', category: 'skincare', color: '', tags: [], priceCents: 1000, isSale: false, imageHint: '', beauty: { routineStep: 'lip', benefits: [], features: [], launch: { campaignId: 'launch', earlyAccessAt: '2026-11-01T00:00:00Z', publicReleaseAt: '2026-11-05T00:00:00Z' } } };
type MockQuery = Record<'select' | 'eq' | 'neq' | 'not' | 'or' | 'contains' | 'in' | 'order' | 'limit', ReturnType<typeof vi.fn>> & { then: (resolve: (value: unknown) => unknown) => Promise<unknown> };
const queries: MockQuery[] = [];
function query(result: Record<string, unknown>) {
  const value = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(), contains: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue(result), then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve) };
  queries.push(value); return value;
}
beforeEach(() => { state.from.mockReset(); state.rpc.mockReset(); queries.length = 0; });
it('uses one tenant-bound aggregate rather than capped directory rows', async () => {
  state.rpc.mockResolvedValue({ total: 10_000, vip: 2000, new: 3000, returning: 5000, eligible: 1500 });
  expect(await getSkincareAudience(product, '2026-11-03T00:00:00Z')).toEqual({ total: 10_000, vip: 2000, new: 3000, returning: 5000, eligible: 1500 });
  expect(state.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_skincare_audience_counts', {
    p_org: 'northline', p_as_of: '2026-11-03T00:00:00.000Z',
    p_early_access_at: '2026-11-01T00:00:00.000Z', p_public_release_at: '2026-11-05T00:00:00.000Z',
  }, { get: true });
  expect(state.from).not.toHaveBeenCalled();
});
it('does not count eligibility before a valid launch, and public eligibility includes all consented beauty customers', async () => {
  state.rpc.mockResolvedValue({ total: 10_000, vip: 2000, new: 3000, returning: 5000, eligible: 0 });
  expect((await getSkincareAudience(product, '2026-10-01T00:00:00Z')).eligible).toBe(0);
  expect(state.rpc).toHaveBeenLastCalledWith('ambassadors_skincare_audience_counts', expect.objectContaining({ p_as_of: '2026-10-01T00:00:00.000Z' }), { get: true });
  state.rpc.mockResolvedValue({ total: 10_000, vip: 2000, new: 3000, returning: 5000, eligible: 10_000 });
  await getSkincareAudience(product, '2026-11-06T00:00:00Z');
  expect(state.rpc).toHaveBeenLastCalledWith('ambassadors_skincare_audience_counts', expect.objectContaining({ p_as_of: '2026-11-06T00:00:00.000Z' }), { get: true });
});
it('refuses malformed aggregate counts instead of reporting zero', async () => {
  state.rpc.mockResolvedValue({ total: 10_000, vip: 10_001, new: 3000, returning: 5000, eligible: 1500 });
  await expect(getSkincareAudience(product, '2026-11-03T00:00:00Z')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
});
it('sends null launch timestamps for invalid launch data so eligibility is zero', async () => {
  state.rpc.mockResolvedValue({ total: 1, vip: 1, new: 0, returning: 0, eligible: 0 });
  await getSkincareAudience({ ...product, beauty: { ...product.beauty!, launch: { ...product.beauty!.launch!, earlyAccessAt: 'not-a-time' } } }, '2026-11-03T00:00:00Z');
  expect(state.rpc).toHaveBeenCalledWith('ambassadors_skincare_audience_counts', expect.objectContaining({ p_early_access_at: null, p_public_release_at: null }));
});
it('bounds comparison reads to three rows with stable tie ordering and preserves requested order', async () => {
  const rows = ['a', 'b', 'c'].map(id => ({ id, name: 'Same name', segment: 'new', size: 'N/A', budget_cents: 1000, consented: true, beauty: { vipEarlyAccess: false } }));
  const request = query({ data: rows, error: null }); state.from.mockReturnValue(request);
  expect((await getSkincareComparisonCustomers(['c', 'a', 'b'])).map(customer => customer.id)).toEqual(['c', 'a', 'b']);
  expect(request.in).toHaveBeenCalledWith('id', ['c', 'a', 'b']);
  expect(request.eq).toHaveBeenCalledWith('org_id', 'northline');
  expect(request.order.mock.calls).toEqual([['name'], ['id']]); expect(request.limit).toHaveBeenCalledWith(3);
});
