// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DemoSessionProvider, useDemoSession } from '../../src/components/DemoSessionProvider';
import { DemoPersonaPicker } from '../../src/components/DemoPersonaPicker';
import { WorkspaceNav } from '../../src/components/WorkspaceNav';
import CustomerStorefront from '../../src/app/(portal)/shop/[id]/page';
import { PortalSessionGate } from '../../src/components/PortalSessionGate';
import { getAuthConfiguration, type HostedSession } from '../../src/lib/client/auth-session';
import { getPortalCustomer, openPortalSession } from '../../src/lib/client/portal-api';
import { getDashboard } from '../../src/lib/api-client';
const messaging = vi.hoisted(() => ({ workflow: vi.fn() }));
const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), customerId: 'maya' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: navigation.customerId }), usePathname: () => '/dashboard', useRouter: () => navigation }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
vi.mock('../../src/components/PortalRecoveryOffers', () => ({ PortalRecoveryOffers: () => null }));
vi.mock('../../src/components/PortalFulfillmentApprovals', () => ({ PortalFulfillmentApprovals: () => null }));
vi.mock('../../src/components/PortalOrderHistory', () => ({ PortalOrderHistory: () => null }));
vi.mock('../../src/components/PortalOrderRequests', () => ({ PortalOrderRequests: () => null }));
vi.mock('../../src/components/TelegramConnectionPanel', () => ({ TelegramConnectionPanel: () => null }));
vi.mock('../../src/components/PortalWorkflowStatus', () => ({ PortalWorkflowStatus: () => { messaging.workflow(); return createElement('section', { 'aria-label': 'Order follow-through' }, 'INTERNAL TELEGRAM POLICY DETAIL'); } }));
vi.mock('../../src/components/RecommendationFeedback', () => ({ PortalRecommendationFeedback: () => null, FeedbackProductActions: () => null }));
vi.mock('../../src/lib/client/use-portal-availability', () => ({ usePortalAvailability: () => ({ loading: false, error: null, snapshot: { products: [] }, refresh: vi.fn() }) }));
vi.mock('../../src/lib/client/use-portal-recommendation-feedback', () => ({ usePortalRecommendationFeedback: () => ({ ready: false, available: false, busy: false, refresh: vi.fn() }) }));
vi.mock('../../src/lib/client/use-portal-order-recovery', () => ({ usePortalOrderRecovery: () => ({ entries: [], outcomes: [], blocksProduct: () => false, busyKeys: [], journal: {}, refresh: vi.fn() }) }));
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }));
const denied = () => new Response(JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'A hosted session is required.' } }), { status: 403 });
const session = (role: HostedSession['role'] = 'manager', id = 'maya'): HostedSession => ({ actorId: role === 'customer' ? id : role + '_demo', role, ...(role === 'customer' ? { customerId: id } : {}), orgId: 'northline', expiresAt: Date.now() + 3600000, simulated: false });
let root: Root, host: HTMLDivElement, fetchMock: ReturnType<typeof vi.fn>;
let activeSession: HostedSession | null; let refreshValue: HostedSession | null; let loginValue: HostedSession; let mode: 'supabase' | 'local-demo'; let configured: boolean; let heldSession: (() => Promise<Response>) | null; let configError: boolean; let logoutError: boolean;
function Probe() { const value = useDemoSession(); return createElement('div', null, createElement(DemoPersonaPicker), createElement(WorkspaceNav), createElement('output', null, value.persona), createElement('span', { id: 'selected' }, value.selectedCustomerId), createElement('button', { id: 'staff-action', disabled: value.busy }, 'Staff action')); }
async function mount(portalCustomer?: string) { await getAuthConfiguration(true).catch(() => undefined); await act(async () => root.render(portalCustomer ? createElement(PortalSessionGate, { customerId: portalCustomer, children: createElement('p', { id: 'private-shop' }, 'OWNED SHOP CONTENT') }) : createElement(DemoSessionProvider, null, createElement(Probe)))); }
async function click(text: string) { await act(async () => Array.from(host.querySelectorAll('button')).find(node => node.textContent?.trim() === text)!.click()); }
async function fill(id: string, text: string) { await act(async () => { const field = host.querySelector<HTMLInputElement>('#' + id)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); }); }
beforeEach(() => {
  messaging.workflow.mockClear(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); Object.defineProperty(document, 'hidden', { configurable: true, value: false }); localStorage.clear(); activeSession = session(); refreshValue = null; loginValue = session(); mode = 'supabase'; configured = true; heldSession = null; configError = false; logoutError = false; navigation.replace.mockReset(); navigation.push.mockReset();
  fetchMock = vi.fn(async (url: string, input: RequestInit) => {
    if (url === '/api/v1/auth/config') { if (configError) throw new Error('offline'); return ok({ mode, configured }); }
    if (url === '/api/v1/auth/session') return heldSession ? heldSession() : activeSession ? ok(activeSession) : denied();
    if (url === '/api/v1/auth/refresh') { if (!refreshValue) return denied(); activeSession = refreshValue; return ok(refreshValue); }
    if (url === '/api/v1/auth/login') { activeSession = loginValue; return ok(loginValue); }
    if (url === '/api/v1/auth/logout') { if (logoutError) throw new Error('response unavailable'); activeSession = null; return ok({ signedOut: true }); }
    if (url === '/api/v1/customer-directory?q=') return ok({ hasMore: false, customers: [{ id: 'maya', name: 'Maya Chen' }, { id: 'jordan', name: 'Jordan Lee' }] });
    if (url === '/api/v1/demo/session') { const persona = JSON.parse(input.body as string).persona; return ok({ actorId: persona, role: persona === 'manager_demo' ? 'manager' : 'operator', expiresAt: new Date(Date.now() + 3600000).toISOString(), simulated: true }); }
    if (url.startsWith('/api/v1/portal/session?')) return activeSession?.role === 'customer' && new URL(url, 'http://local').searchParams.get('customerId') === activeSession.customerId ? ok({ customerId: activeSession.customerId, role: 'customer', expiresAt: new Date(activeSession.expiresAt).toISOString(), simulated: true }) : denied();
    if (url.startsWith('/api/v1/portal/customer?')) return ok({ customer: { id: activeSession?.customerId, name: 'Maya Chen', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 5000, consented: true, beauty: { routineInterests: ['hydration'], productPreferences: ['lightweight'], source: 'customer_confirmation', updatedAt: new Date().toISOString() } }, purchaseHistory: [], recommendations: [], notes: '', messagePreference: 'proactive', source: 'canonical', updatedAt: new Date().toISOString(), revision: 1, feedbackRevision: 0 });
    if (url === '/api/v1/portal/catalog') return ok([]);
    if (url === '/api/v1/portal/customers') return ok([{ id: activeSession?.customerId, name: 'Maya Chen' }]);
    if (url.startsWith('/api/v1/portal/skincare/context?')) return ok({ active: true, brand: { name: 'Dew Edit', fictional: true }, customerId: activeSession?.customerId, campaign: null, access: null });
    if (url === '/api/v1/dashboard') return denied();
    throw new Error('Unexpected request ' + url);
  }); vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('restores only the server-bound staff role and never creates a local persona or customer portal session', async () => {
  localStorage.setItem('ambassadors.localDemoPersona', 'operator_demo'); await mount(); expect(host.querySelector('output')?.textContent).toBe('manager_demo'); expect(host.querySelector('#workspace-role')).toBeNull(); expect(host.textContent).toContain('Signed-in role'); expect(host.textContent).toContain('Manager'); expect(host.querySelector('a[href^="/shop/"]')).toBeNull(); expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/demo/session' || url.startsWith('/api/portal'))).toBe(false);
});
it('requires invited sign-in when no hosted session or refresh is available and keeps passwords out of storage', async () => {
  activeSession = null; await mount(); expect(host.textContent).toContain('Sign in'); expect(host.querySelector('#workspace-role')).toBeNull(); await fill('sign-in-email', 'invite@example.com'); await fill('sign-in-password', 'never-persist-this'); await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(fetchMock.mock.calls.find(([url]) => url === '/api/v1/auth/login')![1]).toMatchObject({ credentials: 'same-origin', body: JSON.stringify({ email: 'invite@example.com', password: 'never-persist-this' }) }); expect(host.querySelector('output')?.textContent).toBe('manager_demo'); expect(Object.values(localStorage).join()).not.toContain('never-persist-this'); expect(fetchMock.mock.calls.some(([url]) => url.includes('/demo/session'))).toBe(false);
});
it('refreshes an expired hosted cookie before opening the workspace', async () => {
  activeSession = null; refreshValue = session('operator'); await mount(); expect(host.querySelector('output')?.textContent).toBe('operator_demo'); expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/auth/refresh')).toHaveLength(1);
});
it('refreshes approaching expiry rather than repeatedly accepting the same old session', async () => {
  vi.useFakeTimers(); activeSession = { ...session(), expiresAt: Date.now() + 60000 }; refreshValue = session('manager'); await mount(); await act(async () => { await vi.advanceTimersByTimeAsync(30001); }); expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/auth/refresh')).toHaveLength(1); expect(host.querySelector('output')?.textContent).toBe('manager_demo');
});
it('routes a hosted customer to only the authenticated storefront without staff data reads', async () => {
  activeSession = session('customer', 'jordan'); await mount(); expect(navigation.replace).toHaveBeenCalledWith('/shop/jordan'); expect(host.querySelector('nav')).toBeNull(); expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/customers' || url.includes('/demo/session'))).toBe(false);
});
it('does not mount or read a different customer storefront and does not accept staff impersonation', async () => {
  activeSession = session('customer', 'maya'); await mount('jordan'); expect(host.querySelector('#private-shop')).toBeNull(); expect(host.textContent).toContain('only your own storefront'); expect(host.querySelector('a[href="/shop/maya"]')).not.toBeNull(); expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/v1/portal') || url.startsWith('/api/portal'))).toBe(false);
  await act(async () => root.unmount()); root = createRoot(host); activeSession = session('manager'); await mount('maya'); expect(host.querySelector('#private-shop')).toBeNull(); expect(host.textContent).toContain('requires a customer account');
});
it('uses only the cookie-compatible hosted portal adapter and a GET identity check', async () => {
  activeSession = session('customer'); await mount('maya'); expect(host.querySelector('#private-shop')).not.toBeNull(); const result = await openPortalSession('maya'); expect(result.customerId).toBe('maya'); await getPortalCustomer('maya'); expect(fetchMock.mock.calls.some(([url, input]) => url === '/api/v1/portal/session?customerId=maya' && input.method === 'GET')).toBe(true); expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/portal/'))).toBe(false); expect(fetchMock.mock.calls.some(([url, input]) => url.includes('/portal/session') && input.method === 'POST')).toBe(false);
});
it('signs out without erasing uncertain business commands and discards a late old-session read', async () => {
  localStorage.setItem('ambassadors.relationship-objective.v1.manager_demo.maya', 'original-uncertain-command'); await mount(); let finish!: (response: Response) => void; const old = activeSession!; heldSession = () => new Promise(resolve => { finish = resolve; }); await act(async () => window.dispatchEvent(new Event('focus'))); await click('Sign out'); expect(host.querySelector('output')).toBeNull(); await act(async () => finish(ok(old))); expect(host.querySelector('output')).toBeNull(); expect(localStorage.getItem('ambassadors.relationship-objective.v1.manager_demo.maya')).toBe('original-uncertain-command'); expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/auth/logout')).toHaveLength(1);
});
it('keeps an unconfirmed logout visible and retries sign-out instead of silently restoring the account', async () => {
  await mount(); logoutError = true; await click('Sign out'); expect(host.textContent).toContain('Sign out could not be confirmed.'); heldSession = null; await act(async () => window.dispatchEvent(new Event('focus'))); expect(host.querySelector('output')).toBeNull(); logoutError = false; await click('Retry sign out'); expect(host.textContent).not.toContain('Sign out could not be confirmed.'); expect(host.querySelector('output')).toBeNull();
});
it('checks session validity after permission denials without silently changing or dropping a valid role', async () => {
  await mount(); await act(async () => { await expect(getDashboard()).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); }); expect(host.querySelector('output')?.textContent).toBe('manager_demo'); expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/auth/session')).toHaveLength(2);
});
it('fails closed on unknown auth configuration and on unconfigured hosted workspaces', async () => {
  configError = true; await mount(); expect(host.querySelector('#workspace-role')).toBeNull(); expect(host.textContent).toContain('Retry workspace connection'); expect(fetchMock.mock.calls.some(([url, input]) => input.method === 'POST')).toBe(false); configError = false; configured = false; await click('Retry workspace connection'); expect(host.textContent).toContain('not ready yet'); expect(host.querySelector('form')).toBeNull();
});
it('preserves local persona restoration and its role selector only after explicit local config', async () => {
  mode = 'local-demo'; localStorage.setItem('ambassadors.localDemoPersona', 'operator_demo'); await mount(); expect(host.querySelector('#workspace-role')).not.toBeNull(); expect(host.querySelector('output')?.textContent).toBe('operator_demo'); expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/auth/session')).toBe(false); expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/demo/session')).toHaveLength(1);
});

