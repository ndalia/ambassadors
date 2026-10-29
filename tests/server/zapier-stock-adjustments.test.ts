import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { POST } from '../../src/app/api/integrations/zapier/stock-adjustments/route';
import { GET as revision } from '../../src/app/api/integrations/zapier/stock/[productId]/[locationId]/revision/route';
import { GET as source } from '../../src/app/api/v1/stock-source/route';

const origin = 'http://127.0.0.1:3000';
const token = 'unit-stock-secret-' + 'a'.repeat(40);
const payload = { eventId: 'stock-event-001', productId: 'denim-wide-01', locationId: 'ONLINE', occurredAt: '2026-10-29T11:00:01.123456-07:00', expectedRevision: 3, adjustment: 4 };
const receipt = { id: '11111111-1111-4111-8111-111111111111', eventId: payload.eventId, productId: payload.productId, locationId: payload.locationId,
  status: 'applied', reason: null, adjustment: 4, expectedRevision: 3, revision: 4, quantityBefore: 2, quantityAfter: 6,
  occurredAt: '2026-10-29T18:00:01.123Z', receivedAt: '2026-10-29T18:00:02.000Z', appliedAt: '2026-10-29T18:00:02.000Z',
  fingerprint: 'private-fingerprint', token: 'private-credential' };
const row = { productId: payload.productId, productName: 'Wide Leg Denim', locationId: payload.locationId, revision: 4, quantity: 6, lastSourceAt: receipt.occurredAt };
const sourceData = { rows: [row], total: 1, limit: 400, receipts: [receipt], token: 'private-credential' };
const revisionPath = `/api/integrations/zapier/stock/${payload.productId}/${payload.locationId}/revision`;
const revisionContext = { params: Promise.resolve({ productId: payload.productId, locationId: payload.locationId }) };
function request(value: unknown = payload, headers: Record<string, string> = {}, url = origin + '/api/integrations/zapier/stock-adjustments') {
  return new Request(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });
}
function getRequest(path: string, headers: Record<string, string> = {}) { return new Request(origin + path, { headers: { authorization: `Bearer ${token}`, ...headers } }); }
function staffRequest(persona = 'manager_demo', path = '/api/v1/stock-source') { return new Request(origin + path, { headers: { cookie: issueSession(persona).cookie.split(';')[0]! } }); }
beforeEach(() => {
  vi.resetAllMocks(); m.configured = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'stock-unit-session-secret-at-least-32-characters');
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token); vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'false');
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_revision') ? { ...row, fingerprint: 'private-fingerprint' } : name.endsWith('_source') ? sourceData : receipt);
});
afterEach(() => vi.unstubAllEnvs());

