import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ configured: true, operational: true, hosted: false, rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/runtime', () => ({ operationalRuntimeEnabled: () => m.operational, hostedPilotEnabled: () => m.hosted }));

import type { Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { getSkincareAnalytics, parseSkincareAnalyticsPage } from '../../src/server/skincare-analytics';

const origin = 'http://127.0.0.1:3000';
const asOf = '2026-11-04T18:00:00.123456Z';
const scenarioStartedAt = '2026-11-01T12:00:00.000001Z';
const newer = '2026-11-04T17:00:00.123456Z';
const older = '2026-11-04T16:00:00.123456Z';
const receiptOne = '11111111-1111-4111-8111-111111111111';
const receiptTwo = '22222222-2222-4222-8222-222222222222';
const runOne = '33333333-3333-4333-8333-333333333333';
const runTwo = '44444444-4444-4444-8444-444444444444';
const principal: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const manager: Principal = { ...principal, actorId: 'manager_demo', role: 'manager' };

const days = Array.from({ length: 7 }, (_, index) => {
  const day = new Date(Date.parse('2026-10-29T00:00:00.000Z') + index * 86_400_000).toISOString().slice(0, 10);
  return { date: day, orders: index === 6 ? 1 : 0, revenueCents: index === 6 ? 2400 : 0 };
});
const totals = {
  completedOrders: 2, revenueCents: 5000, linkedOrders: 1, linkedRevenueCents: 2400,
  otherOrders: 1, otherRevenueCents: 2600, recoveryOrders: 1, recoveryRevenueCents: 2600,
  resolvedCases: 1, playbookReuses: 1, seedHistoryOrders: 2, totalAttempts: 3, completedAttempts: 2,
};
const receipt = (id: string, runId: string, completedAt: string, totalCents: number, offer?: { campaignId: string; generatedAt: string }) => ({
  id, runId, productId: 'dew-lip-drop', productName: 'Everyday Lip Veil', totalCents, completedAt, ...(offer ? { offer } : {}),
});
const raw = (items: unknown[], nextCursor: { createdAt: string; id: string } | null = null, limit = 1) => ({
  asOf, scenarioStartedAt,
  audience: { total: 12, vip: 4, returning: 5, new: 3, eligible: 4 },
  totals,
  days,
  receipts: { items, total: 2, nextCursor, limit },
});
const request = (query = '') => new Request(`${origin}/api/v1/demo/skincare/analytics${query}`);
const cursor = (after: { createdAt: string; id: string }) => Buffer.from(JSON.stringify({
  v: 1, scope: JSON.stringify(['northline', 'skincare-analytics']), asOf, scenarioStartedAt, after,
}), 'utf8').toString('base64url');

beforeEach(() => {
  vi.clearAllMocks();
  m.configured = true; m.operational = true; m.hosted = false;
  vi.stubEnv('AMBASSADORS_DEMO_SCENARIO', 'skincare');
  m.rpc.mockResolvedValue(raw([receipt(receiptOne, runOne, newer, 2400, { campaignId: 'dew-drop', generatedAt: '2026-11-04T16:00:00.123456Z' })], { createdAt: newer, id: receiptOne }));
});
afterEach(() => vi.unstubAllEnvs());

describe('bounded skincare analytics', () => {
  it('parses strict limits and a tenant/snapshot/microsecond cursor', () => {
    const parsed = parseSkincareAnalyticsPage(request('?limit=20'));
    expect(parsed).toMatchObject({ limit: 20, cursor: null, after: null });
    const value = cursor({ createdAt: newer, id: receiptOne });
    expect(parseSkincareAnalyticsPage(request(`?limit=1&cursor=${value}`)).after).toEqual({
      asOf, scenarioStartedAt, after: { createdAt: newer, id: receiptOne },
    });
    for (const query of ['limit=0', 'limit=21', 'limit=01', 'limit=1&limit=2', 'cursor=bad', 'offset=1']) {
      expect(() => parseSkincareAnalyticsPage(request(`?${query}`))).toThrow(AppError);
    }
    const wrongScope = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['other-org', 'skincare-analytics']), asOf, scenarioStartedAt, after: { createdAt: newer, id: receiptOne } }), 'utf8').toString('base64url');
    expect(() => parseSkincareAnalyticsPage(request(`?cursor=${wrongScope}`))).toThrow(/cursor/i);
  });

  it('maps exact aggregates and emits a cursor preserving the receipt timestamp text', async () => {
    const page = parseSkincareAnalyticsPage(request('?limit=1'));
    const result = await getSkincareAnalytics(principal, page);
    expect(result).toMatchObject({ asOf, scenarioStartedAt, totals, receipts: { total: 2, limit: 1, items: [{ id: receiptOne }] } });
    expect(result.receipts.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = JSON.parse(Buffer.from(result.receipts.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded.after).toEqual({ createdAt: newer, id: receiptOne });
    expect(decoded.asOf).toBe(asOf);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_skincare_analytics_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_limit: 1,
      p_as_of: null, p_scenario_started_at: null, p_after_timestamp: null, p_after_id: null,
    });
  });

  it('uses the fixed snapshot and tuple cursor for the next page', async () => {
    const first = await getSkincareAnalytics(principal, parseSkincareAnalyticsPage(request('?limit=1')));
    m.rpc.mockResolvedValueOnce(raw([receipt(receiptTwo, runTwo, older, 2600)], null));
    const nextCursor = first.receipts.nextCursor!;
    const secondQuery = parseSkincareAnalyticsPage(request(`?limit=1&cursor=${nextCursor}`));
    const second = await getSkincareAnalytics(manager, secondQuery);
    expect(second.receipts.items.map(item => item.id)).toEqual([receiptTwo]);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_skincare_analytics_page', {
      p_org: 'northline', p_actor: 'manager_demo', p_limit: 1,
      p_as_of: asOf, p_scenario_started_at: scenarioStartedAt, p_after_timestamp: newer, p_after_id: receiptOne,
    });
  });

  it('rejects a row at or above the decoded cursor instead of repeating it', async () => {
    const page = parseSkincareAnalyticsPage(request(`?limit=1&cursor=${cursor({ createdAt: newer, id: receiptOne })}`));
    m.rpc.mockResolvedValueOnce(raw([receipt(receiptOne, runOne, newer, 2400)], null));
    await expect(getSkincareAnalytics(principal, page)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('keeps UUID ties in descending order and rejects malformed private fields', async () => {
    const tiedHigh = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const tiedLow = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    m.rpc.mockResolvedValueOnce(raw([receipt(tiedHigh, runOne, newer, 2400), receipt(tiedLow, runTwo, newer, 2600)], null, 2));
    const result = await getSkincareAnalytics(principal, parseSkincareAnalyticsPage(request('?limit=2')));
    expect(result.receipts.items.map(item => item.id)).toEqual([tiedHigh, tiedLow]);
    m.rpc.mockResolvedValueOnce({ ...raw([receipt(receiptOne, runOne, newer, 2400)], null, 2), receipts: { ...raw([], null, 2).receipts, items: [{ ...receipt(receiptOne, runOne, newer, 2400), privateNote: 'do not publish' }], total: 2, limit: 2 } });
    await expect(getSkincareAnalytics(principal, parseSkincareAnalyticsPage(request('?limit=2')))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('denies non-staff or unavailable runtime before querying the database', async () => {
    const page = parseSkincareAnalyticsPage(request());
    await expect(getSkincareAnalytics({ ...principal, role: 'customer', customerId: 'maya' }, page)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getSkincareAnalytics({ ...principal, orgId: 'other-org' as 'northline' }, page)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    m.configured = false;
    await expect(getSkincareAnalytics(principal, page)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    m.rpc.mockClear(); m.configured = true; m.hosted = true; vi.stubEnv('AMBASSADORS_DEMO_SCENARIO', 'apparel');
    m.rpc.mockResolvedValueOnce(raw([receipt(receiptOne, runOne, newer, 2400)], null, 6));
    await expect(getSkincareAnalytics(principal, parseSkincareAnalyticsPage(request()))).resolves.toBeDefined();
    expect(m.rpc).toHaveBeenCalledOnce();
  });
});
