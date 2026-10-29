import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { POST } from '../../src/app/api/integrations/zapier/catalog-updates/route';
import { GET as revision } from '../../src/app/api/integrations/zapier/catalog/[productId]/revision/route';
import { GET as source } from '../../src/app/api/v1/catalog-source/route';

const origin = 'http://127.0.0.1:3000';
const token = 'unit-catalog-secret-' + 'a'.repeat(40);
const payload = { eventId: 'catalog-event-001', productId: 'denim-wide-01', occurredAt: '2026-10-28T14:30:01.123456-07:00', expectedRevision: 3,
  patch: { priceCents: 7900, isSale: true, tags: [' Neutral ', 'denim', 'NEUTRAL'] } };
const receipt = { id: '11111111-1111-4111-8111-111111111111', eventId: payload.eventId, productId: payload.productId, status: 'applied', reason: null,
  expectedRevision: 3, revision: 4, appliedFields: ['priceCents', 'isSale', 'tags'], occurredAt: '2026-10-28T21:30:01.123Z',
  receivedAt: '2026-10-28T21:30:02.000Z', appliedAt: '2026-10-28T21:30:02.000Z', fingerprint: 'private-fingerprint', token: 'private-credential' };
const product = { id: payload.productId, name: 'Wide Leg Denim', category: 'denim', color: 'cream', tags: ['denim', 'neutral'], priceCents: 7900, isSale: true, imageHint: 'cream denim' };
const sourceData = { products: [{ product, revision: 4, lastSourceAt: receipt.occurredAt }], total: 1, limit: 200, receipts: [receipt], token: 'private-credential' };
const revisionPath = `/api/integrations/zapier/catalog/${payload.productId}/revision`;
const revisionContext = { params: Promise.resolve({ productId: payload.productId }) };
function request(value: unknown = payload, headers: Record<string, string> = {}, url = origin + '/api/integrations/zapier/catalog-updates') {
  return new Request(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });
}
function getRequest(path: string, headers: Record<string, string> = {}) { return new Request(origin + path, { headers: { authorization: `Bearer ${token}`, ...headers } }); }
function staffRequest(role = 'manager_demo', path = '/api/v1/catalog-source') {
  return new Request(origin + path, { headers: { cookie: issueSession(role).cookie.split(';')[0]! } });
}
beforeEach(() => {
  vi.resetAllMocks(); m.configured = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'catalog-unit-session-secret-at-least-32-characters');
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token); vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'false');
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_revision') ? { productId: payload.productId, revision: 4, fingerprint: 'private-fingerprint' } : name.endsWith('_source') ? sourceData : receipt);
});
afterEach(() => vi.unstubAllEnvs());

