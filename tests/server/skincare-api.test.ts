import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, Product } from '../../src/contracts';
import type { Principal } from '../../src/server/auth';
import { getSkincareContext, getSkincareOverview } from '../../src/server/skincare-demo';
const mocks = vi.hoisted(() => ({ customer: vi.fn(), catalog: vi.fn(), customers: vi.fn(), rpc: vi.fn(), context: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: (...args: unknown[]) => mocks.rpc(...args) }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: (...args: unknown[]) => mocks.customer(...args), getCatalog: () => mocks.catalog(), getCustomers: () => mocks.customers() }));
vi.mock('../../src/server/agents/customer-context', () => ({ getCustomerContext: (...args: unknown[]) => mocks.context(...args) }));
const principal: Principal = { orgId: 'northline', role: 'customer', actorId: 'maya', customerId: 'maya', expiresAt: Date.now()+60000 };
const beauty = { routineInterests: ['lip-care'], productPreferences: ['glossy'], vipEarlyAccess: true, source: 'seed', updatedAt: new Date().toISOString() };
const customer: Customer = { id: 'maya', name: 'Maya', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 5000, consented: true, beauty };
const product: Product = { id: 'dew-lip-drop', name: 'Drop', category: 'Lip care', color: 'clear', tags: [], priceCents: 2400, isSale: false, imageHint: '',
 beauty: { routineStep: 'lip', benefits: ['lip-care'], features: ['glossy'], launch: { campaignId: 'dew-drop', earlyAccessAt: new Date(Date.now()-60000).toISOString(), publicReleaseAt: new Date(Date.now()+60000).toISOString() } } };
beforeEach(() => {
 vi.clearAllMocks(); process.env.AMBASSADORS_AUTH_MODE='local'; process.env.AMBASSADORS_LOCAL_DEMO='true'; process.env.AMBASSADORS_DEMO_SCENARIO='skincare';
 mocks.customer.mockResolvedValue(customer); mocks.catalog.mockResolvedValue([product]);
});
describe('skincare context access', () => {
 it('derives a customer selection from its authenticated principal', async () => {
  expect(await getSkincareContext(principal)).toMatchObject({ active: true, customerId: 'maya', access: { eligible: true } });
  expect(mocks.customer).toHaveBeenCalledWith('maya');
 });
 it('rejects another customer before loading the catalog or profile', async () => {
  await expect(getSkincareContext(principal, 'jordan')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.catalog).not.toHaveBeenCalled(); expect(mocks.customer).not.toHaveBeenCalled();
 });
 it('rejects customer access to the audience overview', async () => {
  await expect(getSkincareOverview(principal)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  expect(mocks.rpc).not.toHaveBeenCalled();
 });
 it('returns an honest inactive context for the apparel scenario', async () => {
  process.env.AMBASSADORS_DEMO_SCENARIO='apparel';
  expect(await getSkincareContext(principal)).toEqual({ active: false, brand: null, campaign: null, customerId: 'maya', access: null });
  expect(mocks.catalog).not.toHaveBeenCalled();
 });
 it('does not fabricate a context when the launch data is missing', async () => {
  mocks.catalog.mockResolvedValue([]);
  await expect(getSkincareContext(principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
 });
});
