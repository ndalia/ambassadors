import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, Product } from '../../src/contracts';
import type { Principal } from '../../src/server/auth';
import { getSkincareContext, getSkincareOverview } from '../../src/server/skincare-demo';
const mocks = vi.hoisted(() => ({ customer: vi.fn(), launch: vi.fn(), inventory: vi.fn(), customers: vi.fn(), audience: vi.fn(), rpc: vi.fn(), context: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: (...args: unknown[]) => mocks.rpc(...args) }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: (...args: unknown[]) => mocks.customer(...args), getCurrentSkincareLaunchProduct: () => mocks.launch(), getCatalogWithStock: () => mocks.inventory(), getSkincareComparisonCustomers: (...args: unknown[]) => mocks.customers(...args), getSkincareAudience: (...args: unknown[]) => mocks.audience(...args) }));
vi.mock('../../src/server/agents/customer-context', () => ({ getCustomerContext: (...args: unknown[]) => mocks.context(...args) }));
const principal: Principal = { orgId: 'northline', role: 'customer', actorId: 'maya', customerId: 'maya', expiresAt: Date.now()+60000 };
const beauty = { routineInterests: ['lip-care'], productPreferences: ['glossy'], vipEarlyAccess: true, source: 'seed', updatedAt: new Date().toISOString() };
const customer: Customer = { id: 'maya', name: 'Maya', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 5000, consented: true, beauty };
const product: Product = { id: 'dew-lip-drop', name: 'Drop', category: 'Lip care', color: 'clear', tags: [], priceCents: 2400, isSale: false, imageHint: '',
 beauty: { routineStep: 'lip', benefits: ['lip-care'], features: ['glossy'], launch: { campaignId: 'dew-drop', earlyAccessAt: new Date(Date.now()-60000).toISOString(), publicReleaseAt: new Date(Date.now()+60000).toISOString() } } };
