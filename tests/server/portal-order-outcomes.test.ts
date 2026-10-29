import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ customer: vi.fn(), rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.customer }));
import { issueSession, type Principal } from '../../src/server/auth';
import { issuePortalSession, PORTAL_COOKIE } from '../../src/server/portal';
import { closePortalOrderRequest, getPortalOrderOutcome } from '../../src/server/portal-order-outcomes';
import { POST } from '../../src/app/api/portal/order-requests/close/route';
import { GET } from '../../src/app/api/portal/order-requests/route';
import { AppError } from '../../src/server/errors';

const origin = 'http://127.0.0.1:3000';
const productId = 'saved-product'; const orderKey = 'saved-checkout-key-001';
const runId = '11111111-1111-4111-8111-111111111111'; const orderId = '22222222-2222-4222-8222-222222222222';
const receiptId = '33333333-3333-4333-8333-333333333333'; const checkedAt = '2026-10-29T19:00:00Z';
const receipt = { id: receiptId, runId, kind: 'simulated_order', completedAt: checkedAt, simulated: true, totalCents: 6800, status: 'completed', productId,
  privateProviderData: 'private-transport' };
const completed = { customerId: 'maya', productId, orderKey, checkedAt, recordedState: 'completed', closure: null,
  current: { orderId, runId, state: 'completed', totalCents: 6800, receipt, consentToken: 'private-token' }, response_json: 'private-payload' };
