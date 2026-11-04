import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, Product } from '../../src/contracts';
import type { Principal } from '../../src/server/auth';

const m = vi.hoisted(() => ({ configured: true, operational: true, hosted: false, launch: vi.fn(), inventory: vi.fn(), customer: vi.fn(), customers: vi.fn(), audience: vi.fn(), context: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/runtime', () => ({ operationalRuntimeEnabled: () => m.operational, hostedPilotEnabled: () => m.hosted }));
vi.mock('../../src/server/repositories/reads', () => ({
  getCurrentSkincareLaunchProduct: () => m.launch(),
  getCatalogWithStock: () => m.inventory(),
  getCustomer: (...args: unknown[]) => m.customer(...args),
  getSkincareAudience: (...args: unknown[]) => m.audience(...args),
  getSkincareComparisonCustomers: (...args: unknown[]) => m.customers(...args),
}));
vi.mock('../../src/server/agents/customer-context', () => ({ getCustomerContext: (...args: unknown[]) => m.context(...args) }));

import { getSkincareOverview, getSkincarePromotionOverview } from '../../src/server/skincare-demo';

const staff: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const product: Product = {
  id: 'dew-lip-drop', name: 'Everyday Lip Veil', category: 'Lip care', color: 'clear', tags: ['lip-care'], priceCents: 2400, isSale: false, imageHint: 'lip veil',
  beauty: { routineStep: 'lip', benefits: ['hydration'], features: ['fragrance-free'], launch: { campaignId: 'dew-drop', earlyAccessAt: '2026-11-01T00:00:00Z', publicReleaseAt: '2026-11-05T00:00:00Z' } },
};
const customer = (id: string): Customer => ({ id, name: id === 'maya' ? 'Maya' : 'Jordan', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 8000, consented: true,
  beauty: { routineInterests: ['hydration'], productPreferences: ['fragrance-free'], vipEarlyAccess: id === 'maya', source: 'fixture', updatedAt: '2026-11-01T00:00:00Z' } });
const recommendations = Array.from({ length: 5 }, (_, index) => ({ product: { ...product, id: `pick-${index}` }, score: 100 - index, reason: `Fixture recommendation ${index}` }));

beforeEach(() => {
  vi.clearAllMocks();
  m.configured = true; m.operational = true; m.hosted = false;
  vi.stubEnv('AMBASSADORS_DEMO_SCENARIO', 'skincare');
  m.launch.mockResolvedValue(product);
  m.inventory.mockResolvedValue([{ product, onlineQty: 1, storeQty: 1 }]);
  m.audience.mockResolvedValue({ total: 12, vip: 4, returning: 4, new: 4, eligible: 4 });
  m.customers.mockResolvedValue([customer('maya'), customer('jordan')]);
  m.context.mockResolvedValue({ recommendations });
  m.rpc.mockResolvedValue({ scenarioStartedAt: '2026-11-01T00:00:00Z', outcomes: { seedHistoryOrders: 2, completedOrders: 1, revenueCents: 2400, resolvedCases: 0, playbookReuses: 0, receipts: [] } });
});
afterEach(() => vi.unstubAllEnvs());

describe('bounded skincare promotion overview', () => {
  it('returns only bounded promotion preparation and never reads outcome state', async () => {
    const result = await getSkincarePromotionOverview(staff, { customerIds: ['jordan', 'maya'] });
    expect(result).toMatchObject({ brand: { name: 'Dew Edit', fictional: true }, campaign: { id: 'dew-drop' }, audience: { total: 12 }, comparison: { limit: 3, total: 12, hasMore: true } });
    expect(result.customers).toHaveLength(2);
    expect(result.customers.every(row => row.recommendations.length <= 3)).toBe(true);
    expect(result).not.toHaveProperty('outcomes');
    expect(result).not.toHaveProperty('scenarioStartedAt');
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.launch).toHaveBeenCalledExactlyOnceWith();
    expect(m.inventory).toHaveBeenCalledExactlyOnceWith();
    expect(m.customers).toHaveBeenCalledWith(['jordan', 'maya']);
  });

  it('shares one request-local inventory snapshot across three previews and refreshes it next request', async () => {
    const firstInventory = [{ product, onlineQty: 1, storeQty: 1 }];
    const secondInventory = [{ product: { ...product }, onlineQty: 0, storeQty: 4 }];
    m.customers.mockResolvedValue([customer('maya'), customer('jordan'), customer('priya')]);
    m.inventory.mockReset().mockResolvedValueOnce(firstInventory).mockResolvedValueOnce(secondInventory);
    m.context.mockImplementation(async (_principal: unknown, id: string) => ({
      recommendations: [{ product: { ...product, id: `pick-${id}` }, score: 10, reason: `${id} recommendation` }],
    }));

    const first = await getSkincarePromotionOverview(staff, { customerIds: ['maya', 'jordan', 'priya'] });
    expect(first.customers.map(row => row.customer.id)).toEqual(['maya', 'jordan', 'priya']);
    expect(first.customers.map(row => row.recommendations[0]?.product.id)).toEqual(['pick-maya', 'pick-jordan', 'pick-priya']);
    expect(m.inventory).toHaveBeenCalledExactlyOnceWith();
    expect(m.context.mock.calls.slice(0, 3).every(call => call[2] === firstInventory)).toBe(true);
    expect(m.context.mock.calls.slice(0, 3).map(call => call[2][0].onlineQty)).toEqual([1, 1, 1]);

    firstInventory[0]!.onlineQty = 99;
    const second = await getSkincarePromotionOverview(staff, { customerIds: ['priya', 'maya', 'jordan'] });
    expect(second.customers.map(row => row.customer.id)).toEqual(['maya', 'jordan', 'priya']);
    expect(m.inventory).toHaveBeenCalledTimes(2);
    expect(m.context.mock.calls.slice(3, 6).every(call => call[2] === secondInventory)).toBe(true);
    expect(m.context.mock.calls.slice(3, 6).every(call => call[2] !== firstInventory)).toBe(true);
    expect(m.context.mock.calls.slice(3, 6).map(call => call[2][0].onlineQty)).toEqual([0, 0, 0]);
  });

  it('supports count-only preparation without preview fanout and preserves hosted runtime behavior', async () => {
    const result = await getSkincarePromotionOverview(staff, { includePreviews: false });
    expect(result.customers).toEqual([]);
    expect(result.comparison).toEqual({ limit: 3, total: 12, hasMore: true });
    expect(m.customers).not.toHaveBeenCalled();
    expect(m.context).not.toHaveBeenCalled();
    expect(m.inventory).not.toHaveBeenCalled();

    m.hosted = true;
    vi.stubEnv('AMBASSADORS_DEMO_SCENARIO', 'apparel');
    await expect(getSkincarePromotionOverview(staff, { includePreviews: false })).resolves.toMatchObject({ campaign: { id: 'dew-drop' } });
  });

  it('keeps the legacy overview outcome RPC and complete shape intact', async () => {
    const result = await getSkincareOverview(staff, { customerIds: ['maya'], includePreviews: false });
    expect(result).toHaveProperty('outcomes');
    expect(result).toHaveProperty('scenarioStartedAt', '2026-11-01T00:00:00Z');
    expect(result.customers).toEqual([]);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_skincare_state', { p_org: 'northline', p_actor: 'operator_demo' });
  });

  it('rejects invalid scopes, staff roles, tenants, and unavailable runtime before reads', async () => {
    for (const options of [{ customerIds: ['a', 'b', 'c', 'd'] }, { customerIds: ['maya', 'maya'] }, { customerIds: ['bad,id'] }]) {
      await expect(getSkincarePromotionOverview(staff, options)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await expect(getSkincarePromotionOverview({ ...staff, role: 'customer', customerId: 'maya' }, {})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getSkincarePromotionOverview({ ...staff, orgId: 'other-org' as 'northline' }, {})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    m.configured = false;
    await expect(getSkincarePromotionOverview(staff, {})).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.launch).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('fails closed when local scenario selection is not skincare', async () => {
    vi.stubEnv('AMBASSADORS_DEMO_SCENARIO', 'apparel');
    await expect(getSkincarePromotionOverview(staff, {})).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.launch).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
