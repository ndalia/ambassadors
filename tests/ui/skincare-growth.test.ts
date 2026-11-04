// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GrowthWorkspace from '../../src/app/(workspace)/growth/page';
import type { SkincareAnalytics } from '../../src/contracts/skincare-analytics';
import type { SkincarePromotionOverview } from '../../src/contracts/skincare-promotion-overview';

const api = vi.hoisted(() => ({
  getSkincarePromotionOverview: vi.fn(),
  getSkincarePromotionAnalytics: vi.fn(),
  persona: 'operator_demo' as string | null,
  authMode: 'local-demo' as 'local-demo' | 'supabase',
  hostedSession: undefined as { actorId: string; role: 'operator' | 'manager'; expiresAt: string } | undefined,
  workspaceRole: 'operator' as 'operator' | 'manager',
  selectedCustomerId: 'maya',
  selectCustomer: vi.fn(),
}));
vi.mock('../../src/lib/client/skincare-promotion-overview', () => ({
  getSkincarePromotionOverview: api.getSkincarePromotionOverview,
  getSkincarePromotionAnalytics: api.getSkincarePromotionAnalytics,
  SKINCARE_PROMOTION_RECEIPT_PAGE_SIZE: 6,
}));
vi.mock('../../src/lib/api-client', () => ({ getBrowserSessionRevision: () => 0, errorMessage: (error: Error) => error.message }));
vi.mock('../../src/components/DemoSessionProvider', () => ({ useDemoSession: () => ({
  authMode: api.authMode, hostedSession: api.hostedSession, persona: api.persona, workspaceRole: api.workspaceRole,
  selectedCustomerId: api.selectedCustomerId, customers: [], selectCustomer: api.selectCustomer, busy: false,
}) }));
vi.mock('../../src/components/CustomerExperienceControl', () => ({ CustomerExperienceControl: ({ customerId }: { customerId: string }) => createElement('button', { 'data-customer': customerId }, 'Start customer experience') }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => createElement('a', props, children) }));

const stamp = '2026-10-31T19:00:00Z';
const receipt = { id: 'receipt-1', runId: 'run-1', productId: 'dew-lip-drop', productName: 'Cushion Lip Veil', totalCents: 2400, completedAt: stamp };
const result = <T,>(data: T) => ({ data, dataMode: 'live_demo' as const });

