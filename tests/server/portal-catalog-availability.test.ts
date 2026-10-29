import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ customer: vi.fn(), inventory: vi.fn(), configured: true, rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.customer, getCatalogWithStock: m.inventory }));
import { issueSession, type Principal } from '../../src/server/auth';
import { issuePortalSession, PORTAL_COOKIE } from '../../src/server/portal';
import { getPortalCatalogAvailability } from '../../src/server/portal-catalog-availability';
import { GET } from '../../src/app/api/portal/catalog-availability/route';

const origin = 'http://127.0.0.1:3000';
const checkedAt = '2026-10-29T18:36:00.000Z';
let cookie: string;
const stock = (productId: string, onlineQty: number, storeQty: number) => ({ product: { id: productId, name: 'Private product metadata', priceCents: 6800 }, onlineQty, storeQty,
  revision: 3, merchantEventId: 'private-event', receiptId: 'private-receipt' });
function request(query = '?customerId=maya', cookieHeader = cookie, url = origin) { return new Request(`${url}/api/portal/catalog-availability${query}`, { headers: { cookie: cookieHeader } }); }
beforeEach(async () => {
  vi.resetAllMocks(); m.configured = true; vi.useFakeTimers(); vi.setSystemTime(new Date(checkedAt));
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'availability-unit-test-session-secret-at-least-32-characters');
  m.customer.mockImplementation(async (id: string) => ({ id, consented: true }));
  cookie = (await issuePortalSession('maya')).cookie.split(';')[0]!;
  m.inventory.mockResolvedValue([stock('online-only', 2, 0), stock('store-only', 0, 8), stock('both', 3, 5), stock('sold-out', 0, 0)]);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('customer storefront availability', () => {
  it('projects each canonical location to booleans without exposing quantities or source metadata', async () => {
    const response = await GET(request()); expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { customerId: 'maya', checkedAt, products: [
      { productId: 'online-only', onlineAvailable: true, storeAvailable: false },
      { productId: 'store-only', onlineAvailable: false, storeAvailable: true },
      { productId: 'both', onlineAvailable: true, storeAvailable: true },
      { productId: 'sold-out', onlineAvailable: false, storeAvailable: false },
    ] } });
    expect(response.headers.get('cache-control')).toBe('no-store'); expect(m.inventory).toHaveBeenCalledOnce(); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('reads new availability on each request and does not reserve or mutate stock', async () => {
    expect((await (await GET(request())).json()).data.products[0].onlineAvailable).toBe(true);
    m.inventory.mockResolvedValueOnce([stock('online-only', 0, 0)]);
    expect((await (await GET(request())).json()).data.products[0]).toEqual({ productId: 'online-only', onlineAvailable: false, storeAvailable: false });
    m.inventory.mockResolvedValueOnce([stock('online-only', 1, 0)]);
    expect((await (await GET(request())).json()).data.products[0].onlineAvailable).toBe(true);
    expect(m.inventory).toHaveBeenCalledTimes(3); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('requires the separate portal cookie and rejects workspace authority in its place', async () => {
    const staff = issueSession('manager_demo').cookie.split(';')[0]!;
    for (const value of ['', staff, staff.replace('ambassadors_demo_session=', `${PORTAL_COOKIE}=`)]) expect((await GET(request('?customerId=maya', value))).status).toBe(403);
    expect(m.inventory).not.toHaveBeenCalled();
  });
  it('requires exactly one nonempty expected customer and no other query fields', async () => {
    for (const query of ['', '?customerId=', '?customerId=maya&customerId=maya', '?customerId=maya&productId=online-only', '?productId=online-only', '?customerId=' + 'a'.repeat(121)]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(m.inventory).not.toHaveBeenCalled();
  });
  it('rejects a different expected customer and a portal session replaced by another tab', async () => {
    expect((await GET(request('?customerId=jordan'))).status).toBe(403);
    const jordan = (await issuePortalSession('jordan')).cookie.split(';')[0]!;
    expect((await GET(request('?customerId=maya', jordan))).status).toBe(403);
    expect(m.inventory).not.toHaveBeenCalled();
    expect((await (await GET(request('?customerId=jordan', jordan))).json()).data.customerId).toBe('jordan');
  });
  it('rejects expired, revoked and nonlocal customer authority before inventory reads', async () => {
    vi.setSystemTime(new Date(checkedAt).getTime() + 2 * 60 * 60 * 1000);
    expect((await GET(request())).status).toBe(403);
    vi.setSystemTime(new Date(checkedAt)); m.customer.mockResolvedValueOnce({ id: 'maya', consented: false });
    expect((await GET(request())).status).toBe(403);
    expect((await GET(request('?customerId=maya', cookie, 'https://remote.invalid'))).status).toBe(403);
    expect(m.inventory).not.toHaveBeenCalled();
  });
  it('does not use fixture availability when the database is unconfigured', async () => {
    m.configured = false;
    const response = await GET(request()); expect(response.status).toBe(503); expect((await response.json()).error.code).toBe('NOT_CONFIGURED');
    expect(m.inventory).not.toHaveBeenCalled();
  });
  it('does not turn unavailable storage into false sold-out claims or expose database errors', async () => {
    m.inventory.mockRejectedValueOnce(new Error('private database hostname and credentials'));
    const response = await GET(request()); expect(response.status).toBe(500); const result = await response.json();
    expect(result.ok).toBe(false); expect(result.data).toBeUndefined(); expect(JSON.stringify(result)).not.toContain('private database');
  });
  it('fails closed on malformed inventory and duplicate product identities', async () => {
    for (const value of [[stock('one', -1, 0)], [stock('one', 1.5, 0)], [stock('one', Number.NaN, 0)], [stock('one', 0, 2_147_483_648)],
      [stock('one', 0, 1), stock('one', 2, 0)], [stock('', 1, 1)], [{ product: { id: 'one' }, onlineQty: 1 }], { products: [] }]) {
      m.inventory.mockResolvedValueOnce(value); expect((await GET(request())).status).toBe(500);
    }
  });
  it('permits an empty canonical catalog without inventing products', async () => {
    m.inventory.mockResolvedValueOnce([]);
    expect((await (await GET(request())).json()).data).toEqual({ customerId: 'maya', checkedAt, products: [] });
  });
  it('keeps helper access scoped to a matching customer actor and organization', async () => {
    const principal: Principal = { actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 };
    for (const changed of [{ role: 'manager' }, { actorId: 'jordan' }, { customerId: undefined }, { orgId: 'other' }]) {
      await expect(getPortalCatalogAvailability({ ...principal, ...changed } as Principal)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    expect(m.inventory).not.toHaveBeenCalled();
  });
});