it('never falls back to a local persona or storefront when local-looking configuration is unconfigured', async () => {
  mode = 'local-demo'; configured = false; await mount(); expect(host.textContent).toContain('not ready yet'); expect(host.querySelector('#workspace-role')).toBeNull(); expect(fetchMock.mock.calls.some(([url, input]) => input.method === 'POST')).toBe(false); await act(async () => root.unmount()); root = createRoot(host); await mount('maya'); expect(host.querySelector('#private-shop')).toBeNull(); expect(host.textContent).toContain('Retry workspace connection'); expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/portal'))).toBe(false); await expect(openPortalSession('maya')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' }); await expect(getPortalCustomer('maya')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' }); expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/portal'))).toBe(false);
});

it('shows the authenticated customer identity and sign-out without a shopper switcher or Telegram linking', async () => {
  activeSession = session('customer'); navigation.customerId = 'maya'; await getAuthConfiguration(true); await act(async () => root.render(createElement(CustomerStorefront))); expect(host.textContent).toContain('Shopping as Maya Chen'); expect(host.querySelector('.shop-customer-switch select')).toBeNull(); expect(host.textContent).not.toContain('LOCAL TELEGRAM CONTROL'); expect(fetchMock.mock.calls.some(([url]) => url.startsWith('/api/portal/') || url.includes('/telegram'))).toBe(false); await click('Sign out'); expect(host.querySelector('.shop-header')).toBeNull(); expect(host.textContent).toContain('Sign in');
});

