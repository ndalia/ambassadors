// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RecoveryCase, SkincareOverview } from '../../src/contracts';
import { summarizeAnalytics } from '../../src/lib/client/analytics';
import { sampleImpact, sampleImpactDays } from '../../src/fixtures/analytics-impact';

const session = vi.hoisted(() => ({ persona: 'operator_demo' as string | null, workspaceRole: 'operator' }));
const api = vi.hoisted(() => ({ getSkincareOverview: vi.fn(), getDashboard: vi.fn(), getRecoveryCases: vi.fn(), getCatalog: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/lib/api-client', async importOriginal => ({ ...await importOriginal<typeof import('../../src/lib/api-client')>(), ...api }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
import Analytics from '../../src/app/(workspace)/analytics/page';

const overview: SkincareOverview = {
  brand: { name: 'Dew Edit', fictional: true }, asOf: '2026-11-02T18:00:00Z', scenarioStartedAt: '2026-11-01T12:00:00Z',
  campaign: { id: 'dew-drop', title: 'The Dew Drop', productId: 'lip', earlyAccessAt: '2026-11-01T12:00:00Z', publicReleaseAt: '2026-11-04T12:00:00Z' },
  audience: { total: 12, vip: 4, returning: 4, new: 4, eligible: 4 }, customers: [],
  outcomes: { seedHistoryOrders: 2, completedOrders: 3, revenueCents: 6060, resolvedCases: 1, playbookReuses: 1, receipts: [
    { id: 'receipt-1', runId: 'run-1', productId: 'lip', totalCents: 2400, completedAt: '2026-11-01T13:00:00Z', offer: { campaignId: 'dew-drop', generatedAt: '2026-11-01T12:30:00Z' } },
    { id: 'receipt-2', runId: 'run-2', productId: 'lip', totalCents: 2400, completedAt: '2026-11-02T13:00:00Z', offer: { campaignId: 'dew-drop', generatedAt: '2026-11-01T12:30:00Z' } },
    { id: 'receipt-3', runId: 'run-3', productId: 'cleanser', totalCents: 1260, completedAt: '2026-11-02T14:00:00Z' },
  ] },
};
const recoveryCases = [
  { offer: { redemption: { orderId: 'order-3', receiptId: 'receipt-3', totalCents: 1260 } } },
  { offer: { redemption: { orderId: 'order-3', receiptId: 'receipt-3', totalCents: 1260 } } },
  { offer: { redemption: { orderId: 'historical', receiptId: 'historical', totalCents: 9900 } } },
] as RecoveryCase[];
const result = (data: unknown) => ({ data, dataMode: 'live_demo' });
let root: Root; let host: HTMLDivElement;
const refresh = () => Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Refresh analytics')!;
async function render(recorded = true) { await act(async () => root.render(createElement(Analytics))); if (recorded) await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Recorded activity')!.click()); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  api.getSkincareOverview.mockReset().mockResolvedValue(result(overview));
  api.getDashboard.mockReset().mockResolvedValue(result({ totalRequests: 8, completedOutcomes: 6, dataMode: 'live_demo' }));
  api.getRecoveryCases.mockReset().mockResolvedValue(result({ cases: recoveryCases }));
  api.getCatalog.mockReset().mockResolvedValue(result([{ id: 'cleanser', name: 'Soft Reset Cleanser' }]));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('calculates commercial value from receipts and counts recovery only once within the activity window', () => {
  const summary = summarizeAnalytics(overview, recoveryCases);
  expect(summary).toMatchObject({ linkedRevenueCents: 4800, linkedOrders: 2, otherRevenueCents: 1260, averageOrderCents: 2020, recoveryRevenueCents: 1260, recoveryOrders: 1 });
  expect(summary.days).toHaveLength(7);
  expect(summary.days[5]).toEqual({ date: '2026-11-01', revenueCents: 2400, orders: 1 });
  expect(summary.days[6]).toEqual({ date: '2026-11-02', revenueCents: 3660, orders: 2 });
  const empty = summarizeAnalytics({ ...overview, outcomes: { ...overview.outcomes, receipts: [], completedOrders: 0, revenueCents: 0 } }, recoveryCases);
  expect(empty.averageOrderCents).toBeNull(); expect(empty.linkedRevenueCents).toBe(0); expect(empty.recoveryOrders).toBe(0);
});

it('opens with clearly labeled seeded impact and keeps it separate from recorded receipts', async () => {
  await render(false);
  expect(host.textContent).toContain('Seeded fictional activity');
  expect(host.textContent).toContain('not actual merchant results');
  expect(host.querySelector('[aria-label="Brand performance metrics"]')).toBeNull();
  expect(host.querySelector('[aria-label="Illustrative sample impact metrics"]')).not.toBeNull();
  expect(host.querySelector('a[href="/demo-loop"]')).not.toBeNull();
  const orders = sampleImpactDays.flatMap(day => day.orders);
  expect(sampleImpact.revenueCents).toBe(orders.reduce((sum, order) => sum + order.totalCents, 0));
  expect(sampleImpact.sources.reduce((sum, source) => sum + source.revenueCents, 0)).toBe(sampleImpact.revenueCents);
  expect(sampleImpact.weeks.reduce((sum, week) => sum + week.orders, 0)).toBe(orders.length);
  expect(sampleImpact.sessions).toBeGreaterThan(sampleImpact.productViews);
  expect(sampleImpact.productViews).toBeGreaterThan(sampleImpact.checkoutStarts);
  expect(sampleImpact.checkoutStarts).toBeGreaterThan(sampleImpact.orders);
  expect(sampleImpact.conversion).toBe(sampleImpact.orders / sampleImpact.sessions * 100);
  await render(); expect(host.querySelector('[aria-label="Illustrative sample impact metrics"]')).toBeNull();
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$60.60');
});

it('shows revenue, defined conversion, care outcomes, and expandable receipt evidence without invented lift', async () => {
  await render();
  const metrics = host.querySelector('[aria-label="Brand performance metrics"]')!;
  expect(metrics.textContent).toContain('$60.60'); expect(metrics.textContent).toContain('$48.00'); expect(metrics.textContent).toContain('75%'); expect(metrics.textContent).toContain('$20.20');
  expect(host.textContent).toContain('Recorded activity'); expect(host.textContent).toContain('simulated purchases');
  expect(host.textContent).toContain('Recovery order value$12.60'); expect(host.textContent).toContain('excludes 2 historical orders');
  expect(host.textContent).toContain('not website visitor conversion'); expect(host.textContent).toContain('does not establish incremental revenue');
  expect(host.querySelectorAll('ol li')).toHaveLength(7); expect(host.querySelectorAll('details')).toHaveLength(3);
  const detail = host.querySelector('details')!; await act(async () => detail.querySelector('summary')!.click()); expect(detail.open).toBe(true);
  expect(detail.textContent).toContain('receipt-3'); expect(host.querySelector('a[href="/customers"]')).not.toBeNull();
  expect(detail.querySelector('summary')?.textContent).toContain('Soft Reset Cleanser');
});

it('keeps the last snapshot on failed refresh and replaces it after a successful retry', async () => {
  await render();
  api.getSkincareOverview.mockRejectedValueOnce(new Error('Activity unavailable'));
  await act(async () => refresh().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Showing the last successful snapshot');
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$60.60');
  api.getSkincareOverview.mockResolvedValueOnce(result({ ...overview, outcomes: { ...overview.outcomes, revenueCents: 8000 } }));
  await act(async () => refresh().click());
  expect(host.querySelector('[role="alert"]')).toBeNull(); expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$80.00');
});

it('shows empty rates honestly and offers a retry after an initial failure', async () => {
  api.getSkincareOverview.mockRejectedValueOnce(new Error('No configured activity'));
  await render(); expect(host.querySelector('[aria-label="Brand performance metrics"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Analytics are unavailable');
  api.getSkincareOverview.mockResolvedValueOnce(result({ ...overview, outcomes: { ...overview.outcomes, receipts: [], completedOrders: 0, revenueCents: 0 } }));
  api.getDashboard.mockResolvedValueOnce(result({ totalRequests: 0, completedOutcomes: 0 }));
  await act(async () => refresh().click());
  expect(host.textContent).toContain('No completed orders yet');
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('Checkout conversion—');
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('Average order value—');
});

it('ignores a late response from a previous staff session and does not read without a role', async () => {
  let resolveOld!: (value: ReturnType<typeof result>) => void;
  api.getSkincareOverview.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
  await render(); session.persona = 'manager_demo'; session.workspaceRole = 'manager'; await render();
  expect(host.querySelector('a[href="/approvals"]')).not.toBeNull();
  await act(async () => resolveOld(result({ ...overview, outcomes: { ...overview.outcomes, revenueCents: 999999 } })));
  expect(host.textContent).not.toContain('$9,999.99');
  session.persona = null; await render(); const reads = api.getSkincareOverview.mock.calls.length;
  expect(host.querySelector('[aria-label="Brand performance metrics"]')).toBeNull(); expect(refresh().disabled).toBe(true);
  await act(async () => window.dispatchEvent(new Event('ambassadors:workflow-updated')));
  expect(api.getSkincareOverview).toHaveBeenCalledTimes(reads);
});
