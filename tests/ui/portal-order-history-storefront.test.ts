// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// These business-flow fixtures run in the existing local workspace. Hosted bootstrap has separate coverage.
vi.mock('../../src/lib/client/auth-session', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'local-demo', configured: true }) }));
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
const workflowView = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'maya' }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: (props: unknown) => { workflowView(props); return null; } }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/RecommendationFeedback', () => ({ FeedbackProductActions: () => null, PortalRecommendationFeedback: () => null }));
vi.mock('../../src/lib/client/use-portal-availability', () => ({ usePortalAvailability: () => ({ snapshot: null, error: null, loading: false, refresh: vi.fn() }) }));
vi.mock('../../src/lib/client/use-portal-recommendation-feedback', () => ({ usePortalRecommendationFeedback: () => ({ available: false, workspace: null, disabled: true, busy: false, refresh: vi.fn() }) }));
it('mounts durable canonical requests alongside separately labelled merchant facts without feeding either history into workflow inspection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); sessionStorage.clear();
  const fetchMock = vi.fn(async (path: string) => {
    const data = path === '/api/portal/session' ? { customerId: 'maya' } : path === '/api/portal/catalog' ? [] : path === '/api/portal/customers' ? [{ id: 'maya', name: 'Maya Chen' }] : path.startsWith('/api/portal/order-history/page?') ? { customerId: 'maya', asOf: '2026-10-29T22:00:00Z', limit: 20, total: 1, nextCursor: null, orders: [{ orderId: 'canonical-pending', runId: 'canonical-run', productId: 'denim', productName: 'Wide Leg Denim', quantity: 1, totalCents: 8900, state: 'needs_human', requestedAt: '2026-10-29T21:00:00Z', receipt: null }] } : path.startsWith('/api/portal/customer?') ? { customer: { id: 'maya', name: 'Maya Chen', preferredStyles: [], preferredColors: [], size: 'M', budgetCents: 15000 }, recommendations: [], messagePreference: 'proactive', purchaseHistory: [{ orderId: 'merchant-fact', externalOrderId: 'merchant-external', source: 'merchant_reported', productName: 'Imported shirt', quantity: 2, totalCents: 7500, purchasedAt: '2026-10-28T20:00:00Z' }] } : undefined;
    if (data === undefined) throw new Error('Unexpected request ' + path);
    return new Response(JSON.stringify({ ok: true, data }));
  }); vi.stubGlobal('fetch', fetchMock); const container = document.createElement('div'); document.body.appendChild(container); const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(CustomerStorefront)));
    const requests = container.querySelector('[aria-labelledby="portal-order-history-title"]')!; const purchases = container.querySelector('[aria-label="Your purchase history"]')!;
    expect(requests.textContent).toContain('canonical-pending'); expect(requests.textContent).toContain('With our team'); expect(requests.textContent).not.toContain('merchant-external'); expect(purchases.textContent).toContain('Merchant reported'); expect(purchases.textContent).toContain('merchant-external'); expect(purchases.textContent).not.toContain('canonical-pending'); expect(workflowView).not.toHaveBeenCalled(); expect(fetchMock.mock.calls.some(([path]) => path.includes('/workflow-jobs') || path.includes('/order-requests?'))).toBe(false); expect(sessionStorage.length).toBe(0);
  } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); sessionStorage.clear(); }
});