it('adopts a changed role only from a fresh verified server session', async () => {
  await mount(); activeSession = session('operator'); await act(async () => window.dispatchEvent(new Event('focus'))); expect(host.querySelector('output')?.textContent).toBe('operator_demo'); expect(host.querySelector('#workspace-role')).toBeNull(); expect(fetchMock.mock.calls.some(([url]) => url.includes('/demo/session'))).toBe(false);
});
it('ignores an old business-request authentication denial after a new hosted account signs in', async () => {
  await mount(); const original = fetchMock.getMockImplementation()! as (url: string, input: RequestInit) => Promise<Response>; let finish!: (response: Response) => void;
  fetchMock.mockImplementation((url: string, input: RequestInit) => url === '/api/v1/dashboard' ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, input));
  const old = getDashboard().catch(() => undefined); await click('Sign out'); loginValue = session('operator'); await fill('sign-in-email', 'operator@example.com'); await fill('sign-in-password', 'fictional-password'); await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const sessionReads = fetchMock.mock.calls.filter(([url]) => url === '/api/v1/auth/session').length; await act(async () => { finish(denied()); await old; }); expect(host.querySelector('output')?.textContent).toBe('operator_demo'); expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/auth/session')).toHaveLength(sessionReads);
});
it('keeps sign-out available during a held initial customer read and discards its late result', async () => {
  const original = fetchMock.getMockImplementation()! as (url: string, input: RequestInit) => Promise<Response>; let finish!: (response: Response) => void; fetchMock.mockImplementation((url: string, input: RequestInit) => url === '/api/v1/customer-directory?q=' ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, input)); await mount(); expect(host.textContent).toContain('Loading your workspace'); await click('Sign out'); await act(async () => finish(ok({ hasMore: false, customers: [{ id: 'maya', name: 'OLD PRIVATE DATA' }] }))); expect(host.textContent).not.toContain('OLD PRIVATE DATA'); expect(host.querySelector('output')).toBeNull(); expect(host.textContent).toContain('Sign in');
});