function promotion(): SkincarePromotionOverview {
  return {
    brand: { name: 'Dew Edit', fictional: true }, asOf: stamp,
    campaign: { id: 'dew-drop', title: 'The Dew Drop', productId: 'dew-lip-drop', earlyAccessAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z' },
    audience: { total: 12, vip: 4, returning: 4, new: 4, eligible: 4 },
    customers: ['maya', 'jordan', 'priya'].map((id, index) => ({
      customer: { id, name: id[0].toUpperCase() + id.slice(1), segment: index === 2 ? 'new' : 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 9000, consented: true,
        beauty: { routineInterests: [index === 0 ? 'lip-care' : index === 1 ? 'hydration' : 'simple-routine'], productPreferences: ['fragrance-free'], vipEarlyAccess: index === 0, source: 'Customer confirmed', updatedAt: stamp } },
      access: { campaignId: 'dew-drop', productId: 'dew-lip-drop', opensAt: stamp, publicReleaseAt: '2026-11-02T19:00:00Z', vipEligible: index === 0, eligible: index === 0, reason: index === 0 ? 'VIP_EARLY_ACCESS' : 'NOT_RELEASED', checkedAt: stamp },
      recommendations: [{ product: { id: index === 0 ? 'dew-lip-drop' : 'dew-cleanser', name: index === 0 ? 'Cushion Lip Veil' : 'Soft Reset Cleanser', category: 'skincare', color: '', tags: [], priceCents: 2400, isSale: false, imageHint: '' }, score: 80 - index, reason: 'Matches saved routine interests and budget.' }],
    })),
    comparison: { limit: 3, total: 12, hasMore: true },
  };
}

function analytics(overrides: Partial<SkincareAnalytics> = {}): SkincareAnalytics {
  return {
    asOf: stamp, scenarioStartedAt: stamp, audience: { total: 12, vip: 4, returning: 4, new: 4, eligible: 4 },
    totals: { completedOrders: 1, revenueCents: 2400, linkedOrders: 0, linkedRevenueCents: 0, otherOrders: 1, otherRevenueCents: 2400, recoveryOrders: 0, recoveryRevenueCents: 0, resolvedCases: 1, playbookReuses: 0, seedHistoryOrders: 3, totalAttempts: 1, completedAttempts: 1 },
    days: Array.from({ length: 7 }, (_, index) => ({ date: `2026-10-${25 + index}`, orders: index === 6 ? 1 : 0, revenueCents: index === 6 ? 2400 : 0 })),
    receipts: { items: [receipt], total: 1, limit: 6, nextCursor: null },
    ...overrides,
  };
}

let root: Root;
let container: HTMLDivElement;
async function render() { await act(async () => root.render(createElement(GrowthWorkspace))); }
async function settle() { await act(async () => await Promise.resolve()); }
function button(label: string) { return Array.from(container.querySelectorAll('button')).find(item => item.textContent?.includes(label)) as HTMLButtonElement; }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.persona = 'operator_demo'; api.authMode = 'local-demo'; api.hostedSession = undefined; api.workspaceRole = 'operator'; api.selectedCustomerId = 'maya';
  api.getSkincarePromotionOverview.mockReset().mockResolvedValue(result(promotion()));
  api.getSkincarePromotionAnalytics.mockReset().mockResolvedValue(result(analytics()));
  api.selectCustomer.mockReset().mockImplementation(async (id: string) => { api.selectedCustomerId = id; return true; });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('loads bounded promotion preparation and separately records analytics outcomes', async () => {
  await render(); await settle();
  expect(api.getSkincarePromotionOverview).toHaveBeenCalledWith({}, expect.any(AbortSignal));
  expect(api.getSkincarePromotionAnalytics).toHaveBeenCalledWith({ limit: 6 }, expect.any(AbortSignal));
  expect(container.textContent).toContain('Showing 3 of 12 customers'); expect(container.textContent).toContain('lip-care'); expect(container.textContent).toContain('simple-routine');
  expect(container.textContent).toContain('excludes 3 historical orders'); expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('$24.00');
  expect(container.textContent).not.toContain('scenarioStartedAt'); expect(container.querySelector('a[href="/campaigns"]')?.textContent).toContain('Review launch offers'); expect(container.querySelector('[data-customer="maya"]')).not.toBeNull();
});

it('keeps verified bounded snapshots on refresh failures', async () => {
  await render(); await settle();
  api.getSkincarePromotionOverview.mockRejectedValueOnce(new Error('Promotion unavailable'));
  api.getSkincarePromotionAnalytics.mockRejectedValueOnce(new Error('Analytics unavailable'));
  await act(async () => button('Refresh outcomes').click()); await settle();
  expect(container.textContent).toContain('last verified promotion snapshot remains'); expect(container.textContent).toContain('last verified recorded snapshot remains');
  expect(container.textContent).toContain('receipt-1'); expect(container.textContent).toContain('$24.00');
});

it('rejects old role responses and immediately hides the previous role snapshot', async () => {
  let resolveOldPromotion!: (value: ReturnType<typeof result<SkincarePromotionOverview>>) => void;
  let resolveOldAnalytics!: (value: ReturnType<typeof result<SkincareAnalytics>>) => void;
  api.getSkincarePromotionOverview.mockReset().mockReturnValueOnce(new Promise(resolve => { resolveOldPromotion = resolve; })).mockResolvedValue(result(promotion()));
  api.getSkincarePromotionAnalytics.mockReset().mockReturnValueOnce(new Promise(resolve => { resolveOldAnalytics = resolve; })).mockResolvedValue(result(analytics({ receipts: { items: [], total: 0, limit: 6, nextCursor: null }, totals: { ...analytics().totals, completedOrders: 0, revenueCents: 0 } })));
  await render();
  api.persona = 'manager_demo'; api.workspaceRole = 'manager';
  api.getSkincarePromotionOverview.mockResolvedValueOnce(result(promotion())); api.getSkincarePromotionAnalytics.mockResolvedValueOnce(result(analytics({ receipts: { items: [], total: 0, limit: 6, nextCursor: null }, totals: { ...analytics().totals, completedOrders: 0, revenueCents: 0 } })));
  await render(); await settle();
  await act(async () => { resolveOldPromotion(result(promotion())); resolveOldAnalytics(result(analytics())); });
  expect(container.textContent).not.toContain('receipt-1'); expect(container.textContent).toContain('$0.00'); expect(container.textContent).toContain('The Dew Drop');
  api.persona = null; await render(); expect(container.textContent).not.toContain('Cushion Lip Veil');
});

it('fences a same-actor hosted session rotation', async () => {
  let resolveOld!: (value: ReturnType<typeof result<SkincarePromotionOverview>>) => void;
  api.authMode = 'supabase'; api.hostedSession = { actorId: 'operator_demo', role: 'operator', expiresAt: 'old-expiry' };
  api.getSkincarePromotionOverview.mockReset().mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(result(promotion())); api.getSkincarePromotionAnalytics.mockReset().mockResolvedValue(result(analytics()));
  await render();
  api.hostedSession = { actorId: 'operator_demo', role: 'operator', expiresAt: 'new-expiry' };
  api.getSkincarePromotionOverview.mockResolvedValueOnce(result(promotion())); await render(); await settle();
  await act(async () => resolveOld(result({ ...promotion(), campaign: { ...promotion().campaign, title: 'Old session launch' } })));
  expect(container.textContent).not.toContain('Old session launch'); expect(container.textContent).toContain('The Dew Drop');
});
it('preserves comparison controls and scopes preparation to at most three selected customers', async () => {
  const data = promotion(); const noor = structuredClone(data.customers[0]); noor.customer.id = 'noor'; noor.customer.name = 'Noor Ali'; noor.customer.beauty!.routineInterests = ['travel']; noor.recommendations[0].product.name = 'Travel Hydration'; data.customers.push(noor);
  api.getSkincarePromotionOverview.mockResolvedValueOnce(result(data)); await render(); await settle();
  api.getSkincarePromotionOverview.mockResolvedValueOnce(result({ ...data, customers: [noor, ...data.customers.slice(1, 3)] }));
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Customer preview 1"]')!;
  await act(async () => { select.value = 'noor'; select.dispatchEvent(new Event('change', { bubbles: true })); }); await settle();
  expect(api.getSkincarePromotionOverview).toHaveBeenLastCalledWith({ customerIds: ['noor', 'jordan', 'priya'] }, expect.any(AbortSignal));
  expect(api.selectCustomer).toHaveBeenCalledWith('noor'); expect(container.querySelector('select[aria-label="Customer preview 1"]')?.closest('article')?.textContent).toContain('Travel Hydration'); expect(container.querySelector('[data-customer="noor"]')).not.toBeNull();
  expect(Array.from(select.options).find(option => option.value === 'jordan')?.disabled).toBe(true);
});

it('uses explicit older and newer receipt controls with bounded analytics cursors', async () => {
  api.getSkincarePromotionAnalytics.mockReset().mockResolvedValueOnce(result(analytics({ receipts: { items: [receipt], total: 2, limit: 6, nextCursor: 'older-1' } })));
  await render(); await settle();
  const olderPage = analytics({ receipts: { items: [{ ...receipt, id: 'receipt-2', totalCents: 2800 }], total: 2, limit: 6, nextCursor: null } });
  api.getSkincarePromotionAnalytics.mockResolvedValueOnce(result(olderPage));
  await act(async () => button('Older receipts').click()); await settle();
  expect(api.getSkincarePromotionAnalytics).toHaveBeenLastCalledWith({ limit: 6, cursor: 'older-1' }, expect.any(AbortSignal)); expect(container.textContent).toContain('receipt-2'); expect(container.textContent).toContain('Page 2');
  api.getSkincarePromotionAnalytics.mockResolvedValueOnce(result(analytics({ receipts: { items: [receipt], total: 2, limit: 6, nextCursor: 'older-1' } })));
  await act(async () => button('Newer receipts').click()); await settle();
  expect(api.getSkincarePromotionAnalytics).toHaveBeenLastCalledWith({ limit: 6 }, expect.any(AbortSignal)); expect(container.textContent).toContain('Page 1');
});
