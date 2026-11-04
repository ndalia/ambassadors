// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Customer, CustomerContextView } from '../../src/contracts';

const controls = vi.hoisted(() => ({ push: vi.fn(), select: vi.fn(), ingestion: vi.fn(), knowledge: vi.fn() }));
const customer: Customer = { id: 'maya', name: 'Maya Chen', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 5000, consented: true, beauty: { routineInterests: ['hydration'], productPreferences: ['lightweight'], vipEarlyAccess: true, source: 'Customer profile', updatedAt: '2026-11-01T12:00:00Z' } };
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ authMode: 'supabase', persona: 'operator_demo', workspaceRole: 'operator', selectedCustomerId: 'maya', customers: [customer], busy: false, selectCustomer: controls.select, refreshCustomers: vi.fn() }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: controls.push }) }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
vi.mock('../../src/components/ZapierCustomerSource', () => ({ ZapierCustomerSource: () => { controls.ingestion(); throw new Error('Hosted ingestion must not mount'); } }));
vi.mock('../../src/components/ZapierMerchantOrders', () => ({ ZapierMerchantOrders: () => { controls.ingestion(); throw new Error('Hosted ingestion must not mount'); } }));
vi.mock('../../src/components/ReviewedKnowledge', () => ({ ReviewedKnowledge: () => { controls.knowledge(); return createElement('section', null, 'Reviewed knowledge'); } }));
import Customers from '../../src/app/(workspace)/customers/page';
import Intelligence from '../../src/app/(workspace)/intelligence/page';

const view: CustomerContextView = { customer, notes: 'Shared routine interests', revision: 1, feedbackRevision: 0, updatedAt: '2026-11-01T12:00:00Z', source: 'Customer profile', messagePreference: 'proactive', purchaseHistory: [], recommendations: [] };
const metrics = { totalRequests: 1, completedOutcomes: 1, orders: 1, escalations: 0, operatorMinutes: 0, automatedPlaybookReuses: 0, a2aRequests: 0, topFailureCodes: [], dataMode: 'live_demo' };
const ok = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { headers: { 'Content-Type': 'application/json', 'x-data-mode': 'live_demo' } });
let root: Root; let host: HTMLDivElement; const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); controls.ingestion.mockClear(); controls.knowledge.mockClear(); controls.push.mockClear(); controls.select.mockResolvedValue(true);
  fetchMock.mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/customers/page?')) return ok({ items: [customer], total: 1, nextCursor: null, limit: 20 });
    if (path === '/api/v1/customers/maya/context') return ok(view);
    if (path === '/api/v1/dashboard') return ok(metrics);
    if (path === '/api/v1/catalog' || path === '/api/v1/playbooks') return ok([]);
    if (path.startsWith('/api/v1/playbooks/page?')) return ok({ items: [], total: 0, nextCursor: null, limit: 20 });
    throw new Error('Unexpected hosted page request: ' + path);
  });
  vi.stubGlobal('fetch', fetchMock); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('loads the hosted customer editor without importer widgets or staff storefront impersonation', async () => {
  await act(async () => root.render(createElement(Customers)));
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(host.querySelector<HTMLInputElement>('input[autocomplete="name"]')?.value).toBe('Maya Chen'); expect(host.textContent).toContain('hydration'); expect(controls.ingestion).not.toHaveBeenCalled();
  expect(host.querySelector('a[href^="/shop/"]')).toBeNull(); expect(host.textContent).not.toContain('Open conversation');
  const open = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('Open relationship'))!;
  await act(async () => open.click()); expect(controls.push).toHaveBeenCalledWith('/customers/maya');
  expect(fetchMock.mock.calls.every(([path]) => ['/api/v1/customers/maya/context', '/api/v1/catalog'].includes(path) || path.startsWith('/api/v1/customers/page?'))).toBe(true);
});

it('loads learning and playbooks without links into unavailable workflow controls', async () => {
  await act(async () => root.render(createElement(Intelligence)));
  expect(host.textContent).toContain('Reviewed knowledge'); expect(host.textContent).toContain('awaiting review');
  expect(host.querySelector('a[href="/approvals"]')).not.toBeNull(); expect(host.querySelector('a[href="/workflows"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull(); expect(fetchMock.mock.calls.every(([path]) => ['/api/v1/dashboard', '/api/v1/playbooks'].includes(path) || path.startsWith('/api/v1/playbooks/page?'))).toBe(true);
});
