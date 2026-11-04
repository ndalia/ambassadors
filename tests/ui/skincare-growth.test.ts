// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GrowthWorkspace from '../../src/app/(workspace)/growth/page';
import type { SkincareOverview } from '../../src/contracts';

const api = vi.hoisted(() => ({ getSkincareOverview: vi.fn(), persona: 'operator_demo' as string | null, authMode: 'local-demo', selectedCustomerId: 'maya', selectCustomer: vi.fn() }));
vi.mock('../../src/lib/api-client', () => ({ getSkincareOverview: api.getSkincareOverview, errorMessage: (error: Error) => error.message }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({ authMode: api.authMode, persona: api.persona, selectedCustomerId: api.selectedCustomerId, selectCustomer: api.selectCustomer, busy: false }) }));
vi.mock('../../src/components/CustomerExperienceControl', () => ({ CustomerExperienceControl: ({ customerId }: { customerId: string }) => createElement('button', { 'data-customer': customerId }, 'Start customer experience') }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
const stamp = '2026-10-31T19:00:00Z';
function overview(): SkincareOverview {
  return { brand: { name: 'Dew Edit', fictional: true }, asOf: stamp, campaign: { id: 'dew-drop', title: 'The Dew Drop', productId: 'dew-lip-drop', earlyAccessAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z' }, audience: { total: 12, vip: 4, returning: 4, new: 4, eligible: 4 }, customers: ['maya', 'jordan', 'priya'].map((id, index) => ({ customer: { id, name: id[0].toUpperCase() + id.slice(1), segment: index === 2 ? 'new' : 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 9000, consented: true, beauty: { routineInterests: [index === 0 ? 'lip-care' : index === 1 ? 'hydration' : 'simple-routine'], productPreferences: ['fragrance-free'], vipEarlyAccess: index === 0, source: 'Customer confirmed', updatedAt: stamp } }, access: { campaignId: 'dew-drop', productId: 'dew-lip-drop', opensAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z', vipEligible: index === 0, eligible: index === 0, reason: index === 0 ? 'VIP_EARLY_ACCESS' : 'NOT_RELEASED', checkedAt: stamp }, recommendations: [{ product: { id: index === 0 ? 'dew-lip-drop' : 'dew-cleanser', name: index === 0 ? 'Cushion Lip Veil' : 'Soft Reset Cleanser', category: 'skincare', color: '', tags: [], priceCents: 2400, isSale: false, imageHint: '' }, score: 80 - index, reason: 'Matches saved routine interests and budget.' }] })), outcomes: { seedHistoryOrders: 3, completedOrders: 1, revenueCents: 2400, resolvedCases: 1, playbookReuses: 0, receipts: [{ id: 'receipt-1', runId: 'run-1', productId: 'dew-lip-drop', totalCents: 2400, completedAt: stamp }] }, scenarioStartedAt: stamp };
}
let root: Root, container: HTMLDivElement;
async function render() { await act(async () => root.render(createElement(GrowthWorkspace))); }
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); api.persona = 'operator_demo'; api.authMode = 'local-demo'; api.selectedCustomerId = 'maya'; api.getSkincareOverview.mockReset(); api.selectCustomer.mockReset().mockImplementation(async id => { api.selectedCustomerId = id; return true; }); api.getSkincareOverview.mockResolvedValue({ data: overview(), dataMode: 'live_demo' }); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('shows actual audience, distinct routine context and receipt-backed outcomes separately from seed history', async () => {
  await render();
  expect(container.textContent).toContain('Showing 3 of 12 customers'); expect(container.textContent).toContain('12'); expect(container.textContent).toContain('lip-care'); expect(container.textContent).toContain('hydration'); expect(container.textContent).toContain('simple-routine');
  expect(container.textContent).toContain('excludes 3 historical orders'); expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('$24.00');
  expect(container.textContent).not.toContain('Demo story'); expect(container.textContent).not.toContain('Maya’s drop');
  expect(container.querySelector('a[href="/campaigns"]')?.textContent).toContain('Review launch offers'); expect(container.querySelector('[data-customer="maya"]')).not.toBeNull();
});
it('keeps a verified snapshot on refresh failure without inventing new outcomes', async () => {
  await render(); api.getSkincareOverview.mockRejectedValueOnce(new Error('Snapshot unavailable'));
  await act(async () => { Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Refresh outcomes')!.click(); });
  expect(container.textContent).toContain('last verified snapshot remains'); expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('$24.00');
});
it('rejects an old role response and hides the previous role snapshot immediately', async () => {
  let resolveOld!: (result: unknown) => void;
  api.getSkincareOverview.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
  await render(); api.persona = 'manager_demo'; const next = overview(); next.outcomes.receipts = []; next.outcomes.revenueCents = 0; api.getSkincareOverview.mockResolvedValueOnce({ data: next });
  await render(); await act(async () => { resolveOld({ data: overview() }); });
  expect(container.textContent).not.toContain('receipt-1'); expect(container.textContent).toContain('$0.00');
  api.persona = null; await render(); expect(container.textContent).not.toContain('Cushion Lip Veil');
});

it('selects any audience member for a preview and routes the engagement action to that customer', async () => {
  const data = overview(); const noor = structuredClone(data.customers[0]); noor.customer.id = 'noor'; noor.customer.name = 'Noor Ali'; noor.customer.beauty!.routineInterests = ['travel']; noor.recommendations[0].product.name = 'Travel Hydration'; data.customers.push(noor);
  api.getSkincareOverview.mockResolvedValueOnce({ data }); await render();
  api.getSkincareOverview.mockResolvedValueOnce({ data: { ...data, customers: [noor, ...data.customers.slice(1, 3)] } });
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Customer preview 1"]')!;
  await act(async () => { select.value = 'noor'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(api.getSkincareOverview).toHaveBeenLastCalledWith({ customerIds: ['noor', 'jordan', 'priya'] });
  expect(api.selectCustomer).toHaveBeenCalledWith('noor'); expect(container.querySelector('select[aria-label="Customer preview 1"]')?.closest('article')?.textContent).toContain('Travel Hydration'); expect(container.querySelector('[data-customer="noor"]')).not.toBeNull();
  expect(Array.from(select.options).find(option => option.value === 'jordan')?.disabled).toBe(true);
});

it('offers the canonical hosted experience control without customer impersonation', async () => {
  api.authMode = 'supabase'; await render(); expect(container.querySelector('[data-customer="maya"]')).not.toBeNull(); expect(container.querySelector('a[href^="/shop/"]')).toBeNull(); expect(container.textContent).not.toContain('Customer messaging is unavailable'); expect(container.querySelector('a[href="/customers/maya"]')).not.toBeNull(); expect(container.textContent).toContain('Cushion Lip Veil');
});
