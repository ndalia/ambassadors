// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import type { CustomerContextView, Product } from '../../src/contracts';
const navigation = vi.hoisted(() => ({ customerId: 'maya', push: vi.fn() }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: navigation.customerId }), useRouter: () => navigation }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => null }));
let catalog: Product[]; let deferCatalog: (() => Promise<Response>) | null; const fetchMock = vi.fn(); let root: Root; let container: HTMLDivElement; let oldModal: PropertyDescriptor | undefined; let oldScroll: PropertyDescriptor | undefined;
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
function context(id: string): CustomerContextView { return { customer: { id, name: id === 'maya' ? 'Maya Chen' : 'Jordan Lee', segment: 'loyal', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true }, notes: '', revision: 0, feedbackRevision: 0, updatedAt: '', source: 'manual', messagePreference: 'proactive', purchaseHistory: [], recommendations: catalog.map((product) => ({ product, score: 80, reason: 'Current saved-context match.', factors: { style: 10, color: 10, budget: 10, stock: 10, sale: 0, feedback: 0 } })) }; }
async function render() { await act(async () => root.render(createElement(CustomerStorefront))); }
async function click(label: string) { await act(async () => { const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((node) => node.textContent?.trim() === label); if (!button) throw new Error('Missing ' + label); button.click(); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); navigation.customerId = 'maya'; catalog = [{ id: 'cardigan', name: 'Soft Cardigan', category: 'Knitwear', color: 'cream', tags: ['minimal'], priceCents: 6800, isSale: false, imageHint: '' }]; deferCatalog = null; fetchMock.mockReset();
  fetchMock.mockImplementation((path: string, input: RequestInit) => {
    if (path === '/api/portal/session') return ok({ customerId: JSON.parse(input.body as string).customerId, role: 'customer', expiresAt: '', simulated: true });
    if (path === '/api/portal/catalog') return deferCatalog ? deferCatalog() : ok(catalog);
    if (path === '/api/portal/customers') return ok([{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }]);
    if (path.startsWith('/api/portal/customer?')) return ok(context(new URLSearchParams(path.split('?')[1]).get('customerId')!));
    if (path.startsWith('/api/portal/recommendation-feedback?')) return ok({ customerId: new URLSearchParams(path.split('?')[1]).get('customerId'), revision: 0, feedback: [] });
    if (path === '/api/portal/consents') return new Response(JSON.stringify({ ok: false, error: { code: 'CONSENT_REQUIRED', message: 'The price changed. Confirm the current price before purchasing.' } }), { status: 409 });
    throw new Error('Unexpected ' + path);
  }); vi.stubGlobal('fetch', fetchMock);
  oldModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal'); Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } }); oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'); Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() }); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); if (oldModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', oldModal); else delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>).showModal; if (oldScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', oldScroll); else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView; });
it('refreshes the normal collection price alongside its existing context refresh without a page reload', async () => {
  await render(); await click('Explore all pieces'); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$68.00'); const initial = fetchMock.mock.calls.filter(([path]) => path === '/api/portal/catalog').length; catalog[0].priceCents = 7200; catalog[0].isSale = true; catalog[0].tags = ['classic']; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); expect(fetchMock.mock.calls.filter(([path]) => path === '/api/portal/catalog').length).toBe(initial + 1); expect(fetchMock.mock.calls.filter(([, input]) => input.method === 'POST').every(([path]) => path === '/api/portal/session')).toBe(true);
});
it('preserves an open checkout product and checkbox, and never silently expands the authorized amount after a price update', async () => {
  await render(); await click('Explore all pieces'); await click('Buy this piece'); await act(async () => container.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!.click()); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true); catalog[0].priceCents = 7200; await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); expect(container.querySelector('dialog')?.textContent).toContain('$68.00'); expect(container.querySelector('dialog')?.textContent).not.toContain('$72.00'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(true);
  await act(async () => container.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); const consent = fetchMock.mock.calls.find(([path]) => path === '/api/portal/consents')!; expect(JSON.parse(consent[1].body)).toMatchObject({ productId: 'cardigan', maxPriceCents: 6800 }); expect(container.querySelector('dialog')?.textContent).toContain('The price changed'); expect(container.querySelector<HTMLInputElement>('dialog input')?.checked).toBe(false); expect(fetchMock.mock.calls.some(([path]) => path === '/api/portal/orders')).toBe(false);
});
it('discards a delayed old-customer catalog read instead of rolling back the new customer collection', async () => {
  await render(); await click('Explore all pieces'); let finish!: (response: Response) => void; const old = structuredClone(catalog); deferCatalog = () => new Promise<Response>((resolve) => { finish = resolve; }); await act(async () => { await vi.advanceTimersByTimeAsync(5000); }); deferCatalog = null; catalog[0].priceCents = 7200; navigation.customerId = 'jordan'; await render(); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); await act(async () => finish(ok(old))); expect(container.querySelector('.shop-product-title')?.textContent).toContain('$72.00'); expect(container.querySelector('.shop-product-title')?.textContent).not.toContain('$68.00'); expect(container.querySelector('h1')?.textContent).toContain('Jordan');
});