const query = `?customerId=maya&productId=${productId}&orderKey=${orderKey}`;
let cookie: string;
function request(search = query, cookieHeader = cookie, url = origin) { return new Request(`${url}/api/portal/order-requests${search}`, { headers: { cookie: cookieHeader } }); }
beforeEach(async () => {
  vi.resetAllMocks(); m.configured = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'saved-order-unit-session-secret-at-least-32-characters');
  m.customer.mockImplementation(async (id: string) => ({ id, consented: true }));
  cookie = (await issuePortalSession('maya')).cookie.split(';')[0]!;
  m.rpc.mockResolvedValue(completed);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('A read must not contact a provider.'); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('saved storefront order outcomes', () => {
  it('reads only the exact server-owned customer/product/key and exposes a safe current receipt', async () => {
    const response = await GET(request()); expect(response.status).toBe(200);
    const data = (await response.json()).data;
    expect(data).toMatchObject({ customerId: 'maya', productId, orderKey, recordedState: 'completed', current: { orderId, runId, state: 'completed', totalCents: 6800, receipt: { id: receiptId } } });
    expect(JSON.stringify(data)).not.toMatch(/private-|response_json|consentToken|Provider/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_portal_order_outcome', { p_org: 'northline', p_customer: 'maya', p_product: productId, p_key: orderKey });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps an original human-required response separate from later completed fulfillment', async () => {
    m.rpc.mockResolvedValueOnce({ ...completed, recordedState: 'needs_human', current: { ...completed.current, receipt: { ...receipt, kind: 'simulated_store_fulfillment' } } });
    const response = await GET(request()); expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ recordedState: 'needs_human', current: { state: 'completed', receipt: { kind: 'simulated_store_fulfillment' } } });
  });

  it('returns a saved pending human outcome without inventing a completion receipt', async () => {
    m.rpc.mockResolvedValueOnce({ ...completed, recordedState: 'needs_human', current: { ...completed.current, state: 'needs_human', receipt: null } });
    const response = await GET(request()); expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ recordedState: 'needs_human', current: { state: 'needs_human', receipt: null } });
  });

  it('returns unconfirmed absence and can observe a later saved result without submitting any command', async () => {
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', productId, orderKey, checkedAt, recordedState: null, current: null, closure: null });
    expect((await (await GET(request())).json()).data).toMatchObject({ recordedState: null, current: null, closure: null });
    expect((await (await GET(request())).json()).data.current.orderId).toBe(orderId);
    expect(m.rpc.mock.calls.every(call => call[0] === 'ambassadors_local_portal_order_outcome')).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('accepts historical product IDs without looking up current catalog, stock, or price', async () => {
    m.rpc.mockResolvedValueOnce({ ...completed, productId: 'removed-product', current: { ...completed.current, receipt: { ...receipt, productId: 'removed-product' } } });
    expect((await GET(request(query.replace(productId, 'removed-product')))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_portal_order_outcome', expect.objectContaining({ p_product: 'removed-product' }));
  });

  it('requires exactly one each customer/product/key and rejects extra or unbounded fields', async () => {
    for (const search of ['', '?customerId=maya', query + '&orderKey=duplicate', query + '&customerId=maya', query + '&productId=another', query + '&priceCents=1',
      query.replace('customerId=maya', 'customerId='), query.replace(productId, 'x'.repeat(121)), query.replace(orderKey, 'short'), query.replace(orderKey, 'x'.repeat(161))]) {
      expect((await GET(request(search))).status).toBe(400);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('rejects changed customer cookies, staff authority and missing portal sessions', async () => {
    expect((await GET(request(query.replace('customerId=maya', 'customerId=jordan')))).status).toBe(403);
    const jordan = (await issuePortalSession('jordan')).cookie.split(';')[0]!;
    expect((await GET(request(query, jordan))).status).toBe(403);
    const staff = issueSession('manager_demo').cookie.split(';')[0]!;
    for (const header of ['', staff, staff.replace('ambassadors_demo_session=', `${PORTAL_COOKIE}=`)]) expect((await GET(request(query, header))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('retains local/consent/configuration guards before outcome storage access', async () => {
    m.customer.mockResolvedValueOnce({ id: 'maya', consented: false });
    expect((await GET(request())).status).toBe(403);
    expect((await GET(request(query, cookie, 'https://remote.invalid'))).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false'); expect((await GET(request())).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); m.configured = false;
    expect((await GET(request())).status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('propagates foreign scope and inconsistent SQL proof without replaying a mutation', async () => {
    for (const [code, status] of [['UNAUTHORIZED', 403], ['INTERNAL_ERROR', 500]] as const) {
      m.rpc.mockRejectedValueOnce(new AppError(code, 'Saved proof is unavailable.'));
      expect((await GET(request())).status).toBe(status);
    }
    m.rpc.mockRejectedValueOnce(new Error('private database hostname'));
    const response = await GET(request()); expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private database');
    expect(m.rpc).toHaveBeenCalledTimes(3); expect(fetch).not.toHaveBeenCalled();
  });

  it('fails closed on inconsistent DTO scope, partial outcomes, amounts and receipt bindings', async () => {
    for (const change of [{ customerId: 'jordan' }, { productId: 'other-product' }, { orderKey: 'another-key' }, { checkedAt: 'invalid' },
      { recordedState: null }, { current: null }, { recordedState: 'unknown' }, { current: { ...completed.current, orderId: 'bad-id' } },
      { current: { ...completed.current, totalCents: 0 } }, { current: { ...completed.current, totalCents: 1.5 } },
      { current: { ...completed.current, receipt: null } }, { current: { ...completed.current, state: 'needs_human' } },
      { current: { ...completed.current, receipt: { ...receipt, runId: orderId } } }, { current: { ...completed.current, receipt: { ...receipt, productId: 'other-product' } } },
      { current: { ...completed.current, receipt: { ...receipt, totalCents: 6799 } } }, { current: { ...completed.current, receipt: { ...receipt, status: 'human_required' } } },
      { current: { ...completed.current, receipt: { ...receipt, simulated: false } } }]) {
      m.rpc.mockResolvedValueOnce({ ...completed, ...change });
      expect((await GET(request())).status).toBe(500);
    }
  });

  it('keeps direct helper access scoped to the matching local customer actor', async () => {
    const principal: Principal = { actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 };
    for (const changed of [{ role: 'manager' }, { actorId: 'jordan' }, { customerId: undefined }, { orgId: 'other' }]) {
      await expect(getPortalOrderOutcome({ ...principal, ...changed } as Principal, productId, orderKey)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      await expect(closePortalOrderRequest({ ...principal, ...changed } as Principal, productId, orderKey)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    await expect(getPortalOrderOutcome(principal, productId, orderKey)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

const closure = { id: '44444444-4444-4444-8444-444444444444', closedAt: checkedAt };
const closed = { customerId: 'maya', productId, orderKey, checkedAt, recordedState: null, current: null, closure };
function closeRequest(payload: unknown = { customerId: 'maya', productId, idempotencyKey: orderKey }, headers: Record<string, string> = {}, search = '') {
  return new Request(`${origin}/api/portal/order-requests/close${search}`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });
}
describe('explicit saved checkout closure', () => {
  it('returns only a verified immutable own closure using the original saved key', async () => {
    m.rpc.mockResolvedValue(closed);
    const response = await POST(closeRequest());
    expect(response.status).toBe(200); expect((await response.json()).data).toEqual(closed);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_portal_order_close', { p_org: 'northline', p_customer: 'maya', p_product: productId, p_key: orderKey });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('returns verified known orders without claiming closure', async () => {
    const response = await POST(closeRequest()); expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ closure: null, current: { orderId } });
    expect(m.rpc).toHaveBeenCalledTimes(1); expect(fetch).not.toHaveBeenCalled();
  });
  it('reads closure and rejects missing, malformed, future or mixed closure proof', async () => {
    m.rpc.mockResolvedValueOnce(closed);
    expect((await (await GET(request())).json()).data).toEqual(closed);
    for (const invalid of [{ ...closed, closure: null }, { ...closed, closure: undefined }, { ...closed, closure: { ...closure, id: 'invalid' } },
      { ...closed, closure: { ...closure, closedAt: 'invalid' } }, { ...closed, closure: { ...closure, closedAt: '2026-10-30T19:00:00Z' } },
      { ...completed, closure }, { ...closed, customerId: 'jordan' }, { ...closed, productId: 'other' }, { ...closed, orderKey: 'another-key' }]) {
      m.rpc.mockResolvedValueOnce(invalid); expect((await POST(closeRequest())).status).toBe(500);
    }
  });
  it('requires an exact body and no query or caller authority', async () => {
    for (const payload of [null, {}, { customerId: 'maya', productId }, { customerId: 'maya', productId, orderKey },
      { customerId: 'maya', productId, idempotencyKey: 'short' }, { customerId: 'maya', productId: 'x'.repeat(121), idempotencyKey: orderKey },
      { customerId: 'maya', productId, idempotencyKey: orderKey, agentId: 'manager_demo' },
      { customerId: 'maya', productId, idempotencyKey: orderKey, closedAt: checkedAt },
      { customerId: 'maya', productId, idempotencyKey: orderKey, closure }]) expect((await POST(closeRequest(payload))).status).toBe(400);
    expect((await POST(closeRequest(undefined, {}, '?productId=other'))).status).toBe(400);
    expect((await POST(closeRequest(undefined, { 'content-type': 'text/plain' }))).status).toBe(400);
    expect((await POST(new Request(`${origin}/api/portal/order-requests/close`, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{' }))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('requires matching signed customer, consent and same-origin mutation authority', async () => {
    expect((await POST(closeRequest({ customerId: 'jordan', productId, idempotencyKey: orderKey }))).status).toBe(403);
    for (const headers of [{ cookie: '' }, { cookie: issueSession('manager_demo').cookie.split(';')[0]! }, { origin: '' }, { origin: 'https://foreign.invalid' }] as Record<string, string>[]) {
      expect((await POST(closeRequest(undefined, headers))).status).toBe(403);
    }
    m.customer.mockResolvedValueOnce({ id: 'maya', consented: false }); expect((await POST(closeRequest())).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false'); expect((await POST(closeRequest())).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('keeps configuration, conflict and unknown database failures closed', async () => {
    m.configured = false; expect((await POST(closeRequest())).status).toBe(503); expect(m.rpc).not.toHaveBeenCalled();
    m.configured = true;
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'This key has a different product.'));
    expect((await POST(closeRequest())).status).toBe(409);
    m.rpc.mockRejectedValueOnce(new Error('private database detail'));
    const response = await POST(closeRequest()); expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private database');
    expect(fetch).not.toHaveBeenCalled();
  });
});
