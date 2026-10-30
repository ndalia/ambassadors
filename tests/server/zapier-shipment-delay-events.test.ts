import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: m.configured, rpc: m.rpc }));
import { POST } from '../../src/app/api/integrations/zapier/shipment-delay-events/route';
import { getZapierOrderSource } from '../../src/server/integrations/zapier-order-events';

const origin = 'http://127.0.0.1:3000'; const token = 'shipment-delay-fixture-' + 'a'.repeat(40);
const ids = Array.from({ length: 6 }, (_, n) => `${n + 1}1111111-1111-4111-8111-111111111111`);
const time = '2026-10-29T12:00:00.000Z'; const expires = '2026-10-30T12:00:00.000Z';
const input = { eventId: 'delay-event-one', kind: 'shipment.delayed', externalOrderId: 'merchant-order-one', occurredAt: time };
const saved = { id: ids[0], eventId: input.eventId, externalOrderId: input.externalOrderId, customerId: 'maya', purchaseFactId: ids[1],
  status: 'recorded', reason: null, delayId: ids[2], notificationId: ids[3], occurredAt: time, receivedAt: time, expiresAt: expires };
const fact = { id: ids[1], customerId: 'maya', externalOrderId: input.externalOrderId, productId: 'denim', productName: 'Denim', quantity: 1,
  paidTotalCents: 5000, currency: 'USD', source: 'merchant_reported', occurredAt: '2026-10-28T12:00:00Z', receivedAt: time };
const delay = { id: ids[2], customerId: 'maya', purchaseFactId: ids[1], externalOrderId: input.externalOrderId, productName: 'Denim',
  occurredAt: time, receivedAt: time, expiresAt: expires, notificationId: ids[3] };
const notification = { id: ids[3], customerId: 'maya', purchaseFactId: ids[1], workflowId: 'shipment_delay_update', sourceDelayId: ids[2],
  state: 'queued', step: 'queued', version: 0, attempt: 0, reasonCode: null, taskId: null, taskVersion: null, reasoningReceiptId: null,
  deliveryReceiptId: null, createdAt: time, updatedAt: time };
const staff = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
function req(value: unknown = input, headers: Record<string, string> = {}, urlOrigin = origin) {
  return new Request(urlOrigin + '/api/integrations/zapier/shipment-delay-events', { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });
}
beforeEach(() => {
  vi.resetAllMocks(); m.configured.mockReturnValue(true); m.rpc.mockResolvedValue(saved);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token); vi.stubEnv('AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'false');
});
afterEach(() => vi.unstubAllEnvs());