describe('local authenticated Zapier stock adjustments', () => {
  it('normalizes event time and binds only the signed movement and canonical scope', async () => {
    const response = await POST(request()); expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_zapier_stock_adjustment', { p_org: 'northline', p_event_id: payload.eventId,
      p_product: payload.productId, p_location: payload.locationId, p_occurred_at: receipt.occurredAt, p_expected_revision: 3, p_adjustment: 4 });
    const data = (await response.json()).data; expect(data).toMatchObject({ status: 'applied', quantityBefore: 2, quantityAfter: 6, adjustment: 4, revision: 4 });
    expect(JSON.stringify(data)).not.toMatch(/private-|fingerprint|token/);
  });
  it('accepts a negative movement without treating quantity as an absolute snapshot', async () => {
    m.rpc.mockResolvedValueOnce({ ...receipt, adjustment: -2, quantityAfter: 0 });
    const response = await POST(request({ ...payload, adjustment: -2 })); expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_zapier_stock_adjustment', expect.objectContaining({ p_adjustment: -2 }));
    expect((await response.json()).data.quantityAfter).toBe(0);
  });
  it('requires the integration bearer and rejects browser-origin requests even with a staff cookie', async () => {
    const cookie = issueSession('manager_demo').cookie.split(';')[0]!;
    for (const authorization of ['', 'Bearer wrong', `Bearer ${token}x`, `bearer ${token}`, `Basic ${token}`]) expect((await POST(request(payload, { authorization, cookie }))).status).toBe(403);
    for (const headers of [{ origin }, { origin: 'null' }, { 'sec-fetch-site': 'same-origin' }] as Record<string, string>[]) {
      expect((await POST(request(payload, headers))).status).toBe(403);
      expect((await revision(getRequest(revisionPath, headers), revisionContext)).status).toBe(403);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects nonlocal and forged forwarding scope', async () => {
    for (const headers of [{ host: 'remote.invalid' }, { 'x-forwarded-host': 'remote.invalid' }, { 'x-forwarded-for': '192.0.2.1' }, { 'x-forwarded-for': '127.0.0.1, 192.0.2.1' }] as Record<string, string>[]) {
      expect((await POST(request(payload, headers))).status).toBe(403);
    }
    expect((await POST(request(payload, {}, 'https://remote.invalid/api/integrations/zapier/stock-adjustments'))).status).toBe(403);
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); expect((await POST(request())).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('gates stock independently and requires a configured token and database', async () => {
    vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED', 'false');
    vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'true');
    expect((await POST(request())).status).toBe(503); expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(503);
    vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED', 'true');
    for (const credential of ['short', ' ' + token]) { vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', credential); expect((await POST(request())).status).toBe(503); }
    vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token); m.configured = false; expect((await POST(request())).status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects absolute quantities, authority fields, unsupported locations and malformed input before domain storage', async () => {
    for (const change of [{ adjustment: 0 }, { adjustment: 1.5 }, { adjustment: '4' }, { adjustment: 1_000_001 }, { adjustment: -1_000_001 },
      { expectedRevision: -1 }, { expectedRevision: 1.5 }, { expectedRevision: 2_147_483_648 }, { locationId: 'WAREHOUSE' }, { locationId: 'online' }, { locationId: '' },
      { productId: '' }, { productId: 'x'.repeat(121) }, { eventId: 'short' }, { eventId: ' stock-event-001' }, { eventId: 'stock-event-001 ' },
      { occurredAt: '2026-10-29T11:00:01' }, { occurredAt: 'yesterday' }]) expect((await POST(request({ ...payload, ...change }))).status).toBe(400);
    for (const extra of [{ quantity: 10 }, { qty: 10 }, { priceCents: 1 }, { orgId: 'other' }, { actorId: 'manager_demo' }, { customerId: 'maya' }, { idempotencyKey: 'alternate-key' }]) {
      expect((await POST(request({ ...payload, ...extra }))).status).toBe(400);
    }
    expect((await POST(request(payload, {}, origin + '/api/integrations/zapier/stock-adjustments?quantity=50'))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('returns immutable replays and conflict decisions without retrying a movement', async () => {
    const first = (await (await POST(request())).json()).data; expect((await (await POST(request())).json()).data).toEqual(first);
    for (const reason of ['REVISION_MISMATCH', 'EVENT_TIME_IN_FUTURE', 'INSUFFICIENT_STOCK', 'QUANTITY_LIMIT']) {
      m.rpc.mockResolvedValueOnce({ ...receipt, status: 'conflict', reason, quantityAfter: receipt.quantityBefore, appliedAt: null });
      const response = await POST(request()); expect(response.status).toBe(200); expect((await response.json()).data).toMatchObject({ status: 'conflict', reason, quantityBefore: 2, quantityAfter: 2 });
    }
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'Event payload changed.'));
    expect((await POST(request({ ...payload, adjustment: 5 }))).status).toBe(409); expect(m.rpc).toHaveBeenCalledTimes(7);
  });
  it('validates exact write receipt scope and arithmetic before claiming success', async () => {
    for (const changes of [{ eventId: 'another-event' }, { productId: 'another-product' }, { locationId: 'SF-STORE' }, { expectedRevision: 2 }, { revision: 3 },
      { adjustment: 3 }, { quantityAfter: 5 }, { quantityBefore: -1 }, { quantityAfter: 2_147_483_648 }, { reason: 'QUANTITY_LIMIT' }, { appliedAt: null },
      { occurredAt: '2026-10-29T18:00:01.124Z' }, { status: 'conflict', reason: 'REVISION_MISMATCH', appliedAt: null },
      { status: 'conflict', reason: null, quantityAfter: 2, appliedAt: null }, { status: 'ignored_stale', reason: 'SOURCE_EVENT_NOT_NEWER' }]) {
      m.rpc.mockResolvedValueOnce({ ...receipt, ...changes }); expect((await POST(request())).status).toBe(500);
    }
  });
  it('returns only current canonical mapping, quantity and revision and rejects wrong mapping or query shape', async () => {
    const response = await revision(getRequest(revisionPath), revisionContext);
    expect((await response.json()).data).toEqual({ productId: payload.productId, locationId: payload.locationId, revision: 4, quantity: 6 });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_zapier_stock_revision', { p_org: 'northline', p_product: payload.productId, p_location: payload.locationId });
    expect((await revision(getRequest(revisionPath + '?quantity=50'), revisionContext)).status).toBe(400);
    const invalidLocation = { params: Promise.resolve({ productId: payload.productId, locationId: 'STORE' }) };
    expect((await revision(getRequest(revisionPath), invalidLocation)).status).toBe(400);
    for (const changes of [{ productId: 'other' }, { locationId: 'SF-STORE' }, { quantity: -1 }, { revision: 2_147_483_648 }]) {
      m.rpc.mockResolvedValueOnce({ ...row, ...changes }); expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(500);
    }
    m.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND', 'Mapping not found.')); expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(404);
  });
  it('keeps bounded stock history readable to staff when ingestion is disabled', async () => {
    vi.stubEnv('AMBASSADORS_ZAPIER_STOCK_ADJUSTMENTS_ENABLED', 'false');
    for (const actor of ['manager_demo', 'operator_demo']) {
      const response = await source(staffRequest(actor)); expect(response.status).toBe(200); const data = (await response.json()).data;
      expect(data).toMatchObject({ enabled: false, configured: true, rows: [row], total: 1, limit: 400,
        endpoint: '/api/integrations/zapier/stock-adjustments', revisionEndpointTemplate: '/api/integrations/zapier/stock/{productId}/{locationId}/revision' });
      expect(JSON.stringify(data)).not.toMatch(/private-|fingerprint|token/);
      expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_zapier_stock_source', { p_org: 'northline', p_actor: actor });
    }
    vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', ''); expect((await (await source(staffRequest())).json()).data.configured).toBe(false);
  });
  it('denies customer, missing-session and parameterized history before storage', async () => {
    expect((await source(staffRequest('maya'))).status).toBe(403); expect((await source(getRequest('/api/v1/stock-source'))).status).toBe(403);
    expect((await source(staffRequest('manager_demo', '/api/v1/stock-source?productId=denim-wide-01'))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects hostile, duplicate, unbounded and inconsistent source data', async () => {
    for (const value of [{ ...sourceData, total: 0 }, { ...sourceData, limit: 500 }, { ...sourceData, rows: [row, row], total: 2 },
      { ...sourceData, rows: Array(401).fill(row), total: 401 }, { ...sourceData, rows: [{ ...row, locationId: 'WAREHOUSE' }] },
      { ...sourceData, rows: [{ ...row, quantity: -1 }] }, { ...sourceData, receipts: [receipt, receipt] }, { ...sourceData, receipts: Array(21).fill(receipt) },
      { ...sourceData, receipts: [{ ...receipt, revision: 3 }] }]) {
      m.rpc.mockResolvedValueOnce(value); expect((await source(staffRequest())).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({ ...sourceData, rows: [{ ...row }, { ...row, locationId: 'SF-STORE' }], total: 2 });
    expect((await source(staffRequest())).status).toBe(200);
  });
  it('hides private database failures and does not fabricate missing inventory', async () => {
    m.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND', 'Mapping not found.')); expect((await POST(request())).status).toBe(404);
    for (const action of [() => POST(request()), () => revision(getRequest(revisionPath), revisionContext), () => source(staffRequest())]) {
      m.rpc.mockRejectedValueOnce(new Error('private database credentials unavailable')); const response = await action();
      expect(response.status).toBe(500); expect(JSON.stringify(await response.json())).not.toContain('private database');
    }
  });
});
