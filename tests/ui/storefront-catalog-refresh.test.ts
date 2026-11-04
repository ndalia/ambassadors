// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import { usePortalAvailability } from '../../src/lib/client/use-portal-availability';
import type { CustomerContextView, PortalCatalogAvailability, Product } from '../../src/contracts';
const navigation = vi.hoisted(() => ({ customerId: 'maya', push: vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: navigation.customerId }), useRouter: () => navigation }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => null }));
let stock: PortalCatalogAvailability['products']; let stockError: boolean; let deferStock: ((customerId: string) => Promise<Response>) | null; let allowPurchase: boolean; let loseOrderResponse: boolean;
let catalog: Product[]; let deferCatalog: (() => Promise<Response>) | null; let portalCustomers: { id: string; name: string }[]; const fetchMock = vi.fn(); let root: Root; let container: HTMLDivElement; let oldModal: PropertyDescriptor | undefined; let oldScroll: PropertyDescriptor | undefined;
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
function context(id: string): CustomerContextView { return { customer: { id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true }, notes: '', revision: 0, feedbackRevision: 0, updatedAt: '', source: 'manual', messagePreference: 'proactive', purchaseHistory: [], recommendations: catalog.map((product) => ({ product, score: 80, reason: 'Current saved-context match.', factors: { style: 10, color: 10, budget: 10, stock: 10, sale: 0, feedback: 0 } })) }; }
async function render() { await act(async () => root.render(createElement(CustomerStorefront))); }
async function click(label: string) { await act(async () => { const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent?.trim() === label); if (!button) throw new Error('Missing ' + label); button.click(); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); sessionStorage.clear(); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); navigation.customerId = 'maya'; portalCustomers = [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }]; catalog = [{ id: 'cardigan', name: 'Soft Cardigan', category: 'Knitwear', color: 'cream', tags: ['minimal'], priceCents: 6800, isSale: false, imageHint: '' }]; deferCatalog = null; stock = [{ productId: 'cardigan', onlineAvailable: true, storeAvailable: true }]; stockError = false; deferStock = null; allowPurchase = false; loseOrderResponse = false; fetchMock.mockReset();
  fetchMock.mockImplementation((path: string, input: RequestInit) => {
    if (path === '/api/portal/session') return ok({ customerId: JSON.parse(input.body as string).customerId, role: 'customer', expiresAt: '', simulated: true });
    if (path.startsWith('/api/portal/catalog-availability?')) { const customerId = new URLSearchParams(path.split('?')[1]).get('customerId')!; return deferStock ? deferStock(customerId) : stockError ? new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'Availability source unavailable' } }), { status: 503 }) : ok({ customerId, checkedAt: '2026-10-29T18:00:00Z', products: stock }); }
    if (path.startsWith('/api/portal/order-requests?')) { const entry = Object.fromEntries(new URLSearchParams(path.split('?')[1])); return ok({ ...entry, checkedAt: '2026-10-29T18:00:00Z', closure: null, recordedState: 'completed', current: { orderId: 'order-1', runId: 'run-1', state: 'completed', totalCents: 6800, receipt: { id: 'receipt-1', productId: entry.productId, runId: 'run-1', totalCents: 6800, status: 'completed', simulated: true, kind: 'simulated_order', completedAt: '2026-10-29T18:00:00Z' } } }); }
    if (path === '/api/portal/catalog') return deferCatalog ? deferCatalog() : ok(catalog);
    if (path === '/api/portal/customers') return ok(portalCustomers);
    if (path.startsWith('/api/portal/customer?')) return ok(context(new URLSearchParams(path.split('?')[1]).get('customerId')!));
    if (path.startsWith('/api/portal/recommendation-feedback?')) return ok({ customerId: new URLSearchParams(path.split('?')[1]).get('customerId'), revision: 0, feedback: [] });
    if (path === '/api/portal/consents' && allowPurchase) { const body = JSON.parse(input.body as string); return ok({ customerId: body.customerId, productId: body.productId, maxPriceCents: body.maxPriceCents, authorizationToken: 'test-only-approval', expiresAt: '2026-10-29T21:00:00Z', simulated: true }); }
    if (path === '/api/portal/orders' && allowPurchase) { if (loseOrderResponse) { loseOrderResponse = false; throw new TypeError('Response disconnected'); } return ok({ order: { run: { id: 'run-1', customerId: navigation.customerId, state: 'completed' }, orderId: 'order-1', receipt: { id: 'receipt-1', productId: 'cardigan', runId: 'run-1', totalCents: 6800, status: 'completed', simulated: true, kind: 'simulated_order', completedAt: '2026-10-29T18:00:00Z' } } }); }
    if (path === '/api/portal/consents') return new Response(JSON.stringify({ ok: false, error: { code: 'CONSENT_REQUIRED', message: 'The price changed. Confirm the current price before purchasing.' } }), { status: 409 });
    throw new Error('Unexpected ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  oldModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal'); Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } }); oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'); Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() }); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); if (oldModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', oldModal); else delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).showModal; if (oldScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', oldScroll); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView; });
it('refreshes the normal collection price alongside its existing context refresh without a page reload', async () => {
  await render(); await click('Explore all pieces'); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$68.00'); const initial = fetchMock.mock.calls.filter(([path]) => path === '/api/portal/catalog').length; catalog[0].priceCents = 7200; catalog[0].isSale = true; catalog[0].tags = ['classic']; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); expect(fetchMock.mock.calls.filter(([path]) => path === '/api/portal/catalog').length).toBe(initial + 1); expect(fetchMock.mock.calls.filter(([, input]) => input.method === 'POST').every(([path]) => path === '/api/portal/session')).toBe(true);
});

it('keeps the local storefront picker bounded and preserves a selected customer outside seeded choices', async () => {
  portalCustomers = Array.from({ length: 10012 }, (_, index) => ({ id: 'fixture-' + index, name: 'Fixture ' + index }));
  navigation.customerId = 'fixture-10011';
  await render();
  const picker = container.querySelector<HTMLSelectElement>('.shop-customer-switch select');
  expect(picker?.value).toBe('fixture-10011');
  expect(picker?.options.length).toBe(4);
  expect(fetchMock.mock.calls.some(([path]) => path === '/api/portal/customers')).toBe(false);
});
it('preserves an open checkout product and checkbox, and never silently expands the authorized amount after a price update', async () => {
  await render(); await click('Explore all pieces'); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!.click()); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true); catalog[0].priceCents = 7200; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); expect(container.querySelector('dialog')?.textContent).toContain('$68.00'); expect(container.querySelector('dialog')?.textContent).not.toContain('$72.00'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true);
  await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); const consent = fetchMock.mock.calls.find(([path]) => path === '/api/portal/consents')!; expect(JSON.parse(consent[1].body)).toMatchObject({ productId: 'cardigan', maxPriceCents: 6800 }); expect(container.querySelector('dialog')?.textContent).toContain('The price changed'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(false); expect(fetchMock.mock.calls.some(([path]) => path === '/api/portal/orders')).toBe(false);
});
it('discards a delayed old-customer catalog read instead of rolling back the new customer collection', async () => {
  await render(); await click('Explore all pieces'); let finish!: (response: Response) => void; const old = structuredClone(catalog); deferCatalog = () => new Promise<Response>((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); deferCatalog = null; catalog[0].priceCents = 7200; navigation.customerId = 'jordan'; await render(); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); await act(async () => finish(ok(old))); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); expect(container.querySelector('.shop-product-title')?.textContent).not.toContain('$68.00'); expect(container.querySelector('h1')?.textContent).toContain('Jordan');
});

