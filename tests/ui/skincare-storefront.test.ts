// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import type { CustomerContextView, Product, SkincareContext } from '../../src/contracts';

const state = vi.hoisted(() => ({ id: 'maya', getAccess: vi.fn(), purchase: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: state.id }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/PortalOrderHistory', () => ({ PortalOrderHistory: () => null }));
vi.mock('../../src/components/PortalOrderRequests', () => ({ PortalOrderRequests: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => null }));
vi.mock('../../src/components/RecommendationFeedback', () => ({ PortalRecommendationFeedback: () => null, FeedbackProductActions: () => null }));
vi.mock('../../src/lib/client/use-portal-availability', () => ({ usePortalAvailability: () => ({ loading: false, error: null, snapshot: { checkedAt: '2026-10-31T19:00:00Z', products: [{ productId: 'dew-lip-drop', onlineAvailable: true, storeAvailable: true }] }, refresh: state.refresh }) }));
vi.mock('../../src/lib/client/use-portal-recommendation-feedback', () => ({ usePortalRecommendationFeedback: () => ({ ready: true, available: true, busy: false, refreshing: false, readError: null, workspace: { customerId: state.id, revision: 0, feedback: [] }, refresh: state.refresh }) }));
vi.mock('../../src/lib/client/use-portal-order-recovery', () => ({ usePortalOrderRecovery: () => ({ entries: [], outcomes: [], blocksProduct: () => false, busyKeys: [], journal: {}, refresh: state.refresh }) }));
const stamp = '2026-10-31T19:00:00Z';
const product: Product = { id: 'dew-lip-drop', name: 'Cushion Lip Veil', category: 'Lip care', color: '', tags: [], priceCents: 2400, isSale: false, imageHint: '', beauty: { routineStep: 'lip', benefits: ['hydration'], features: ['fragrance-free'], launch: { campaignId: 'dew-drop', earlyAccessAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z' } } };
function profile(id: string): CustomerContextView { return { customer: { id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 9000, consented: true, beauty: { routineInterests: ['hydration'], productPreferences: ['fragrance-free'], vipEarlyAccess: id === 'maya', source: 'customer_confirmation', updatedAt: stamp } }, notes: '', revision: 0, feedbackRevision: 0, updatedAt: stamp, source: 'seeded', messagePreference: 'proactive', purchaseHistory: [], recommendations: [{ product, score: 80, reason: 'Matches hydration preferences.', factors: { style: 0, color: 0, budget: 18, sale: 0, stock: 8, feedback: 0 } }] }; }
function access(id: string, eligible = id === 'maya'): SkincareContext { return { active: true, brand: { name: 'Dew Edit', fictional: true }, campaign: { id: 'dew-drop', title: 'The Dew Drop', productId: product.id, earlyAccessAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z' }, customerId: id, access: { campaignId: 'dew-drop', productId: product.id, opensAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z', vipEligible: eligible, eligible, reason: eligible ? 'VIP_EARLY_ACCESS' : 'NOT_RELEASED', checkedAt: stamp } }; }
vi.mock('../../src/lib/client/portal-api', () => ({ openPortalSession: async (id: string) => ({ customerId: id }), getPortalCustomer: async (id: string) => profile(id), getPortalCatalog: async () => [product], getPortalCustomers: async () => [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }], getPortalSkincareContext: state.getAccess, purchasePortalProduct: state.purchase, updatePortalPreferences: vi.fn() }));
let root: Root, container: HTMLDivElement;
async function render() { await act(async () => root.render(createElement(CustomerStorefront))); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); state.id = 'maya'; state.getAccess.mockReset(); state.getAccess.mockImplementation(async (id: string) => access(id)); state.purchase.mockReset(); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('uses skincare preferences and verified VIP access without apparel terminology', async () => {
  await render(); expect(container.textContent).toContain('DEW EDIT'); expect(container.textContent).toContain('fragrance-free'); expect(container.textContent).toContain('A little earlier. Just for you.');
  expect(container.textContent).not.toContain('Size N/A'); expect(container.textContent).not.toContain('Buy this piece');
  expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(false); expect(state.purchase).not.toHaveBeenCalled();
});
it('leaves a noneligible new drop locked and displays its public release', async () => {
  state.id = 'jordan'; await render(); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true); expect(container.querySelector('.shop-buy')?.textContent).toContain('Early access unavailable'); expect(container.textContent).toContain('Public release'); expect(state.purchase).not.toHaveBeenCalled();
});
it('fails closed while access is unknown or fails to load, even for a saved VIP profile', async () => {
  let reject!: (reason: Error) => void; state.getAccess.mockReturnValueOnce(new Promise((_resolve, rejectPromise) => { reject = rejectPromise; })); await render();
  expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true);
  await act(async () => { reject(new Error('Access source unavailable')); }); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true); expect(container.textContent).toContain('Access source unavailable');
});
it('never applies a delayed VIP response to another customer', async () => {
  let resolve!: (value: SkincareContext) => void; state.getAccess.mockReturnValueOnce(new Promise(resolvePromise => { resolve = resolvePromise; })); await render(); state.id = 'jordan'; await render();
  await act(async () => { resolve(access('maya')); }); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true); expect(container.textContent).not.toContain('A little earlier. Just for you.');
});
