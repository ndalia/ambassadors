import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ customer: vi.fn(), order: vi.fn(), context: vi.fn(), generate: vi.fn(), rpc: vi.fn(), preference: vi.fn(), dispatch: vi.fn(), confirmation: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, getDb: vi.fn(), rpc: mocks.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.customer }));
vi.mock('../../src/server/tools/commerce', () => ({ createSimulatedOrder: mocks.order }));
vi.mock('../../src/server/agents/customer-context', async () => {
  const { z } = await import('zod');
  return { getCustomerContext: mocks.context, setCustomerMessagingPreference: mocks.preference,
    customerMessagingInput: z.object({ messagePreference: z.enum(['proactive', 'transactional', 'none']), idempotencyKey: z.string().min(8).max(160) }).strict() };
});
vi.mock('../../src/server/agents/task-reasoning', () => ({ generateTaskReasoning: mocks.generate }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: vi.fn() }));
vi.mock('../../src/server/workflow-jobs', () => ({ durablePurchaseJobsEnabled: () => process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true', getPurchaseDispatch: mocks.dispatch }));
vi.mock('../../src/server/workflows', () => ({ sendPurchaseConfirmation: mocks.confirmation,
  reservePurchaseWorkflow: vi.fn(), authorizePurchaseWorkflow: vi.fn(), settlePurchaseWorkflow: vi.fn() }));
import { getPrincipal, issueSession } from '../../src/server/auth';
import { issuePortalSession, resolvePortalPrincipal, PORTAL_COOKIE } from '../../src/server/portal';
import { POST as consent } from '../../src/app/api/portal/consents/route';
import { POST as order } from '../../src/app/api/portal/orders/route';
import { POST as preference } from '../../src/app/api/portal/preferences/route';
import { GET as customer } from '../../src/app/api/portal/customer/route';
const origin = 'http://127.0.0.1:3000';
let cookies: string;
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'portal-unit-test-session-secret-at-least-32-characters');
  mocks.customer.mockImplementation(async (id: string) => ({ id, consented: true }));
  const portal = await issuePortalSession('maya');
  cookies = `${issueSession('operator_demo').cookie.split(';')[0]}; ${portal.cookie.split(';')[0]}`;
  mocks.order.mockResolvedValue({ run: { id: 'run-id', state: 'completed' }, receipt: { id: 'receipt-id' } });
  mocks.dispatch.mockResolvedValue({ mode: 'legacy', enabled: false, jobs: [] });
  mocks.confirmation.mockResolvedValue({ status: 'skipped', reason: 'Customer opted out.' });
  mocks.context.mockResolvedValue({ messagePreference: 'none' });
});
afterEach(() => vi.unstubAllEnvs());
function request(path: string, payload?: unknown, cookie = cookies) {
  return new Request(`${origin}/api/portal/${path}`, { method: payload ? 'POST' : 'GET', headers: { origin, cookie,
    ...(payload ? { 'content-type': 'application/json' } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
}

describe('separate storefront customer authority', () => {
  it('keeps staff and portal customer cookies independent in the same browser', async () => {
    expect(getPrincipal(request('customer')).role).toBe('operator');
    expect(await resolvePortalPrincipal(request('customer'))).toMatchObject({ role: 'customer', customerId: 'maya' });
    expect((await issuePortalSession('maya')).cookie).toContain('Path=/api/portal; HttpOnly; SameSite=Strict');
  });
  it('refuses workspace-only or staff-signed portal cookies', async () => {
    const staffCookie = issueSession('operator_demo').cookie.split(';')[0];
    await expect(resolvePortalPrincipal(request('customer', undefined, staffCookie))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const forged = staffCookie.replace('ambassadors_demo_session=', `${PORTAL_COOKIE}=`);
    await expect(resolvePortalPrincipal(request('customer', undefined, forged))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('rejects a different customer when minting scoped purchase consent', async () => {
    const response = await consent(request('consents', { customerId: 'jordan', productId: 'tee-black-01', maxPriceCents: 3200, idempotencyKey: 'portal-consent-001' }));
    expect(response.status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('uses portal authority for purchases and honors opt-out before any model or outreach call', async () => {
    const response = await order(request('orders', { productId: 'tee-black-01', qty: 1, authorizationToken: 'a'.repeat(40), idempotencyKey: 'portal-order-001' }));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ order: { run: { state: 'completed' } }, outreach: { status: 'skipped' } });
    expect(mocks.order).toHaveBeenCalledWith({ customerId: 'maya', orgId: 'northline', actor: 'customer', allowPurchases: true }, expect.anything());
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('keeps existing durable jobs authoritative across flag changes and order replay', async () => {
    mocks.dispatch.mockResolvedValue({ mode: 'durable', enabled: true, jobs: [{ id: 'saved-job', sourceReceiptId: 'receipt-id' }] });
    for (const flag of ['false', 'true', 'false']) {
      vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', flag);
      const response = await order(request('orders', { productId: 'tee-black-01', qty: 1, authorizationToken: 'a'.repeat(40), idempotencyKey: 'portal-replay-001' }));
      expect((await response.json()).data.workflowJobs).toEqual([{ id: 'saved-job', sourceReceiptId: 'receipt-id' }]);
    }
    expect(mocks.confirmation).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('records configuration drift or unreadable dispatch without inline provider fallback', async () => {
    vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true');
    for (const dispatch of [{ mode: 'legacy', enabled: false, jobs: [] }, { mode: 'durable', enabled: true, jobs: [] }, { mode: 'blocked', enabled: true, jobs: [] }]) {
      mocks.dispatch.mockResolvedValueOnce(dispatch);
      const response = await order(request('orders', { productId: 'tee-black-01', qty: 1, authorizationToken: 'a'.repeat(40), idempotencyKey: 'portal-drift-001' }));
      expect(response.status).toBe(200); expect((await response.json()).data.outreach.status).toBe('failed');
    }
    vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'false'); mocks.dispatch.mockRejectedValueOnce(new Error('DB unavailable'));
    const response = await order(request('orders', { productId: 'tee-black-01', qty: 1, authorizationToken: 'a'.repeat(40), idempotencyKey: 'portal-drift-002' }));
    expect((await response.json()).data.outreach.status).toBe('failed');
    expect(mocks.confirmation).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('rejects caller prices and cross-origin mutations before commerce', async () => {
    const payload = { productId: 'tee-black-01', qty: 1, authorizationToken: 'a'.repeat(40), idempotencyKey: 'portal-order-001', priceCents: 1 };
    expect((await order(request('orders', payload))).status).toBe(400);
    const foreign = new Request(`${origin}/api/portal/orders`, { method: 'POST', headers: { cookie: cookies, origin: 'https://evil.invalid', 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    expect((await order(foreign)).status).toBe(403);
    expect(mocks.order).not.toHaveBeenCalled();
  });
  it('rejects stale storefront identity after another tab replaces the portal cookie', async () => {
    const jordan = await issuePortalSession('jordan');
    const replaced = `${issueSession('operator_demo').cookie.split(';')[0]}; ${jordan.cookie.split(';')[0]}`;
    const approval = { customerId: 'maya', productId: 'tee-black-01', maxPriceCents: 3200, idempotencyKey: 'cross-tab-consent-001' };
    const purchase = { customerId: 'maya', productId: 'tee-black-01', qty: 1, authorizationToken: 'a'.repeat(40), idempotencyKey: 'cross-tab-order-001' };
    expect((await consent(request('consents', approval, replaced))).status).toBe(403);
    expect((await order(request('orders', purchase, replaced))).status).toBe(403);
    expect((await preference(request('preferences', { customerId: 'maya', messagePreference: 'none', idempotencyKey: 'cross-tab-pref-001' }, replaced))).status).toBe(403);
    expect((await customer(request('customer?customerId=maya', undefined, replaced))).status).toBe(403);
    expect(mocks.order).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.preference).not.toHaveBeenCalled();
    expect(mocks.context).not.toHaveBeenCalled();
  });
});