describe('local authenticated Zapier catalog adapter', () => {
  it('normalizes source time and tags and sends only server-owned scope to the atomic writer', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_zapier_catalog_update', {
      p_org: 'northline', p_event_id: payload.eventId, p_product: payload.productId, p_occurred_at: receipt.occurredAt,
      p_expected_revision: 3, p_patch: { priceCents: 7900, isSale: true, tags: ['denim', 'neutral'] },
    });
    const data = (await response.json()).data;
    expect(data).toMatchObject({ eventId: payload.eventId, status: 'applied', revision: 4 });
    expect(JSON.stringify(data)).not.toMatch(/private-|fingerprint|token|patch/);
  });

  it('requires the integration bearer even for a staff session and rejects browser requests', async () => {
    for (const authorization of ['', 'Bearer wrong', `Bearer ${token}x`, `bearer ${token}`, `Basic ${token}`]) {
      expect((await POST(request(payload, { authorization }))).status).toBe(403);
    }
    const cookie = issueSession('manager_demo').cookie.split(';')[0]!;
    expect((await POST(request(payload, { authorization: '', cookie }))).status).toBe(403);
    for (const headers of [{ origin }, { origin: 'null' }, { 'sec-fetch-site': 'same-origin' }] as Record<string, string>[]) {
      expect((await POST(request(payload, headers))).status).toBe(403);
      expect((await revision(getRequest(revisionPath, headers), revisionContext)).status).toBe(403);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('rejects remote hosts and spoofed forwarding metadata before private storage', async () => {
    for (const headers of [{ host: 'remote.invalid' }, { 'x-forwarded-host': 'remote.invalid' }, { 'x-forwarded-for': '192.0.2.1' }, { 'x-forwarded-for': '127.0.0.1, 192.0.2.1' }] as Record<string, string>[]) {
      expect((await POST(request(payload, headers))).status).toBe(403);
    }
    expect((await POST(request(payload, {}, 'https://remote.invalid/api/integrations/zapier/catalog-updates'))).status).toBe(403);
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    expect((await POST(request())).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('gates catalog separately and fails closed when the credential or database is unavailable', async () => {
    vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'false');
    vi.stubEnv('AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'true');
    expect((await POST(request())).status).toBe(503);
    expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(503);
    vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'true');
    for (const credential of ['short', ' ' + token]) {
      vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', credential);
      expect((await POST(request())).status).toBe(503);
    }
    vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token); m.configured = false;
    expect((await POST(request())).status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('rejects authority, stock, content and malformed patch fields without a write', async () => {
    const patches = [{}, { stock: 100 }, { onlineQty: 100 }, { name: 'changed' }, { category: 'changed' }, { color: 'changed' }, { imageHint: 'changed' },
      { customerId: 'maya' }, { consented: true }, { agentId: 'forged' }, { priceCents: 0 }, { priceCents: 1000001 }, { priceCents: 1.5 }, { priceCents: '7900' },
      { isSale: 'true' }, { tags: [''] }, { tags: [' '] }, { tags: ['x'.repeat(41)] }, { tags: Array(13).fill('denim') }, { tags: [12] }];
    for (const patch of patches) expect((await POST(request({ ...payload, patch }))).status).toBe(400);
    for (const extra of [{ orgId: 'other' }, { actorId: 'manager_demo' }, { priceCents: 1 }, { idempotencyKey: 'alternate-key' }]) {
      expect((await POST(request({ ...payload, ...extra }))).status).toBe(400);
    }
    for (const change of [{ eventId: 'short' }, { eventId: ' catalog-event-001' }, { productId: '' }, { productId: 'x'.repeat(121) },
      { expectedRevision: -1 }, { expectedRevision: 1.5 }, { expectedRevision: 2147483648 }, { occurredAt: '2026-10-28T14:30:01' }, { occurredAt: 'yesterday' }]) {
      expect((await POST(request({ ...payload, ...change }))).status).toBe(400);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('accepts a newer no-op receipt without inventing applied fields', async () => {
    m.rpc.mockResolvedValueOnce({ ...receipt, appliedFields: [] });
    const response = await POST(request({ ...payload, patch: { isSale: true } }));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ status: 'applied', revision: 4, appliedFields: [] });
  });

  it('returns saved replay, stale and conflict receipts and never retries a changed replay', async () => {
    const first = (await (await POST(request())).json()).data;
    expect((await (await POST(request())).json()).data).toEqual(first);
    for (const reason of ['SOURCE_EVENT_NOT_NEWER', 'REVISION_MISMATCH', 'EVENT_TIME_IN_FUTURE', 'CATALOG_DRIFT']) {
      const status = reason === 'SOURCE_EVENT_NOT_NEWER' ? 'ignored_stale' : 'conflict';
      m.rpc.mockResolvedValueOnce({ ...receipt, status, reason, revision: 3, appliedFields: [], appliedAt: null });
      const response = await POST(request());
      expect(response.status).toBe(200); expect((await response.json()).data).toMatchObject({ status, reason });
    }
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'Event payload changed.'));
    expect((await POST(request({ ...payload, patch: { priceCents: 8000 } }))).status).toBe(409);
    expect(m.rpc).toHaveBeenCalledTimes(7);
  });

  it('rejects malformed or mismatched write receipts instead of claiming success', async () => {
    for (const changes of [{ eventId: 'another-event' }, { productId: 'another-product' }, { expectedRevision: 2 }, { revision: 3 },
      { occurredAt: '2026-10-28T21:30:01.124Z' }, { reason: 'CATALOG_DRIFT' }, { appliedAt: null }, { appliedFields: ['tags', 'tags'] },
      { status: 'conflict', reason: 'REVISION_MISMATCH' }, { status: 'ignored_stale', reason: 'REVISION_MISMATCH', appliedFields: [], appliedAt: null }]) {
      m.rpc.mockResolvedValueOnce({ ...receipt, ...changes });
      expect((await POST(request())).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({ ...receipt, appliedFields: ['tags'] });
    expect((await POST(request({ ...payload, patch: { priceCents: 7900 } }))).status).toBe(500);
    m.rpc.mockRejectedValueOnce(new Error('private storage unavailable'));
    const response = await POST(request()); expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private storage');
  });

  it('returns the bound revision only and propagates missing product and storage failures', async () => {
    const response = await revision(getRequest(revisionPath), revisionContext);
    expect((await response.json()).data).toEqual({ productId: payload.productId, revision: 4 });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_zapier_catalog_revision', { p_org: 'northline', p_product: payload.productId });
    expect((await revision(getRequest(revisionPath + '?orgId=other'), revisionContext)).status).toBe(400);
    m.rpc.mockResolvedValueOnce({ productId: 'another-product', revision: 4 });
    expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(500);
    m.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND', 'Product not found.'));
    expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(404);
    m.rpc.mockRejectedValueOnce(new Error('RPC missing'));
    expect((await revision(getRequest(revisionPath), revisionContext)).status).toBe(500);
  });

  it('keeps safe catalog history available to both staff roles when ingestion is disabled', async () => {
    vi.stubEnv('AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED', 'false');
    for (const actor of ['manager_demo', 'operator_demo']) {
      const response = await source(staffRequest(actor)); expect(response.status).toBe(200);
      const data = (await response.json()).data;
      expect(data).toMatchObject({ enabled: false, configured: true, total: 1, products: [{ product }],
        endpoint: '/api/integrations/zapier/catalog-updates', revisionEndpointTemplate: '/api/integrations/zapier/catalog/{productId}/revision' });
      expect(JSON.stringify(data)).not.toMatch(/private-|fingerprint|token/);
      expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_zapier_catalog_source', { p_org: 'northline', p_actor: actor });
    }
    vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', '');
    expect((await (await source(staffRequest())).json()).data.configured).toBe(false);
  });

  it('denies customer, missing-session and parameterized source access before reading storage', async () => {
    expect((await source(staffRequest('maya'))).status).toBe(403);
    expect((await source(getRequest('/api/v1/catalog-source'))).status).toBe(403);
    expect((await source(staffRequest('manager_demo', '/api/v1/catalog-source?customerId=maya'))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('fails source reads closed on malformed, duplicate, unbounded or unavailable storage', async () => {
    for (const value of [{ ...sourceData, total: 0 }, { ...sourceData, products: [...sourceData.products, ...sourceData.products], total: 2 },
      { ...sourceData, products: Array(201).fill(sourceData.products[0]), total: 201 }, { ...sourceData, receipts: Array(21).fill(receipt) },
      { ...sourceData, receipts: [{ ...receipt, revision: 3 }] }, { ...sourceData, products: [{ ...sourceData.products[0], revision: -1 }] }]) {
      m.rpc.mockResolvedValueOnce(value);
      expect((await source(staffRequest())).status).toBe(500);
    }
    m.rpc.mockRejectedValueOnce(new Error('missing source RPC'));
    expect((await source(staffRequest())).status).toBe(500);
  });
});