it('shows online/store/unknown availability and blocks only fresh entry when stock is zero or unavailable', async () => {
  await render(); expect(container.querySelector('.shop-availability')?.textContent).toContain('Online available'); expect(container.textContent).toContain('Stock is not reserved');
  stock = [{ productId: 'cardigan', onlineAvailable: false, storeAvailable: true }]; await click('Refresh availability'); expect(container.querySelector('.shop-availability')?.textContent).toContain('Store stock available'); expect(container.textContent).toContain('Store fulfillment may need team review'); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(false);
  stock = [{ productId: 'cardigan', onlineAvailable: false, storeAvailable: false }]; await click('Refresh availability'); expect(container.querySelector('.shop-availability')?.textContent).toContain('Out of stock'); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true);
  stockError = true; await click('Refresh availability'); expect(container.querySelector('.shop-availability')?.textContent).toBe('Availability unavailable'); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true); expect(container.textContent).toContain('Your purchase history'); expect(container.querySelector('.shop-purchase-history')).not.toBeNull();
  expect(fetchMock.mock.calls.filter(([, input]) => input.method === 'POST').every(([path]) => path === '/api/portal/session')).toBe(true);
});
it('preserves an open confirmation across zero and unknown stock refresh without changing the item or approval', async () => {
  await render(); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click());
  stock = [{ productId: 'cardigan', onlineAvailable: false, storeAvailable: false }]; catalog[0].priceCents = 7200; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(container.querySelector('dialog')?.textContent).toContain('$68.00'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true); expect(container.querySelector<HTMLButtonElement>('dialog button[type="submit"]')?.disabled).toBe(false);
  stockError = true; await click('Refresh availability'); expect(container.querySelector('dialog')?.textContent).toContain('$68.00'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true);
  expect(fetchMock.mock.calls.some(([path]) => path === '/api/portal/consents' || path === '/api/portal/orders')).toBe(false);
});
it.each([false, true])('recovers the same submitted order after %s availability failure without minting another approval or changing amount', async (unknown) => {
  allowPurchase = true; loseOrderResponse = true; await render(); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click());
  await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const originalOrder = fetchMock.mock.calls.find(([path]) => path === '/api/portal/orders')![1].body; expect(container.querySelector('dialog')?.textContent).toContain('Response disconnected');
  stock = [{ productId: 'cardigan', onlineAvailable: false, storeAvailable: false }]; stockError = unknown; catalog[0].priceCents = 7200; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close confirmation"]')!.click()); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.textContent).toContain('Check previous order'); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(false);
  await click('Check previous order');
  const orders = fetchMock.mock.calls.filter(([path]) => path === '/api/portal/orders'); expect(orders).toHaveLength(1); expect(orders[0][1].body).toBe(originalOrder); expect(fetchMock.mock.calls.filter(([path]) => path === '/api/portal/consents')).toHaveLength(1); expect(container.querySelector('[aria-label="Recovered order outcome"]')?.textContent).toContain('receipt-1');
});
it('discards old-customer availability responses and fails closed for omitted products', async () => {
  await render(); let finish!: (response: Response) => void; deferStock = () => new Promise<Response>((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  navigation.customerId = 'jordan'; deferStock = null; stock = []; await render(); expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true);
  await act(async () => finish(ok({ customerId: 'maya', checkedAt: '2026-10-29T18:00:00Z', products: [{ productId: 'cardigan', onlineAvailable: true, storeAvailable: true }] })));
  expect(container.querySelector<HTMLButtonElement>('.shop-buy')?.disabled).toBe(true); expect(container.querySelector('.shop-availability')?.textContent).toBe('Availability unavailable'); expect(container.querySelector('h1')?.textContent).toContain('Jordan');
});
it('does not overlap availability polls or read a hidden tab and refreshes on return', async () => {
  await render(); const count = () => fetchMock.mock.calls.filter(([path]) => path.startsWith('/api/portal/catalog-availability?')).length; const before = count(); let finish!: (response: Response) => void;
  deferStock = () => new Promise<Response>((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(count()).toBe(before + 1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); deferStock = null; await act(async () => finish(ok({ customerId: 'maya', checkedAt: '2026-10-29T18:00:00Z', products: stock }))); await act(async () => { await vi.advanceTimersByTimeAsync(15000); }); expect(count()).toBe(before + 1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); await act(async () => document.dispatchEvent(new Event('visibilitychange'))); expect(count()).toBe(before + 2);
});

it('captures the newly approved amount after consent recovery before preserving an uncertain submitted order', async () => {
  await render(); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click());
  await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(container.querySelector('dialog')?.textContent).toContain('The price changed'); await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close confirmation"]')!.click());
  catalog[0].priceCents = 7200; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); allowPurchase = true; loseOrderResponse = true;
  await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click()); await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close confirmation"]')!.click()); stockError = true; catalog[0].priceCents = 7600; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await click('Check previous order'); expect(container.querySelector('[aria-label="Recovered order outcome"]')?.textContent).toContain('receipt-1'); expect(fetchMock.mock.calls.filter(([path]) => path === '/api/portal/orders')).toHaveLength(1);
});

