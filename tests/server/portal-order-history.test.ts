import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ customer: vi.fn(), rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.customer }));
import { issueSession, type Principal } from '../../src/server/auth';
import { issuePortalSession } from '../../src/server/portal';
import { getPortalOrderHistory, getPortalOrderHistoryPage, parsePortalOrderHistoryPage } from '../../src/server/portal-order-history';
import { GET } from '../../src/app/api/portal/order-history/route';
import { GET as GETPage } from '../../src/app/api/portal/order-history/page/route';
import { AppError } from '../../src/server/errors';
import { readFileSync } from 'node:fs';

const origin = 'http://127.0.0.1:3000'; const asOf = '2026-10-29T19:00:00.123456Z';
const orderId = '22222222-2222-4222-8222-222222222222'; const runId = '11111111-1111-4111-8111-111111111111';
const receipt = { id: '33333333-3333-4333-8333-333333333333', runId, kind: 'simulated_order', completedAt: asOf, simulated: true, totalCents: 6800, status: 'completed', productId: 'saved-product' };
const order = { orderId, runId, state: 'completed', totalCents: 6800, receipt, productId: 'saved-product', productName: 'Current label', quantity: 2, requestedAt: '2026-10-28T19:00:00Z' };
const history = { customerId: 'maya', asOf, limit: 20, total: 1, orders: [order] };
let cookie: string;
const request = (query = '?customerId=maya', cookieHeader = cookie, base = origin) => new Request(`${base}/api/portal/order-history${query}`, { headers: { cookie: cookieHeader } });
const pageRequest = (query = '?customerId=maya&limit=20', cookieHeader = cookie, base = origin) => new Request(`${base}/api/portal/order-history/page${query}`, { headers: { cookie: cookieHeader } });
beforeEach(async () => {
  vi.resetAllMocks(); m.configured = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'order-history-session-secret-at-least-32-characters');
  m.customer.mockImplementation(async (id: string) => ({ id, consented: true }));
  cookie = (await issuePortalSession('maya')).cookie.split(';')[0]!; m.rpc.mockResolvedValue(history);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('History must not contact providers.'); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe('durable storefront order history', () => {
  it('reads the signed customer once and returns only safe current proof', async () => {
    m.rpc.mockResolvedValueOnce({ ...history, orderKey: 'PRIVATE', orders: [{ ...order, token: 'PRIVATE', receipt: { ...receipt, providerData: 'PRIVATE' } }] });
    const response = await GET(request()); expect(response.status).toBe(200); expect((await response.json()).data).toEqual(history);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_portal_order_history', { p_org: 'northline', p_customer: 'maya' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('distinguishes verified empty history from storage failure', async () => {
    m.rpc.mockResolvedValueOnce({ ...history, total: 0, orders: [] });
    expect((await (await GET(request())).json()).data).toMatchObject({ total: 0, orders: [] });
    m.rpc.mockRejectedValueOnce(new AppError('NOT_CONFIGURED', 'Unavailable'));
    expect((await GET(request())).status).toBe(503);
  });
  it('supports human-pending and later completed proof, removed labels and historical amounts', async () => {
    m.rpc.mockResolvedValueOnce({ ...history, orders: [{ ...order, state: 'needs_human', receipt: null, productName: null }] });
    expect((await (await GET(request())).json()).data.orders[0]).toMatchObject({ state: 'needs_human', receipt: null, productName: null, totalCents: 6800 });
    expect((await (await GET(request())).json()).data.orders[0]).toMatchObject({ state: 'completed', productName: 'Current label', totalCents: 6800 });
  });
  it('requires exactly one matching customer query and rejects arbitrary scope', async () => {
    for (const query of ['', '?customerId=', '?customerId=maya&customerId=maya', '?customerId=maya&limit=20', '?customerId=maya&productId=other', '?customerId=' + 'x'.repeat(121)]) expect((await GET(request(query))).status).toBe(400);
    expect((await GET(request('?customerId=jordan'))).status).toBe(403);
    for (const header of ['', issueSession('manager_demo').cookie.split(';')[0]!, (await issuePortalSession('jordan')).cookie.split(';')[0]!]) expect((await GET(request('?customerId=maya', header))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('keeps local, customer consent and configuration guards', async () => {
    m.customer.mockResolvedValueOnce({ id: 'maya', consented: false }); expect((await GET(request())).status).toBe(403);
    expect((await GET(request('?customerId=maya', cookie, 'https://remote.invalid'))).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false'); expect((await GET(request())).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); m.configured = false; expect((await GET(request())).status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('fails the entire read on malformed scope, totals, timestamps or receipt bindings', async () => {
    for (const value of [{ ...history, customerId: 'jordan' }, { ...history, limit: 21 }, { ...history, total: 0 }, { ...history, total: 2 }, { ...history, total: -1 }, { ...history, asOf: 'invalid' },
      ...[{ receipt: null }, { state: 'needs_human' }, { quantity: 0 }, { quantity: 1.5 }, { requestedAt: '2026-10-30T00:00:00Z' }, { orderId: 'bad' },
        { receipt: { ...receipt, runId: orderId } }, { receipt: { ...receipt, productId: 'other' } }, { receipt: { ...receipt, totalCents: 1 } }, { receipt: { ...receipt, simulated: false } },
        { receipt: { ...receipt, completedAt: '2026-10-30T00:00:00Z' } }].map(change => ({ ...history, orders: [{ ...order, ...change }] }))]) {
      m.rpc.mockResolvedValueOnce(value); expect((await GET(request())).status).toBe(500);
    }
  });
  it('validates uniqueness and precise newest-first timestamp/order ID ordering', async () => {
    const second = { ...order, orderId: '11111111-1111-4111-8111-111111111111', runId: '44444444-4444-4444-8444-444444444444', state: 'requested', receipt: null };
    for (const orders of [[order, order], [second, order], [order, { ...second, runId }],
      [{ ...order, requestedAt: '2026-10-28T19:00:00.000001Z' }, { ...second, requestedAt: '2026-10-28T19:00:00.000002Z' }]]) {
      m.rpc.mockResolvedValueOnce({ ...history, total: 2, orders }); expect((await GET(request())).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({ ...history, total: 2, orders: [order, second] }); expect((await GET(request())).status).toBe(200);
  });
  it('accepts a fixed newest twenty with an independent larger total', async () => {
    const orders = Array.from({ length: 20 }, (_, i) => ({ ...order, orderId: `${String(99 - i).padStart(8, '0')}-2222-4222-8222-222222222222`,
      runId: `${String(99 - i).padStart(8, '0')}-1111-4111-8111-111111111111`, state: 'requested', receipt: null }));
    m.rpc.mockResolvedValueOnce({ ...history, total: 23, orders }); expect((await GET(request())).status).toBe(200);
    m.rpc.mockResolvedValueOnce({ ...history, total: 23, orders: [...orders, order] }); expect((await GET(request())).status).toBe(500);
  });
  it('keeps direct helper calls within the exact local customer principal', async () => {
    const principal: Principal = { actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 };
    for (const change of [{ role: 'manager' }, { customerId: undefined }, { actorId: 'jordan' }, { orgId: 'foreign' }]) await expect(getPortalOrderHistory({ ...principal, ...change } as Principal)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); await expect(getPortalOrderHistory(principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('installs the read helper only after its atomic checkout proof dependency', () => {
    const source = readFileSync(new URL('../../scripts/start-local-demo.mjs', import.meta.url), 'utf8');
    const checkout = source.indexOf('install(composeLocalCheckoutInstall(root))');
    const history = source.indexOf('install(readFileSync(`${root}/scripts/local-portal-order-history.sql`');
    expect(checkout).toBeGreaterThanOrEqual(0);
    expect(history).toBeGreaterThan(checkout);
  });
});

describe('additive paged storefront order history', () => {
  const older = { ...order, orderId: '11111111-1111-4111-8111-111111111111', runId: '44444444-4444-4444-8444-444444444444', state: 'needs_human' as const, receipt: null, requestedAt: '2026-10-27T19:00:00.000001Z' };

  it('uses exact timestamp and UUID keyset cursors and preserves the full count', async () => {
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', asOf, limit: 1, total: 2, orders: [order, older], hasMore: true });
    const firstResponse = await GETPage(pageRequest('?customerId=maya&limit=1'));
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()).data;
    expect(first).toMatchObject({ customerId: 'maya', limit: 1, total: 2, orders: [order] });
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', asOf, limit: 1, total: 2, orders: [older], hasMore: false });
    const secondResponse = await GETPage(pageRequest('?customerId=maya&limit=1&cursor=' + encodeURIComponent(first.nextCursor)));
    expect(secondResponse.status).toBe(200);
    expect((await secondResponse.json()).data.orders).toEqual([older]);
    expect(m.rpc).toHaveBeenNthCalledWith(1, 'ambassadors_local_portal_order_history_page', {
      p_org: 'northline', p_customer: 'maya', p_limit: 1, p_page_after_timestamp: null, p_page_after_order_id: null,
    });
    expect(m.rpc).toHaveBeenNthCalledWith(2, 'ambassadors_local_portal_order_history_page', {
      p_org: 'northline', p_customer: 'maya', p_limit: 1, p_page_after_timestamp: order.requestedAt, p_page_after_order_id: order.orderId,
    });
  });

  it('rejects unknown fields, malformed limits and cursor scope before the RPC', async () => {
    for (const query of ['', '?customerId=maya&offset=1', '?customerId=maya&limit=0', '?customerId=maya&limit=51', '?customerId=maya&limit=01', '?customerId=maya&limit=1&limit=2', '?customerId=maya&cursor=', '?customerId=maya&cursor=not-json']) {
      expect((await GETPage(pageRequest(query))).status).toBe(400);
    }
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['northline', 'portal-order-history', 'jordan']), after: { requestedAt: order.requestedAt, orderId: order.orderId } }), 'utf8').toString('base64url');
    expect((await GETPage(pageRequest('?customerId=maya&cursor=' + cursor))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('rejects a foreign customer before reading the page', async () => {
    expect((await GETPage(pageRequest('?customerId=jordan'))).status).toBe(403);
    const principal: Principal = { actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 };
    await expect(getPortalOrderHistoryPage(principal, { customerId: 'jordan', limit: 20, cursor: null })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('accepts the same helper query as a Request and keeps parser output bounded', () => {
    expect(parsePortalOrderHistoryPage(pageRequest('?customerId=maya&limit=50'))).toEqual({ customerId: 'maya', limit: 50, cursor: null });
  });

  it('rejects a returned row at or above the decoded keyset cursor', async () => {
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', asOf, limit: 1, total: 2, orders: [order, older], hasMore: true });
    const first = (await (await GETPage(pageRequest('?customerId=maya&limit=1'))).json()).data;
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', asOf, limit: 1, total: 2, orders: [order], hasMore: false });
    expect((await GETPage(pageRequest('?customerId=maya&limit=1&cursor=' + encodeURIComponent(first.nextCursor)))).status).toBe(500);
  });
});
