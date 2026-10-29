import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
import { POST } from '../../src/app/api/integrations/zapier/order-events/route';
import { getMerchantOrderHistory, merchantHistoryRows } from '../../src/server/integrations/zapier-order-events';
const origin = 'http://127.0.0.1:3000'; const token = 'unit-zapier-secret-' + 'a'.repeat(40);
const input = { eventId: 'event-one', kind: 'order.completed', externalOrderId: 'merchant-order-one', customerId: 'maya', productId: 'denim-01', quantity: 2, paidTotalCents: 4000, currency: 'USD', occurredAt: '2026-10-28T12:00:00Z' };
const receipt = { id: '11111111-1111-4111-8111-111111111111', eventId: input.eventId, externalOrderId: input.externalOrderId, customerId: 'maya', status: 'recorded', reason: null, purchaseFactId: '22222222-2222-4222-8222-222222222222', notificationIds: [], occurredAt: input.occurredAt, receivedAt: input.occurredAt };
function request(value: unknown, headers: Record<string, string> = {}) { return new Request(origin + '/api/integrations/zapier/order-events', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) }); }
beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE','local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO','true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN',origin); vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN',token); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED','true'); m.rpc.mockResolvedValue(receipt); });
afterEach(() => vi.unstubAllEnvs());
describe('merchant order integration', () => {
  it('accepts only authenticated bounded fact fields and sends server-owned scope', async () => {
    expect((await POST(request(input))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_zapier_order_event', expect.objectContaining({ p_org:'northline', p_product:'denim-01', p_paid_total_cents:4000, p_occurred_at:'2026-10-28T12:00:00.000Z' }));
    for (const extra of [{ orgId:'other' }, { priceCents:1 }, { chatId:'123' }, { contactId:'abc' }, { agentId:'other' }, { discount:90 }]) expect((await POST(request({ ...input, ...extra }))).status).toBe(400);
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it('rejects browser origins, forged credentials, disabled ingestion and invalid amounts before RPC', async () => {
    expect((await POST(request(input, { origin }))).status).toBe(403);
    expect((await POST(request(input, { authorization:'Bearer wrong' }))).status).toBe(403);
    for (const invalid of [{quantity:0},{quantity:101},{paidTotalCents:-1},{paidTotalCents:100000001},{currency:'EUR'},{kind:'order.created'}]) expect((await POST(request({ ...input, ...invalid }))).status).toBe(400);
    vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED','false'); expect((await POST(request(input))).status).toBe(503); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('derives disabled and rotated transport snapshots server-side without changing the event payload', async () => {
    const firstToken = '123456789:' + 'A'.repeat(40);
    const secondToken = '987654321:' + 'B'.repeat(40);
    vi.stubEnv('AMBASSADORS_SESSION_SECRET','s'.repeat(40)); vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED','true');
    vi.stubEnv('TELEGRAM_BOT_TOKEN',firstToken); vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED','false');
    expect((await POST(request(input))).status).toBe(200);
    expect(m.rpc.mock.calls[0]![1]).toMatchObject({ p_transport_enabled:false, p_bot_digest:createHash('sha256').update(firstToken).digest('hex') });
    vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED','true'); vi.stubEnv('TELEGRAM_BOT_TOKEN',secondToken);
    expect((await POST(request(input))).status).toBe(200);
    expect(m.rpc.mock.calls[1]![1]).toMatchObject({ p_transport_enabled:true, p_bot_digest:createHash('sha256').update(secondToken).digest('hex') });
    const [{ p_transport_enabled: _a, p_bot_digest: _b, ...first }, { p_transport_enabled: _c, p_bot_digest: _d, ...second }] = m.rpc.mock.calls.map(call => call[1]);
    expect(first).toEqual(second);
    expect((await POST(request({ ...input, transportEnabled:true, botDigest:'forged' }))).status).toBe(400);
  });
  it('reads recorded history while ingest is disabled and never hides an RPC failure', async () => {
    const principal = { actorId:'maya', customerId:'maya', role:'customer' as const, orgId:'northline' as const, expiresAt: Date.now()+60000 };
    const fact = { id:receipt.purchaseFactId, customerId:'maya', externalOrderId:input.externalOrderId, productId:'denim-01', productName:'Denim', quantity:2, paidTotalCents:4000, currency:'USD', source:'merchant_reported', occurredAt:input.occurredAt, receivedAt:input.occurredAt };
    vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED','false'); m.rpc.mockResolvedValueOnce([fact]);
    expect(merchantHistoryRows(await getMerchantOrderHistory(principal,'maya'))).toMatchObject([{ orderId:fact.id, source:'merchant_reported', externalOrderId:fact.externalOrderId, totalCents:4000 }]);
    m.rpc.mockRejectedValueOnce(new Error('missing RPC')); await expect(getMerchantOrderHistory(principal,'maya')).rejects.toThrow('missing RPC');
  });
});
