import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), context: vi.fn(), order: vi.fn(), history: vi.fn(), historyPage: vi.fn(), profile: vi.fn(), preference: vi.fn(), feedback: vi.fn(),
  catalog: [] as Array<{ product: { id: string }; onlineQty: number; storeQty: number }>,
  principal: { actorId: 'maya', orgId: 'northline', role: 'customer', customerId: 'maya', expiresAt: Date.now() + 60000 } }));
vi.mock('../../src/server/hosted-auth', () => ({ getHostedAppOrigin: () => 'https://invited.example.test', resolveHostedPrincipal: async () => m.principal }));
vi.mock('../../src/server/db', () => ({ rpc: m.rpc, isDbConfigured: () => true, ORG_ID: 'northline' }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.profile, getCatalog: async () => [],
  getCatalogWithStock: async () => m.catalog,
  getCatalogWithStockByIds: async (ids: string[]) => m.catalog.filter(item => ids.includes(item.product.id)) }));
vi.mock('../../src/server/agents/customer-context', async original => ({ ...await original<typeof import('../../src/server/agents/customer-context')>(), getCustomerContext: m.context, setCustomerMessagingPreference: m.preference }));
vi.mock('../../src/server/agents/recommendation-feedback', async original => ({ ...await original<typeof import('../../src/server/agents/recommendation-feedback')>(), setRecommendationFeedback: m.feedback }));
vi.mock('../../src/server/tools/commerce', () => ({ createSimulatedOrder: m.order }));
vi.mock('../../src/server/portal-order-history', async original => ({ ...await original<typeof import('../../src/server/portal-order-history')>(), getPortalOrderHistory: m.history, getPortalOrderHistoryPage: m.historyPage }));
import { POST as issueDelegation } from '../../src/app/api/v1/agent-delegations/route';
import { GET as agentCard } from '../../src/app/api/a2a/agent-card/route';
import { resolveExternalAgent } from '../../src/server/policies/external-agent';
import { hostedPortal } from '../../src/server/hosted-portal';
const origin = 'https://invited.example.test';
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  m.principal = { actorId: 'maya', orgId: 'northline', role: 'customer', customerId: 'maya', expiresAt: Date.now() + 60000 };
  m.rpc.mockImplementation(async (name: string) => name === 'ambassadors_hosted_rate_limit' ? { allowed: true, retryAfterSeconds: 0 } : { version: 'invited-mvp-v1', ready: true, missing: [] });
  m.context.mockResolvedValue({ customer: { id: 'maya' }, recommendations: [] });
  m.profile.mockResolvedValue({ id: 'maya', name: 'Maya', consented: true, privateExtra: 'not_in_picker' });
  m.history.mockResolvedValue({ customerId: 'maya', orders: [] });
  m.historyPage.mockResolvedValue({ customerId: 'maya', orders: [], total: 0, nextCursor: null, limit: 1 });
  m.order.mockResolvedValue({ run: { state: 'completed' }, receipt: { id: 'saved-receipt' } });
});
afterEach(() => vi.unstubAllEnvs());
function request(path: string, payload?: unknown) { return new Request(`${origin}/api/v1/portal/${path}`, { method: payload === undefined ? 'GET' : 'POST', headers: { origin, 'content-type': 'application/json' }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }); }
describe('hosted customer-owned storefront adapter', () => {
  it('opens the verified customer session without issuing any persona cookie', async () => {
    const response = await hostedPortal(request('session'), ['session']); const result = await response.json();
    expect(response.status).toBe(200); expect(response.headers.get('set-cookie')).toBeNull();
    expect(result.data).toMatchObject({ customerId: 'maya', role: 'customer', simulated: true });
  });
  it('returns only the owned picker identity and permits own history when recommendation consent is off', async () => {
    m.profile.mockResolvedValue({ id: 'maya', name: 'Maya', consented: false });
    expect((await (await hostedPortal(request('customers'), ['customers'])).json()).data).toEqual([{ id: 'maya', name: 'Maya' }]);
    expect((await hostedPortal(request('order-history'), ['order-history'])).status).toBe(200); expect(m.history).toHaveBeenCalledWith(m.principal);
  });
  it.each(['customer?customerId=jordan', 'order-history?customerId=jordan', 'session?customerId=jordan'])('rejects foreign customer query %s before any resource read', async path => {
    expect((await hostedPortal(request(path), [path.split('?')[0]!])).status).toBe(403);
    expect(m.context).not.toHaveBeenCalled(); expect(m.history).not.toHaveBeenCalled();
  });
  it('routes bounded history reads through the owned customer and rejects foreign history before access', async () => {
    expect((await hostedPortal(request('order-history/page?customerId=maya&limit=1'), ['order-history', 'page'])).status).toBe(200);
    expect(m.historyPage).toHaveBeenCalledWith(m.principal, { customerId: 'maya', limit: 1, cursor: null });
    m.historyPage.mockClear();
    expect((await hostedPortal(request('order-history/page?customerId=jordan&limit=1'), ['order-history', 'page'])).status).toBe(403);
    expect(m.historyPage).not.toHaveBeenCalled();
  });
  it('rejects a staff session rather than constructing a customer principal', async () => {
    m.principal = { ...m.principal, role: 'manager', actorId: 'manager_demo', customerId: '' };
    expect((await hostedPortal(request('session'), ['session'])).status).toBe(403); expect(m.profile).not.toHaveBeenCalled();
  });
  it('binds a purchase to the session and skips every outbound provider path', async () => {
    const payload = { productId: 'dew-cleanser', qty: 1, authorizationToken: 'a'.repeat(43), idempotencyKey: 'hosted-order-once' };
    const response = await hostedPortal(request('orders', payload), ['orders']); const result = await response.json();
    expect(response.status).toBe(200); expect(result.data.outreach.status).toBe('skipped');
    expect(m.order).toHaveBeenCalledWith({ customerId: 'maya', orgId: 'northline', actor: 'customer', allowPurchases: true }, payload);
    expect((await hostedPortal(request('orders', { ...payload, customerId: 'jordan' }), ['orders'])).status).toBe(403);
    expect(m.order).toHaveBeenCalledTimes(1);
  });
  it('rejects malformed price/discount authority before purchase', async () => {
    expect((await hostedPortal(request('orders', { productId: 'dew-cleanser', qty: 1, authorizationToken: 'a'.repeat(43), idempotencyKey: 'hosted-order-once', priceCents: 1 }), ['orders'])).status).toBe(400);
    expect(m.order).not.toHaveBeenCalled();
  });
  it('derives feedback ownership when no optional customer ID is supplied', async () => {
    const payload = { productId: 'dew-cleanser', value: 'not_for_me', expectedFeedbackRevision: 0, idempotencyKey: 'hosted-feedback-once' };
    expect((await hostedPortal(request('recommendation-feedback', payload), ['recommendation-feedback'])).status).toBe(200);
    expect(m.feedback).toHaveBeenCalledWith(m.principal, { ...payload, customerId: 'maya' });
  });
  it('requires explicit same-origin mutations and keeps Telegram unavailable', async () => {
    const response = await hostedPortal(new Request(`${origin}/api/v1/portal/preferences`, { method: 'POST', headers: { origin: 'https://other.test', 'content-type': 'application/json' }, body: '{}' }), ['preferences']);
    expect(response.status).toBe(403); expect(m.preference).not.toHaveBeenCalled();
    expect((await hostedPortal(request('telegram'), ['telegram'])).status).toBe(503);
  });
  it('reuses owned Telegram linking with a Secure hosted-path cookie and same-browser confirmation', async () => {
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'true'); vi.stubEnv('TELEGRAM_BOT_TOKEN', '12345678:' + 'a'.repeat(32)); vi.stubEnv('TELEGRAM_BOT_USERNAME', 'fixture_bot');
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', 'h'.repeat(40)); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN', 'w'.repeat(40));
    const linkId = '11111111-1111-4111-8111-111111111111';
    m.rpc.mockImplementation(async (name: string) => name.endsWith('_link_issue') ? { id: linkId, customerId: 'maya', state: 'waiting_for_telegram', expiresAt: new Date(Date.now() + 600000).toISOString() }
      : name.includes('telegram_contact_') || name.endsWith('_link_confirm') ? { customerId: 'maya', contact: null } : { version: 'invited-mvp-v1', ready: true, missing: [] });
    expect((await hostedPortal(request('telegram?customerId=maya'), ['telegram'])).status).toBe(200);
    const response = await hostedPortal(request('telegram/links', { customerId: 'maya', purpose: 'transactional_and_proactive', expectedContactRevision: null, idempotencyKey: 'hosted-link-issue' }), ['telegram', 'links']);
    expect(response.status).toBe(200); const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain('Path=/api/v1/portal/telegram'); expect(cookie).toContain('Secure'); expect(cookie).toContain('HttpOnly; SameSite=Strict');
    const input = { customerId: 'maya', expectedContactRevision: null, idempotencyKey: 'hosted-link-confirm' };
    expect((await hostedPortal(request(`telegram/links/${linkId}/confirm`, input), ['telegram', 'links', linkId, 'confirm'])).status).toBe(403);
    const bound = request(`telegram/links/${linkId}/confirm`, input); bound.headers.set('cookie', cookie.split(';', 1)[0]);
    expect((await hostedPortal(bound, ['telegram', 'links', linkId, 'confirm'])).status).toBe(200);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_telegram_link_confirm', expect.objectContaining({ p_actor: 'maya', p_expected_revision: null }));
    for (const action of ['purpose', 'revoke']) {
      const body = { customerId: 'jordan', expectedRevision: 1, idempotencyKey: 'hosted-link-' + action, ...(action === 'purpose' ? { purpose: 'transactional' } : {}) };
      expect((await hostedPortal(request(`telegram/contacts/${linkId}/${action}`, body), ['telegram', 'contacts', linkId, action])).status).toBe(403);
    }
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'false');
    expect((await hostedPortal(request('telegram?customerId=maya'), ['telegram'])).status).toBe(503);
    expect((await hostedPortal(request(`telegram/contacts/${linkId}/revoke`, { customerId: 'maya', expectedRevision: 1, idempotencyKey: 'hosted-revoke-off' }), ['telegram', 'contacts', linkId, 'revoke'])).status).toBe(503);
  });
});

