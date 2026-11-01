// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import type { CustomerContextView, PortalOrderResult, Product, SkincareContext } from '../../src/contracts';

const state = vi.hoisted(() => ({ id: 'maya', getAccess: vi.fn(), openSession: vi.fn(), online: true, reserve: true, purchase: vi.fn(), refresh: vi.fn(), result: null as PortalOrderResult | null }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: state.id }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: ({ onPurchased }: { onPurchased: (result: PortalOrderResult) => void }) => state.result ? createElement('button', { onClick: () => onPurchased(state.result!) }, 'Apply saved receipt') : null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/PortalOrderHistory', () => ({ PortalOrderHistory: () => null }));
vi.mock('../../src/components/PortalOrderRequests', () => ({ PortalOrderRequests: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => null }));
vi.mock('../../src/components/RecommendationFeedback', () => ({ PortalRecommendationFeedback: () => null, FeedbackProductActions: () => null }));
vi.mock('../../src/lib/client/use-portal-availability', () => ({ usePortalAvailability: () => ({ loading: false, error: null, snapshot: { checkedAt: '2026-10-31T19:00:00Z', products: [{ productId: 'dew-lip-drop', onlineAvailable: state.online, storeAvailable: state.reserve }] }, refresh: state.refresh }) }));
vi.mock('../../src/lib/client/use-portal-recommendation-feedback', () => ({ usePortalRecommendationFeedback: () => ({ ready: true, available: true, busy: false, refreshing: false, readError: null, workspace: { customerId: state.id, revision: 0, feedback: [] }, refresh: state.refresh }) }));
vi.mock('../../src/lib/client/use-portal-order-recovery', () => ({ usePortalOrderRecovery: () => ({ entries: [], outcomes: [], blocksProduct: () => false, busyKeys: [], journal: {}, refresh: state.refresh }) }));
const stamp = '2026-10-31T19:00:00Z';
const product: Product = { id: 'dew-lip-drop', name: 'Cushion Lip Veil', category: 'Lip care', color: '', tags: [], priceCents: 2400, isSale: false, imageHint: '', beauty: { routineStep: 'lip', benefits: ['hydration'], features: ['fragrance-free'], launch: { campaignId: 'dew-drop', earlyAccessAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z' } } };
function profile(id: string): CustomerContextView { return { customer: { id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 9000, consented: true, beauty: { routineInterests: ['hydration'], productPreferences: ['fragrance-free'], vipEarlyAccess: id === 'maya', source: 'customer_confirmation', updatedAt: stamp } }, notes: '', revision: 0, feedbackRevision: 0, updatedAt: stamp, source: 'seeded', messagePreference: 'proactive', purchaseHistory: [], recommendations: [{ product, score: 80, reason: 'Matches hydration preferences.', factors: { style: 0, color: 0, budget: 18, sale: 0, stock: 8, feedback: 0 } }] }; }
function access(id: string, eligible = id === 'maya'): SkincareContext { return { active: true, brand: { name: 'Dew Edit', fictional: true }, campaign: { id: 'dew-drop', title: 'The Dew Drop', productId: product.id, earlyAccessAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z' }, customerId: id, access: { campaignId: 'dew-drop', productId: product.id, opensAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z', vipEligible: eligible, eligible, reason: eligible ? 'VIP_EARLY_ACCESS' : 'NOT_RELEASED', checkedAt: stamp } }; }
vi.mock('../../src/lib/client/portal-api', () => ({ openPortalSession: state.openSession, getPortalCustomer: async (id: string) => profile(id), getPortalCatalog: async () => [product], getPortalCustomers: async () => [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }], getPortalSkincareContext: state.getAccess, purchasePortalProduct: state.purchase, updatePortalPreferences: vi.fn() }));
let root: Root, container: HTMLDivElement;
async function render() { await act(async () => root.render(createElement(CustomerStorefront))); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); state.id = 'maya'; state.online = true; state.reserve = true; state.openSession.mockReset(); state.openSession.mockImplementation(async (id: string) => ({ customerId: id })); state.getAccess.mockReset(); state.getAccess.mockImplementation(async (id: string) => access(id)); state.purchase.mockReset(); state.result = null; container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('uses skincare preferences and verified VIP access without apparel terminology', async () => {
  await render(); expect(container.textContent).toContain('DEW EDIT'); expect(container.textContent).toContain('fragrance-free'); expect(container.textContent).toContain('A little earlier. Just for you.');
  expect(container.querySelector('#shop-message-preference')).not.toBeNull();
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


function receiptResult(confirmation: PortalOrderResult['confirmation'], outreach: PortalOrderResult['outreach']): PortalOrderResult {
  return { order: { orderId: 'order-1', run: { id: 'run-1', customerId: 'maya', state: 'completed', task: 'Purchase', events: [] }, receipt: { id: 'receipt-1', runId: 'run-1', kind: 'simulated_order', completedAt: stamp, simulated: true, totalCents: 2400, status: 'completed', productId: product.id } }, confirmation, outreach };
}
async function showReceipt() {
  await render();
  await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Apply saved receipt')!.click());
  return container.querySelector<HTMLElement>('.shop-order-result')!;
}
it('shows one clear receipt without exposing duplicate skipped messaging configuration reasons', async () => {
  const skipped = { status: 'skipped' as const, reason: 'Telegram contact changed or is not configured.' };
  state.result = receiptResult(skipped, skipped);
  const receipt = await showReceipt();
  expect(receipt.textContent).toContain('Your order is confirmed.'); expect(receipt.textContent).toContain('Simulated purchase · no payment was taken.'); expect(receipt.textContent).toContain('receipt-1');
  expect(receipt.textContent).not.toContain('contact changed'); expect(receipt.textContent).not.toContain('not configured'); expect(receipt.querySelectorAll('.shop-message-status')).toHaveLength(0);
});
it('describes provider acceptance without claiming message delivery or reading', async () => {
  state.result = receiptResult({ status: 'accepted' }, { status: 'accepted' });
  const receipt = await showReceipt();
  expect(receipt.textContent).toContain('Telegram accepted your order update.'); expect(receipt.textContent).toContain('Telegram accepted your Ambassador’s follow-up.'); expect(receipt.textContent).toContain('Delivery and reading are not confirmed.');
  expect(receipt.textContent).not.toMatch(/was delivered|has been delivered|was read/);
});
it('keeps failed or uncertain messaging visible once while retaining the confirmed order', async () => {
  state.result = receiptResult({ status: 'failed', reason: 'PROVIDER_REJECTED' }, { status: 'failed', reason: 'PROVIDER_OUTCOME_UNKNOWN' });
  const receipt = await showReceipt();
  expect(receipt.textContent).toContain('Your order is confirmed.');
  expect(Array.from(receipt.querySelectorAll('.shop-message-status')).map(node => node.textContent)).toEqual(['We couldn’t confirm the Telegram update.']);
  expect(receipt.textContent).not.toContain('PROVIDER_'); expect(receipt.textContent).not.toContain('Telegram accepted');
});

it('shows a neutral collection label while the skincare customer profile is still loading', async () => {
  let finish!: (value: { customerId: string }) => void; state.openSession.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })); await render(); expect(container.textContent).toContain('Explore the collection'); expect(container.textContent).not.toContain('Explore all pieces'); await act(async () => finish({ customerId: 'maya' })); expect(container.textContent).toContain('DEW EDIT');
});
it('warns about reserve review only when online stock is unavailable and reserve stock exists', async () => {
  await render(); expect(container.textContent).toContain('Online available'); expect(container.textContent).not.toContain('Fulfillment may need team review'); state.online = false; await render(); expect(container.textContent).toContain('Available from our reserve location. Fulfillment may need team review.'); state.reserve = false; await render(); expect(container.textContent).not.toContain('Fulfillment may need team review'); expect(state.purchase).not.toHaveBeenCalled();
});