beforeEach(() => {
 vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE','local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO','true'); vi.stubEnv('AMBASSADORS_DEMO_SCENARIO','skincare'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED','false');
 mocks.audience.mockResolvedValue({ total: 12, vip: 4, new: 4, returning: 4, eligible: 4 }); mocks.customer.mockResolvedValue(customer); mocks.launch.mockResolvedValue(product); mocks.inventory.mockResolvedValue([{ product, onlineQty: 1, storeQty: 1 }]);
});
afterEach(() => vi.unstubAllEnvs());
describe('skincare context access', () => {
 it('derives a customer selection from its authenticated principal', async () => {
  expect(await getSkincareContext(principal)).toMatchObject({ active: true, customerId: 'maya', access: { eligible: true } });
  expect(mocks.customer).toHaveBeenCalledWith('maya');
 });
 it('rejects another customer before loading the catalog or profile', async () => {
  await expect(getSkincareContext(principal, 'jordan')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.launch).not.toHaveBeenCalled(); expect(mocks.customer).not.toHaveBeenCalled();
 });
 it('rejects customer access to the audience overview', async () => {
  await expect(getSkincareOverview(principal)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.rpc).not.toHaveBeenCalled();
 });
 it('returns an honest inactive context for the apparel scenario', async () => {
  process.env.AMBASSADORS_DEMO_SCENARIO='apparel';
  expect(await getSkincareContext(principal)).toEqual({ active: false, brand: null, campaign: null, customerId: 'maya', access: null });
  expect(mocks.launch).not.toHaveBeenCalled();
 });
 it('does not fabricate a context when the launch data is missing', async () => {
  mocks.launch.mockResolvedValue(null);
  await expect(getSkincareContext(principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
 });
});

describe('hosted persisted Dew Edit scenario', () => {
 const staff: Principal = { orgId: 'northline', actorId: 'operator_demo', role: 'operator', expiresAt: Date.now()+60000 };
 function hosted() {
  vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO','false');
  vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED','true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN','https://invited.example.test');
  vi.stubEnv('AMBASSADORS_DEMO_SCENARIO','');
 }
 it('serves owned active context and VIP access without the local scenario flag', async () => {
  hosted();
  expect(await getSkincareContext(principal)).toMatchObject({ active: true, customerId: 'maya', brand: { name: 'Dew Edit' }, campaign: { id: 'dew-drop' }, access: { eligible: true, reason: 'VIP_EARLY_ACCESS' } });
 });
 it('computes the saved 12-customer audience and three distinct canonical previews', async () => {
  hosted();
  const audience: Customer[] = Array.from({ length: 12 }, (_, index) => ({ ...customer, id: index===0 ? 'maya' : index===1 ? 'jordan' : index===2 ? 'priya' : `saved-customer-${index}`, segment: index>=8 ? 'new' : 'loyal', beauty: { ...beauty, vipEarlyAccess: index<4 } }));
  mocks.customers.mockResolvedValue(audience.slice(0, 3));
  mocks.rpc.mockResolvedValue({ scenarioStartedAt: new Date().toISOString(), outcomes: { seedHistoryOrders: 2, completedOrders: 0, revenueCents: 0, resolvedCases: 0, playbookReuses: 0, receipts: [] } });
  mocks.context.mockImplementation(async (_principal, customerId) => ({ recommendations: [{ product: { ...product, id: `canonical-pick-${customerId}` }, score: 20, reason: `Saved preferences for ${customerId}.` }] }));
  const value = await getSkincareOverview(staff);
  expect(mocks.context).toHaveBeenCalledTimes(3);
  expect(value.comparison).toEqual({ limit: 3, total: 12, hasMore: true });
  expect(value.audience).toEqual({ total: 12, vip: 4, new: 4, returning: 4, eligible: 4 });
  expect(value.customers.slice(0,3).map(row => row.recommendations[0]?.product.id)).toEqual(['canonical-pick-maya','canonical-pick-jordan','canonical-pick-priya']);
  expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_skincare_state', { p_org: 'northline', p_actor: 'operator_demo' });
 });
 it('does not invent a hosted launch when canonical catalog or persisted scenario is missing', async () => {
  hosted(); mocks.launch.mockResolvedValue(null);
  expect(await getSkincareContext(principal)).toMatchObject({ active: false, campaign: null, access: null });
  await expect(getSkincareOverview(staff)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  expect(mocks.customers).not.toHaveBeenCalled();
  mocks.launch.mockResolvedValue(product); mocks.rpc.mockRejectedValue({ code: 'NOT_CONFIGURED' });
  await expect(getSkincareOverview(staff)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  expect(mocks.customers).not.toHaveBeenCalled();
 });
 it('preserves customer ownership and staff-only overview in hosted mode', async () => {
  hosted();
  await expect(getSkincareContext(principal, 'jordan')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await expect(getSkincareOverview(principal)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.launch).not.toHaveBeenCalled();
 });
});

it('returns organization counts without customer recommendation fanout for analytics', async () => {
 const staff: Principal = { orgId: 'northline', actorId: 'operator_demo', role: 'operator', expiresAt: Date.now()+60000 };
 mocks.rpc.mockResolvedValue({ scenarioStartedAt: new Date().toISOString(), outcomes: { seedHistoryOrders: 0, completedOrders: 0, revenueCents: 0, resolvedCases: 0, playbookReuses: 0, receipts: [] } });
 const value = await getSkincareOverview(staff, { includePreviews: false });
 expect(value.customers).toEqual([]); expect(value.audience.total).toBe(12);
 expect(mocks.customers).not.toHaveBeenCalled(); expect(mocks.context).not.toHaveBeenCalled();
});
it('rejects oversized, duplicate and malformed comparison selections before any reads', async () => {
 const staff: Principal = { orgId: 'northline', actorId: 'operator_demo', role: 'operator', expiresAt: Date.now()+60000 };
 for (const customerIds of [['a','b','c','d'], ['maya','maya'], ['foreign,org']]) {
  await expect(getSkincareOverview(staff, { customerIds })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
 }
 expect(mocks.launch).not.toHaveBeenCalled(); expect(mocks.rpc).not.toHaveBeenCalled();
});