describe('Zapier shipment-delay ingestion boundary', () => {
  it('accepts only the bounded source event and derives all target authority in SQL', async () => {
    const response = await POST(req({ ...input, occurredAt: '2026-10-29T13:00:00+01:00' }));
    expect(response.status).toBe(200); expect((await response.json()).data).toEqual(saved);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_zapier_shipment_delay_event', { p_org: 'northline', p_event_id: input.eventId,
      p_external_order_id: input.externalOrderId, p_occurred_at: time, p_transport_enabled: false, p_bot_digest: null });
  });
  it.each(['customerId', 'productId', 'priceCents', 'discount', 'contactId', 'chatId', 'to', 'consented', 'orgId', 'transportEnabled', 'botDigest'])('rejects caller-selected %s before persistence', async key => {
    expect((await POST(req({ ...input, [key]: 'forged' }))).status).toBe(400); expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([{ eventId: 'short' }, { eventId: ' padded-event' }, { eventId: 'event\u0000-id' }, { externalOrderId: '' },
    { externalOrderId: 'order\nvalue' }, { externalOrderId: 'x'.repeat(161) }, { occurredAt: 'yesterday' }, { kind: 'order.completed' }])('rejects invalid bounded source input: %j', async invalid => {
    expect((await POST(req({ ...input, ...invalid }))).status).toBe(400); expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([['origin', origin], ['sec-fetch-site', 'same-origin'], ['authorization', 'Bearer wrong'], ['host', 'localhost:3000'],
    ['x-forwarded-host', 'public.invalid'], ['x-forwarded-for', '203.0.113.8']])('rejects browser/credential/origin evidence: %s', async (key, value) => {
    expect((await POST(req(input, { [key]: value }))).status).toBe(403); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects a public URL even if Host is forged to the configured loopback host', async () => {
    expect((await POST(req(input, { host: '127.0.0.1:3000' }, 'http://public.invalid'))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('requires its separate ingestion flag and configured database', async () => {
    vi.stubEnv('AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'true');
    expect((await POST(req())).status).toBe(503);
    vi.stubEnv('AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED', 'true'); m.configured.mockReturnValue(false);
    expect((await POST(req())).status).toBe(503); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('returns retryable 409 only for private missing-fact NULL and accepts the same payload after the fact appears', async () => {
    m.rpc.mockResolvedValueOnce(null);
    const response = await POST(req()); expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, error: { code: 'CONFLICT',
      message: 'Record the merchant purchase fact before retrying this shipment delay.', details: { reason: 'PURCHASE_FACT_REQUIRED', retryable: true } } });
    expect((await POST(req())).status).toBe(200); expect(m.rpc.mock.calls[0][1]).toEqual(m.rpc.mock.calls[1][1]);
  });
  it('captures bot/transport from current server configuration without accepting destination fields', async () => {
    const bot = '123456789:' + 'A'.repeat(40);
    vi.stubEnv('TELEGRAM_BOT_TOKEN', bot); vi.stubEnv('AMBASSADORS_SESSION_SECRET', 's'.repeat(48));
    vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true');
    expect((await POST(req())).status).toBe(200);
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_transport_enabled: true, p_bot_digest: createHash('sha256').update(bot).digest('hex') });
  });
  it.each(['DELAY_SCOPE_CHANGED', 'EVENT_TIME_IN_FUTURE', 'DELAY_BEFORE_PURCHASE'])('returns an immutable domain conflict receipt: %s', async reason => {
    m.rpc.mockResolvedValueOnce({ ...saved, status: 'conflict', reason, delayId: null, notificationId: null, expiresAt: null });
    const response = await POST(req()); expect(response.status).toBe(200); expect((await response.json()).data.reason).toBe(reason);
  });
  it.each([{ eventId: 'wrong-event' }, { externalOrderId: 'other-order' }, { occurredAt: '2026-10-28T12:00:00Z' },
    { expiresAt: '2026-11-01T12:00:00Z' }, { delayId: null }, { status: 'conflict' }])('fails closed for an unverifiable saved receipt: %j', async invalid => {
    m.rpc.mockResolvedValueOnce({ ...saved, ...invalid }); expect((await POST(req())).status).toBe(500);
  });
});

describe('bounded staff shipment-delay source projection', () => {
  function source() { return { customerId: 'maya', purchases: [fact], receipts: [], notifications: [notification], shipmentDelays: { delays: [delay], receipts: [saved] } }; }
  it('adds server-owned ingress metadata while preserving old source responses and disabled-ingress history', async () => {
    m.rpc.mockResolvedValueOnce(source()); vi.stubEnv('AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED', 'false');
    expect(await getZapierOrderSource(staff, 'maya')).toMatchObject({ shipmentDelays: { enabled: false, configured: true,
      endpoint: '/api/integrations/zapier/shipment-delay-events', delays: [delay], receipts: [saved] } });
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', purchases: [fact], receipts: [], notifications: [] });
    expect(await getZapierOrderSource(staff, 'maya')).not.toHaveProperty('shipmentDelays');
  });
  it('accepts independently bounded snapshots with an older parent or decision absent', async () => {
    m.rpc.mockResolvedValueOnce({ ...source(), purchases: [], notifications: [] });
    expect((await getZapierOrderSource(staff, 'maya')).shipmentDelays!.delays).toHaveLength(1);
  });
  it.each(['foreign delay', 'foreign receipt', 'wrong purchase', 'wrong notification', 'wrong delay source', 'missing delay source', 'old kind with delay source'])('rejects %s cross-scope rows', async invalid => {
    const data = structuredClone(source());
    if (invalid === 'foreign delay') data.shipmentDelays.delays[0].customerId = 'jordan';
    if (invalid === 'foreign receipt') data.shipmentDelays.receipts[0].customerId = 'jordan';
    if (invalid === 'wrong purchase') data.shipmentDelays.delays[0].externalOrderId = 'other-order';
    if (invalid === 'wrong notification') data.notifications[0].purchaseFactId = ids[5];
    if (invalid === 'wrong delay source') data.shipmentDelays.receipts[0].notificationId = ids[5];
    if (invalid === 'missing delay source') delete (data.notifications[0] as { sourceDelayId?: string }).sourceDelayId;
    if (invalid === 'old kind with delay source') data.notifications[0].workflowId = 'purchase_confirmation';
    m.rpc.mockResolvedValueOnce(data); await expect(getZapierOrderSource(staff, 'maya')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('keeps purchase event notification IDs bounded to two and staff access scoped', async () => {
    const data = source();
    const oldReceipt = { id: ids[5], eventId: 'purchase-event-one', externalOrderId: fact.externalOrderId, customerId: 'maya', status: 'recorded', reason: null,
      purchaseFactId: fact.id, notificationIds: [ids[0], ids[3], ids[4]], occurredAt: fact.occurredAt, receivedAt: time };
    m.rpc.mockResolvedValueOnce({ ...data, receipts: [oldReceipt] });
    await expect(getZapierOrderSource(staff, 'maya')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.rpc.mockClear();
    await expect(getZapierOrderSource({ ...staff, role: 'customer', actorId: 'maya', customerId: 'maya' }, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
