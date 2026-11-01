// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import type { CustomerContextView } from '../../src/contracts';
const state = vi.hoisted(() => ({ customerId: 'maya', workflows: [] as { customerId: string; orderId: string }[] }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: state.customerId }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: (props: { customerId: string; orderId: string }) => { state.workflows.push(props); return null; } }));
const merchant = { orderId: 'merchant-fact-uuid', productId: 'cardigan', productName: 'Imported cardigan', totalCents: 12400, purchasedAt: '2026-10-29T09:00:00Z', source: 'merchant_reported' as const, externalOrderId: 'merchant-order-17', quantity: 2, currency: 'USD' as const };
const checkout = { orderId: 'checkout-order', productId: 'tee', productName: 'Checkout tee', totalCents: 3200, purchasedAt: '2026-10-29T08:00:00Z' };
let history: CustomerContextView['purchaseHistory']; let root: Root; let container: HTMLDivElement; const fetchMock = vi.fn();
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json' } });
function context(): CustomerContextView { return { customer: { id: state.customerId, name: state.customerId, segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'M', budgetCents: 15000, consented: true }, notes: '', revision: 0, feedbackRevision: 0, updatedAt: '', source: 'manual', messagePreference: 'proactive', purchaseHistory: history, recommendations: [] }; }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); state.customerId = 'maya'; state.workflows = []; history = [merchant, checkout]; fetchMock.mockReset();
  fetchMock.mockImplementation((path: string) => {
    if (path === '/api/portal/session') return ok({ customerId: state.customerId, role: 'customer', expiresAt: '', simulated: true });
    if (path.startsWith('/api/portal/customer?')) return ok(context());
    if (path.startsWith('/api/portal/recommendation-feedback?')) return ok({ customerId: state.customerId, revision: 0, feedback: [] });
    if (path === '/api/portal/catalog' || path === '/api/portal/customers') return ok([]);
    throw new Error('Unexpected ' + path);
  }); vi.stubGlobal('fetch', fetchMock); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('shows both purchase sources while opening order workflows only for the canonical checkout ID', async () => {
  await act(async () => root.render(createElement(CustomerStorefront))); const panel = container.querySelector('[aria-label="Your purchase history"]')!; expect(panel.textContent).toContain('Merchant reported · external order merchant-order-17 · quantity 2'); expect(panel.textContent).toContain('Ambassadors checkout'); expect(state.workflows.length).toBeGreaterThan(0); expect(state.workflows.every((props) => props.orderId === 'checkout-order')).toBe(true);
});
it('never sends an imported fact UUID to the canonical workflow view when history contains only merchant purchases', async () => {
  history = [merchant]; await act(async () => root.render(createElement(CustomerStorefront))); expect(container.textContent).toContain('Imported cardigan'); expect(state.workflows).toHaveLength(0); expect(fetchMock.mock.calls.some(([path]) => path.includes('merchant-fact-uuid'))).toBe(false);
});
