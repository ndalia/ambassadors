import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: m.configured, rpc: m.rpc }));
import { POST } from '../../src/app/api/integrations/mock/order-events/route';

const origin = 'http://127.0.0.1:3000';
const token = 'mock-zapier-server-token-' + 'a'.repeat(40);
const input = {
  eventId: 'mock-event-one',
  kind: 'order.completed',
  externalOrderId: 'mock-merchant-order-one',
  customerId: 'maya',
  productId: 'denim-wide-01',
  quantity: 2,
  paidTotalCents: 4000,
  currency: 'USD',
  occurredAt: '2026-10-28T12:00:00Z',
};
const receipt = {
  id: '11111111-1111-4111-8111-111111111111',
  eventId: input.eventId,
  externalOrderId: input.externalOrderId,
  customerId: input.customerId,
  status: 'recorded',
  reason: null,
  purchaseFactId: '22222222-2222-4222-8222-222222222222',
  notificationIds: [],
  occurredAt: '2026-10-28T12:00:00.000Z',
  receivedAt: '2026-10-28T12:00:00.000Z',
};

function request(value: unknown = input, headers: Record<string, string> = {}, requestOrigin = origin) {
  return new Request(`${requestOrigin}/api/integrations/mock/order-events`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(value),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.configured.mockReturnValue(true);
  m.rpc.mockResolvedValue(receipt);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_ZAPIER_TOKEN', token);
  vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'true');
  vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'server-only');
  vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 's'.repeat(48));
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456789:' + 'A'.repeat(40));
});
afterEach(() => vi.unstubAllEnvs());

describe('provider-free mock Zapier order route', () => {
  it('forces transport off even when every real transport flag is enabled', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_zapier_order_event', expect.objectContaining({
      p_transport_enabled: false,
      p_bot_digest: null,
      p_event_id: input.eventId,
      p_customer: input.customerId,
      p_external_order_id: input.externalOrderId,
    }));
    expect((await response.json()).data).toEqual(receipt);
  });

  it('rejects a hosted Supabase URL before RPC or any downstream provider work', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://hosted.supabase.co');
    expect((await POST(request())).status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['browser origin', { origin }],
    ['wrong token', { authorization: 'Bearer wrong' }],
    ['forwarded public host', { 'x-forwarded-host': 'public.invalid' }],
  ])('rejects %s before RPC', async (_label, headers) => {
    expect((await POST(request(input, headers))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