it('omits hosted customer messaging traces and unavailable channel settings even with saved checkout history', async () => {
  activeSession = session('customer', 'jordan'); navigation.customerId = 'jordan';
  const original = fetchMock.getMockImplementation() as (url: string, input: RequestInit) => Promise<Response>;
  fetchMock.mockImplementation(async (url: string, input: RequestInit) => {
    const response = await original(url, input);
    if (!url.startsWith('/api/v1/portal/customer?')) return response;
    const result = await response.json();
    return ok({ ...result.data, purchaseHistory: [{ orderId: 'saved-jordan-order', productId: 'dew-cleanser', productName: 'Soft Reset Cleanser', totalCents: 2400, purchasedAt: '2026-11-01T12:00:00Z', source: 'ambassadors_checkout' }] });
  });
  await getAuthConfiguration(true); await act(async () => root.render(createElement(CustomerStorefront)));
  expect(host.textContent).toContain('Your purchase history'); expect(host.textContent).toContain('Soft Reset Cleanser');
  expect(messaging.workflow).not.toHaveBeenCalled(); expect(host.querySelector('[aria-label="Order follow-through"]')).toBeNull();
  expect(host.querySelector('#shop-message-preference')).toBeNull(); expect(host.querySelector('.shop-contact-preferences')).toBeNull();
  expect(host.textContent).not.toContain('INTERNAL TELEGRAM POLICY DETAIL'); expect(host.textContent).not.toContain('Stay in the loop');
  expect(fetchMock.mock.calls.some(([url]) => url.includes('/workflow-jobs') || url.includes('/telegram') || String(url).startsWith('/api/v1/portal/preferences'))).toBe(false);
});

