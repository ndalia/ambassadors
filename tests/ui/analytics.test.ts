// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SkincareAnalytics } from '../../src/contracts/skincare-analytics';
import { sampleImpact, sampleImpactDays } from '../../src/fixtures/analytics-impact';

const session = vi.hoisted(() => ({ authMode: 'local-demo' as 'local-demo' | 'supabase', hostedSession: undefined as { actorId: string; role: 'operator' | 'manager'; expiresAt: string } | undefined, persona: 'operator_demo' as string | null, workspaceRole: 'operator' as 'operator' | 'manager' }));
const api = vi.hoisted(() => ({ getSkincareAnalytics: vi.fn() }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => session }));
vi.mock('../../src/lib/client/skincare-analytics', () => api);
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));
import Analytics from '../../src/app/(workspace)/analytics/page';

const days = [
  { date: '2026-10-27', revenueCents: 0, orders: 0 },
  { date: '2026-10-28', revenueCents: 0, orders: 0 },
  { date: '2026-10-29', revenueCents: 0, orders: 0 },
  { date: '2026-10-30', revenueCents: 0, orders: 0 },
  { date: '2026-10-31', revenueCents: 0, orders: 0 },
  { date: '2026-11-01', revenueCents: 2400, orders: 1 },
  { date: '2026-11-02', revenueCents: 3660, orders: 2 },
] as SkincareAnalytics['days'];
const analytics: SkincareAnalytics = {
  asOf: '2026-11-02T18:00:00Z', scenarioStartedAt: '2026-11-01T12:00:00Z',
  audience: { total: 12, vip: 4, returning: 4, new: 4, eligible: 4 }, days,
  totals: { completedOrders: 3, revenueCents: 6060, linkedOrders: 2, linkedRevenueCents: 4800, otherOrders: 1, otherRevenueCents: 1260, recoveryOrders: 1, recoveryRevenueCents: 1260, resolvedCases: 1, playbookReuses: 1, seedHistoryOrders: 2, totalAttempts: 8, completedAttempts: 6 },
  receipts: { total: 3, nextCursor: null, limit: 6, items: [
    { id: 'receipt-1', runId: 'run-1', productId: 'lip', productName: 'Soft Reset Lip Oil', totalCents: 2400, completedAt: '2026-11-01T13:00:00Z', offer: { campaignId: 'dew-drop', generatedAt: '2026-11-01T12:30:00Z' } },
    { id: 'receipt-2', runId: 'run-2', productId: 'lip', productName: 'Soft Reset Lip Oil', totalCents: 2400, completedAt: '2026-11-02T13:00:00Z', offer: { campaignId: 'dew-drop', generatedAt: '2026-11-01T12:30:00Z' } },
    { id: 'receipt-3', runId: 'run-3', productId: 'cleanser', productName: 'Soft Reset Cleanser', totalCents: 1260, completedAt: '2026-11-02T14:00:00Z' },
  ] },
};
const result = (data: SkincareAnalytics, dataMode: 'live_demo' | 'seeded' = 'live_demo') => ({ data, dataMode });
let root: Root; let host: HTMLDivElement;
const button = (label: string) => Array.from(host.querySelectorAll('button')).find(node => node.textContent === label)!;
async function renderRecorded() {
  await act(async () => root.render(createElement(Analytics)));
  await act(async () => button('Recorded activity').click());
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  session.authMode = 'local-demo'; session.hostedSession = undefined; session.persona = 'operator_demo'; session.workspaceRole = 'operator';
  api.getSkincareAnalytics.mockReset().mockResolvedValue(result(analytics));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('keeps illustrative impact separate and loads recorded activity only from the bounded endpoint', async () => {
  await act(async () => root.render(createElement(Analytics)));
  expect(host.textContent).toContain('Seeded fictional activity');
  expect(host.textContent).toContain('not actual merchant results');
  expect(api.getSkincareAnalytics).not.toHaveBeenCalled();
  const orders = sampleImpactDays.flatMap(day => day.orders);
  expect(sampleImpact.revenueCents).toBe(orders.reduce((sum, order) => sum + order.totalCents, 0));
  await act(async () => button('Recorded activity').click());
  expect(api.getSkincareAnalytics).toHaveBeenCalledWith({ limit: 6 }, expect.any(AbortSignal));
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$60.60');
  expect(host.querySelector('[aria-label="Illustrative sample impact metrics"]')).toBeNull();
});

it('renders server aggregates, seven UTC buckets, exact totals, attribution, and receipt evidence', async () => {
  await renderRecorded();
  const metrics = host.querySelector('[aria-label="Brand performance metrics"]')!;
  expect(metrics.textContent).toContain('$60.60'); expect(metrics.textContent).toContain('$48.00'); expect(metrics.textContent).toContain('75%'); expect(metrics.textContent).toContain('$20.20');
  expect(host.textContent).toContain('Recorded activity'); expect(host.textContent).toContain('since scenario start');
  expect(host.textContent).toContain('Recovery order value$12.60'); expect(host.textContent).toContain('excludes 2 historical orders');
  expect(host.textContent).toContain('does not establish incremental revenue'); expect(host.querySelectorAll('ol li')).toHaveLength(7); expect(host.querySelectorAll('details')).toHaveLength(3);
  expect(host.textContent).toContain('Page 1 · 3 shown · 3 total'); expect(host.textContent).toContain('Soft Reset Cleanser');
  const detail = host.querySelector('details')!; await act(async () => detail.querySelector('summary')!.click()); expect(detail.open).toBe(true); expect(detail.textContent).toContain('receipt-1');
});

it('pages older and newer receipts with cursor reset and no client-side truncation', async () => {
  const older: SkincareAnalytics = { ...analytics, receipts: { total: 25, limit: 6, nextCursor: null, items: [analytics.receipts.items[2]] } };
  api.getSkincareAnalytics.mockReset().mockResolvedValueOnce(result({ ...analytics, receipts: { ...analytics.receipts, total: 25, nextCursor: 'cursor-older' } })).mockResolvedValueOnce(result(older)).mockResolvedValueOnce(result(analytics));
  await renderRecorded();
  await act(async () => button('Older receipts').click());
  expect(api.getSkincareAnalytics).toHaveBeenNthCalledWith(2, { limit: 6, cursor: 'cursor-older' }, expect.any(AbortSignal));
  expect(host.textContent).toContain('Page 2 · 1 shown · 25 total'); expect(button('Newer receipts').disabled).toBe(false);
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$60.60');
  await act(async () => button('Newer receipts').click());
  expect(api.getSkincareAnalytics).toHaveBeenNthCalledWith(3, { limit: 6 }, expect.any(AbortSignal));
  expect(host.textContent).toContain('Page 1 · 3 shown · 3 total');
});

it('keeps the last successful snapshot visible after a failed refresh, then replaces it', async () => {
  await renderRecorded();
  api.getSkincareAnalytics.mockRejectedValueOnce(new Error('Activity unavailable'));
  await act(async () => button('Refresh analytics').click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Showing the last successful snapshot');
  expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$60.60');
  api.getSkincareAnalytics.mockResolvedValueOnce(result({ ...analytics, totals: { ...analytics.totals, revenueCents: 8000 } }));
  await act(async () => button('Refresh analytics').click());
  expect(host.querySelector('[role="alert"]')).toBeNull(); expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$80.00');
});

it('handles empty scenario rates and does not accept seeded analytics as recorded activity', async () => {
  const empty: SkincareAnalytics = { ...analytics, totals: { ...analytics.totals, completedOrders: 0, revenueCents: 0, linkedOrders: 0, linkedRevenueCents: 0, otherOrders: 0, otherRevenueCents: 0, recoveryOrders: 0, recoveryRevenueCents: 0, totalAttempts: 0, completedAttempts: 0 }, days: days.map(day => ({ ...day, orders: 0, revenueCents: 0 })), receipts: { total: 0, nextCursor: null, limit: 6, items: [] } };
  api.getSkincareAnalytics.mockReset().mockResolvedValue(result(empty, 'seeded'));
  await renderRecorded();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Recorded analytics require persisted activity.');
  expect(host.querySelector('[aria-label="Brand performance metrics"]')).toBeNull();
  api.getSkincareAnalytics.mockResolvedValueOnce(result(empty));
  await act(async () => button('Refresh analytics').click());
  expect(host.textContent).toContain('No completed orders yet'); expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('Checkout conversion—'); expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('Average order value—');
});

it('ignores late responses across actor scopes and performs no read without a role', async () => {
  let resolveOld!: (value: ReturnType<typeof result>) => void;
  api.getSkincareAnalytics.mockReset().mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(result(analytics));
  await renderRecorded();
  session.persona = 'manager_demo'; session.workspaceRole = 'manager';
  await act(async () => root.render(createElement(Analytics)));
  await act(async () => button('Recorded activity').click());
  await act(async () => resolveOld(result({ ...analytics, totals: { ...analytics.totals, revenueCents: 999999 } })));
  expect(host.textContent).not.toContain('$9,999.99'); expect(host.querySelector('a[href="/approvals"]')).not.toBeNull();
  session.persona = null;
  await act(async () => root.render(createElement(Analytics)));
  const reads = api.getSkincareAnalytics.mock.calls.length;
  expect(host.querySelector('[aria-label="Brand performance metrics"]')).toBeNull();
  await act(async () => window.dispatchEvent(new Event('ambassadors:workflow-updated')));
  expect(api.getSkincareAnalytics).toHaveBeenCalledTimes(reads);
});

it('ignores a late response after same-actor hosted session rotation', async () => {
  let resolveOld!: (value: ReturnType<typeof result>) => void;
  session.authMode = 'supabase'; session.hostedSession = { actorId: 'operator_demo', role: 'operator', expiresAt: 'old-expiry' };
  api.getSkincareAnalytics.mockReset().mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(result(analytics));
  await renderRecorded();
  session.hostedSession = { actorId: 'operator_demo', role: 'operator', expiresAt: 'new-expiry' };
  await act(async () => root.render(createElement(Analytics)));
  await act(async () => button('Recorded activity').click());
  await act(async () => resolveOld(result({ ...analytics, totals: { ...analytics.totals, revenueCents: 999999 } })));
  expect(host.textContent).not.toContain('$9,999.99'); expect(host.querySelector('[aria-label="Brand performance metrics"]')?.textContent).toContain('$60.60');
});