describe('invited pilot excluded external capabilities', () => {
  it('does not resolve external execution authority or advertise an active agent card', async () => {
    await expect(resolveExternalAgent(new Request(`${origin}/api/mcp`, { method: 'POST', headers: { authorization: 'Bearer amb_' + 'a'.repeat(64) } }))).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    const response = agentCard(new Request(`${origin}/api/a2a/agent-card`));
    expect(response.status).toBe(503); expect(await response.json()).not.toHaveProperty('supportedInterfaces');
  });
  it('keeps excluded transports disabled when pilot configuration is incomplete', async () => {
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', '');
    await expect(resolveExternalAgent(new Request(`${origin}/api/mcp`, { method: 'POST', headers: { authorization: 'Bearer amb_' + 'a'.repeat(64) } }))).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(agentCard(new Request(`${origin}/api/a2a/agent-card`)).status).toBe(503);
  });
  it('rejects delegation issuance without creating a persisted grant', async () => {
    const response = await issueDelegation(new Request(`${origin}/api/v1/agent-delegations`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ allowPurchases: true, expiresInSeconds: 3600, idempotencyKey: 'pilot-no-delegation' }) }));
    expect(response.status).toBe(503); expect(m.rpc.mock.calls.some(call => call[0] === 'ambassadors_issue_agent_delegation')).toBe(false);
  });
});