it('explains a held background session check while keeping sign-out available', async () => {
  await mount();
  expect(host.textContent).not.toContain('Checking your session…');
  let finish!: (response: Response) => void;
  heldSession = () => new Promise(resolve => { finish = resolve; });
  await act(async () => window.dispatchEvent(new Event('focus')));
  const status = host.querySelector('.workspace-selectors .workspace-role-description[role="status"]');
  expect(status?.textContent).toBe('Checking your session…');
  expect(host.querySelectorAll('.workspace-role-description')).toHaveLength(1);
  expect(host.textContent).not.toContain('Your account’s workspace access is assigned by the team.');
  expect(host.querySelector<HTMLOutputElement>('output')?.textContent).toBe('manager_demo');
  expect(host.querySelector<HTMLSelectElement>('#selected-customer')?.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('#staff-action')?.disabled).toBe(true);
  expect(Array.from(host.querySelectorAll('button')).find(node => node.textContent === 'Sign out')?.disabled).toBe(false);
  await act(async () => finish(ok(activeSession)));
  expect(host.textContent).not.toContain('Checking your session…');
  expect(host.querySelector('.workspace-role-description')?.textContent).toBe('Your account’s workspace access is assigned by the team.');
  expect(host.querySelector('.workspace-role-description[role="status"]')).toBeNull();
  expect(host.querySelector<HTMLSelectElement>('#selected-customer')?.disabled).toBe(false);
  expect(host.querySelector<HTMLButtonElement>('#staff-action')?.disabled).toBe(false);
  expect(host.querySelector('output')?.textContent).toBe('manager_demo');
});
