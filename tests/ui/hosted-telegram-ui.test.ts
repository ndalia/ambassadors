// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TelegramConnectionWorkspace, WorkflowJob } from '../../src/contracts';
import { TelegramConnectionPanel } from '../../src/components/TelegramConnectionPanel';
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
const controls = vi.hoisted(() => ({ id: 'maya', refresh: vi.fn() }));
vi.mock('../../src/lib/client/auth-session', async original => ({ ...await original<typeof import('../../src/lib/client/auth-session')>(), getAuthConfiguration: async () => ({ mode: 'supabase', configured: true }) }));
vi.mock('../../src/components/PortalSessionGate', () => ({ PortalSessionGate: ({ children }: { children: React.ReactNode }) => children, usePortalAccount: () => ({ mode: 'supabase' }) }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: controls.id }), useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/PortalOrderHistory', () => ({ PortalOrderHistory: () => null }));
vi.mock('../../src/components/PortalOrderRequests', () => ({ PortalOrderRequests: () => null }));
vi.mock('../../src/components/RecommendationFeedback', () => ({ PortalRecommendationFeedback: () => null, FeedbackProductActions: () => null }));
vi.mock('../../src/lib/client/use-portal-availability', () => ({ usePortalAvailability: () => ({ loading: false, error: null, snapshot: { products: [] }, refresh: controls.refresh }) }));
vi.mock('../../src/lib/client/use-portal-recommendation-feedback', () => ({ usePortalRecommendationFeedback: () => ({ ready: false, available: false, busy: false, refresh: controls.refresh }) }));
vi.mock('../../src/lib/client/use-portal-order-recovery', () => ({ usePortalOrderRecovery: () => ({ entries: [], outcomes: [], blocksProduct: () => false, busyKeys: [], journal: {}, refresh: controls.refresh }) }));
const stamp = '2026-11-01T20:00:00Z';
const connected: TelegramConnectionWorkspace = { customerId: 'maya', contact: { id: 'contact-1', mode: 'customer_linked', status: 'active', purpose: 'transactional', revision: 1, recipientLabel: 'Your private Telegram chat', updatedAt: stamp } };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const unavailable = () => new Response(JSON.stringify({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'PRIVATE_SERVER_CONFIGURATION_DETAIL' } }), { status: 503 });
let root: Root; let host: HTMLDivElement; let workspace: TelegramConnectionWorkspace; let ready: boolean; let jobs: WorkflowJob[]; const fetchMock = vi.fn();
async function click(text: string) { await act(async () => { const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent === text); if (!button) throw new Error('Missing ' + text); button.click(); }); }
async function select(selector: string, value: string) { await act(async () => { const field = host.querySelector<HTMLSelectElement>(selector)!; field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); controls.id = 'maya'; ready = true; workspace = structuredClone(connected); jobs = [];
  fetchMock.mockReset().mockImplementation(async (url: string, input: RequestInit) => {
    if (url.startsWith('/api/v1/portal/session?')) return ok({ customerId: 'maya', role: 'customer', expiresAt: new Date(Date.now() + 3600000).toISOString(), simulated: true });
    if (url.startsWith('/api/v1/portal/telegram?')) return ready ? ok(workspace) : unavailable();
    if (url === '/api/v1/portal/telegram/links') { if (!ready) return unavailable(); const payload = JSON.parse(input.body as string); workspace.pendingLink = { id: 'link-1', purpose: payload.purpose, state: 'waiting_for_telegram', expiresAt: new Date(Date.now() + 600000).toISOString() }; return ok({ customerId: 'maya', ...workspace.pendingLink, deepLink: 'https://t.me/dew_edit_bot?start=private-proof' }); }
    if (url === '/api/v1/portal/telegram/links/link-1/confirm') { if (!ready) return unavailable(); workspace = structuredClone(connected); return ok(workspace); }
    if (url === '/api/v1/portal/telegram/contacts/contact-1/purpose') { if (!ready) return unavailable(); workspace = { ...workspace, contact: { ...workspace.contact!, purpose: JSON.parse(input.body as string).purpose, revision: 2 } }; return ok(workspace); }
    if (url === '/api/v1/portal/telegram/contacts/contact-1/revoke') { if (!ready) return unavailable(); workspace = { ...workspace, contact: { ...workspace.contact!, status: 'revoked', revision: 3 } }; return ok(workspace); }
    if (url.startsWith('/api/v1/portal/customer?')) return ok({ customer: { id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 5000, consented: true }, purchaseHistory: [{ orderId: 'order-1', productId: 'cream', productName: 'Cloud Cream', totalCents: 2400, purchasedAt: stamp }], recommendations: [], notes: '', messagePreference: 'proactive', source: 'canonical', updatedAt: stamp, revision: 1, feedbackRevision: 0 });
    if (url === '/api/v1/portal/catalog') return ok([]);
    if (url === '/api/v1/portal/customers') return ok([{ id: 'maya', name: 'Maya Chen' }]);
    if (url.startsWith('/api/v1/portal/workflow-jobs?')) return ok({ jobs });
    throw new Error('Unexpected hosted request ' + url);
  });
  vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('uses owned hosted APIs for link proof confirmation, purpose, and revocation', async () => {
  workspace = { customerId: 'maya', contact: null }; const availability = vi.fn(); const storage = vi.spyOn(Storage.prototype, 'setItem');
  await act(async () => root.render(createElement(TelegramConnectionPanel, { customerId: 'maya', onAvailability: availability })));
  await click('Create 10-minute link'); expect(host.querySelector('a')?.getAttribute('href')).toBe('https://t.me/dew_edit_bot?start=private-proof');
  expect(host.textContent).not.toContain('Finish connecting'); workspace.pendingLink!.state = 'telegram_verified'; await click('Refresh connection'); await click('Finish connecting');
  expect(host.textContent).toContain('Telegram is connected.'); await select('select', 'transactional_and_proactive'); await click('Save message choice'); await click('Disconnect Telegram');
  const mutations = fetchMock.mock.calls.filter(([, input]) => input.method === 'POST'); expect(mutations).toHaveLength(4);
  expect(mutations.every(([url, input]) => url.startsWith('/api/v1/portal/telegram/') && JSON.parse(input.body as string).customerId === 'maya')).toBe(true);
  expect(JSON.parse(mutations[2][1].body as string)).toMatchObject({ expectedRevision: 1, purpose: 'transactional_and_proactive' }); expect(JSON.parse(mutations[3][1].body as string).expectedRevision).toBe(2);
  expect(availability).toHaveBeenCalledWith(true); expect(storage).not.toHaveBeenCalled(); storage.mockRestore();
});

it.each(['read', 'mutation'])('suppresses stale Telegram actions when a %s returns NOT_CONFIGURED', async action => {
  const availability = vi.fn(); await act(async () => root.render(createElement(TelegramConnectionPanel, { customerId: 'maya', onAvailability: availability })));
  expect(host.textContent).toContain('Disconnect Telegram'); ready = false; await click(action === 'read' ? 'Refresh connection' : 'Disconnect Telegram');
  expect(host.textContent).toContain('Telegram connections are unavailable'); expect(host.textContent).not.toContain('PRIVATE_SERVER');
  expect(host.querySelector('select')).toBeNull(); expect(Array.from(host.querySelectorAll('button')).some(item => item.textContent === 'Disconnect Telegram')).toBe(false); expect(availability).toHaveBeenLastCalledWith(false);
  ready = true; await click('Refresh connection'); expect(host.textContent).toContain('Disconnect Telegram'); expect(availability).toHaveBeenLastCalledWith(true);
});

it('gates hosted preferences on connection readiness and shows safe saved update states', async () => {
  jobs = (['accepted', 'needs_attention'] as const).map((state, index) => ({ id: 'job-' + index, workflowId: 'purchase_confirmation', customerId: 'maya', orderId: 'order-1', sourceReceiptId: 'receipt-1', sourceRunId: 'run-1', ruleRevision: 1, state, step: 'reasoning' as const, reason: 'PRIVATE_CONTACT_BINDING', version: 1, attempt: 1, canRetry: false, canCancel: false, createdAt: stamp, updatedAt: stamp }));
  await act(async () => root.render(createElement(CustomerStorefront)));
  expect(host.querySelector('#shop-message-preference')).not.toBeNull(); expect(host.querySelector('[aria-label="Order follow-through"]')?.textContent).toContain('Accepted by Telegram'); expect(host.textContent).toContain('Update outcome unconfirmed'); expect(host.textContent).toContain('does not confirm delivery or reading'); expect(host.textContent).not.toContain('PRIVATE_CONTACT'); expect(host.textContent).not.toContain('Current step:');
  ready = false; await click('Refresh connection'); expect(host.querySelector('#shop-message-preference')).toBeNull(); expect(host.querySelector('[aria-label="Order follow-through"]')).toBeNull(); expect(host.textContent).toContain('Cloud Cream');
});