it('queues the StrictMode availability replacement read without overlapping the discarded first request', async () => {
  let finish!: (response: Response) => void; deferStock = () => new Promise<Response>((resolve) => { finish = resolve; });
  function Probe() { const value = usePortalAvailability('maya', true); return createElement('p', null, value.snapshot?.products[0]?.onlineAvailable ? 'Online available' : 'Unknown'); }
  await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))));
  const calls = () => fetchMock.mock.calls.filter(([path]) => path.startsWith('/api/portal/catalog-availability?')).length; expect(calls()).toBe(1);
  deferStock = null; await act(async () => finish(ok({ customerId: 'maya', checkedAt: '2026-10-29T18:00:00Z', products: stock })));
  expect(calls()).toBe(2); expect(container.textContent).toContain('Online available');
});

it('keeps an uncertain submitted order recoverable after its product leaves recommendations and catalog', async () => {
  allowPurchase = true; loseOrderResponse = true; await render(); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input')!.click());
  await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const originalOrder = fetchMock.mock.calls.find(([path]) => path === '/api/portal/orders')![1].body;
  catalog = []; stock = []; await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close confirmation"]')!.click()); expect(container.querySelectorAll('.shop-product')).toHaveLength(0);
  const recovery = container.querySelector('[aria-label="Saved order requests"]'); expect(recovery?.textContent).toContain('Previously requested item'); expect(recovery?.textContent).toContain('Neither action submits a purchase');
  await click('Check saved outcome');
  const orders = fetchMock.mock.calls.filter(([path]) => path === '/api/portal/orders'); expect(orders).toHaveLength(1); expect(orders[0][1].body).toBe(originalOrder); expect(fetchMock.mock.calls.filter(([path]) => path === '/api/portal/consents')).toHaveLength(1); expect(container.querySelector('[aria-label="Recovered order outcome"]')?.textContent).toContain('receipt-1');
});
