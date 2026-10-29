import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), customer: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.customer }));
import { issueSession } from '../../src/server/auth';
import { issuePortalSession } from '../../src/server/portal';
import { getFulfillmentApproval, listFulfillmentApprovals, reapproveFulfillment } from '../../src/server/agents/fulfillment-approvals';
import { GET as list } from '../../src/app/api/portal/fulfillment-approvals/route';
import { POST as approve } from '../../src/app/api/portal/fulfillment-approvals/[id]/route';
import { GET as staffRead } from '../../src/app/api/v1/cases/[id]/purchase-approval/route';
import { AppError } from '../../src/server/errors';

const caseId = '11111111-1111-4111-8111-111111111111';
const orderId = '22222222-2222-4222-8222-222222222222';
const consentId = '33333333-3333-4333-8333-333333333333';
const receiptId = '44444444-4444-4444-8444-444444444444';
const origin = 'http://127.0.0.1:3000';
const operator = { actorId: 'operator_demo', orgId: 'northline' as const, role: 'operator' as const, expiresAt: Date.now() + 60000 };
const maya = { ...operator, role: 'customer' as const, actorId: 'maya', customerId: 'maya' };
const view = { caseId, orderId, customerId: 'maya', product: { id: 'wide-leg', name: 'Wide Leg Denim', color: 'blue' },
  quantity: 1, unitPriceCents: 8800, totalCents: 8800, location: 'SF-STORE', consentReference: consentId,
  expiresAt: '2026-10-29T00:00:00Z', approvalStatus: 'expired', canApprove: true, blockedReason: null };
const receipt = { id: receiptId, caseId, orderId, customerId: 'maya', totalCents: 8800, expiresAt: '2026-10-29T00:15:00Z', simulated: true };
const payload = { customerId: 'maya', expectedConsentReference: consentId, approved: true as const, idempotencyKey: 'fulfillment-approval-001' };
const context = () => ({ params: Promise.resolve({ id: caseId }) });
let portalCookie: string;
function request(path: string, input?: unknown, role: 'portal' | 'operator_demo' | 'manager_demo' | 'maya' = 'portal') {
  const cookie = role === 'portal' ? portalCookie : issueSession(role).cookie.split(';')[0]!;
  return new Request(origin + path, { method: input === undefined ? 'GET' : 'POST', headers: { cookie, origin,
    ...(input === undefined ? {} : { 'content-type': 'application/json' }) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
}
beforeEach(async () => {
  vi.resetAllMocks(); m.configured = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'fulfillment-approval-unit-session-secret-at-least-32');
  m.customer.mockImplementation(async (id: string) => ({ id, consented: true }));
  portalCookie = (await issuePortalSession('maya')).cookie.split(';')[0]!;
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_reapprove') ? receipt : name.endsWith('_get') ? view : { customerId: 'maya', cases: [view] });
});
afterEach(() => vi.unstubAllEnvs());

describe('customer-owned pending fulfillment approval', () => {
  it('lists only the cookie owner and grants staff read access without issuance authority', async () => {
    expect((await list(request('/api/portal/fulfillment-approvals?customerId=maya'))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_fulfillment_approvals', { p_org: 'northline', p_actor: 'maya' });
    for (const role of ['operator_demo', 'manager_demo'] as const) {
      const response = await staffRead(request(`/api/v1/cases/${caseId}/purchase-approval`, undefined, role), context());
      expect(response.status).toBe(200); expect((await response.json()).data).toEqual(view);
    }
    await expect(reapproveFulfillment(operator, caseId, payload)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc.mock.calls.filter(call => call[0].endsWith('_reapprove'))).toHaveLength(0);
  });
  it('denies cross-tab identity mismatch, staff cookies and customer staff reads before the RPC', async () => {
    expect((await list(request('/api/portal/fulfillment-approvals?customerId=jordan'))).status).toBe(403);
    expect((await approve(request(`/api/portal/fulfillment-approvals/${caseId}`, { ...payload, customerId: 'jordan' }), context())).status).toBe(403);
    expect((await approve(request(`/api/portal/fulfillment-approvals/${caseId}`, payload, 'operator_demo'), context())).status).toBe(403);
    expect((await staffRead(request(`/api/v1/cases/${caseId}/purchase-approval`, undefined, 'maya'), context())).status).toBe(403);
    await expect(listFulfillmentApprovals({ ...maya, actorId: 'jordan' }, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getFulfillmentApproval({ ...operator, orgId: 'other' as never }, caseId)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('requires literal customer approval, a UUID consent CAS and a strict caller-price-free payload', async () => {
    for (const input of [{ ...payload, approved: false }, { ...payload, approved: undefined }, { ...payload, expectedConsentReference: null },
      { ...payload, expectedConsentReference: 'invalid' }, { ...payload, idempotencyKey: 'short' }, { ...payload, totalCents: 1 },
      { ...payload, productId: 'other' }, { ...payload, operatorId: 'operator_demo' }, { ...payload, customerId: undefined }]) {
      expect((await approve(request(`/api/portal/fulfillment-approvals/${caseId}`, input), context())).status).toBe(400);
    }
    for (const query of ['', '?customerId=maya&customerId=jordan', '?customerId=maya&price=1']) {
      expect((await list(request('/api/portal/fulfillment-approvals' + query))).status).toBe(400);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('passes only original case, consent CAS and customer actor; exact replay returns the same token-free receipt', async () => {
    const first = await approve(request(`/api/portal/fulfillment-approvals/${caseId}`, payload), context());
    const replay = await approve(request(`/api/portal/fulfillment-approvals/${caseId}`, payload), context());
    expect(first.status).toBe(200); expect(await first.json()).toEqual({ ok: true, data: receipt });
    expect(await replay.json()).toEqual({ ok: true, data: receipt });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_fulfillment_reapprove', { p_org: 'northline', p_actor: 'maya', p_case: caseId, p_expected_consent: consentId, p_key: payload.idempotencyKey });
    expect(m.rpc).toHaveBeenCalledTimes(2);
  });
  it('preserves SQL stale-consent and price/budget/stock rejection without a pre-read or retry', async () => {
    for (const code of ['CONFLICT', 'CONSENT_REQUIRED', 'INSUFFICIENT_STOCK', 'APPROVAL_REQUIRED']) {
      m.rpc.mockRejectedValueOnce(new AppError(code, 'The current purchase approval cannot be replaced.'));
      const response = await approve(request(`/api/portal/fulfillment-approvals/${caseId}`, payload), context());
      expect((await response.json()).error.code).toBe(code);
    }
    expect(m.rpc).toHaveBeenCalledTimes(4);
  });
  it('projects nested output and receipt fields, omitting tokens, hashes, staff evidence and private data', async () => {
    const privateFields = { authorizationToken: 'secret', token_hash: 'secret-hash', reviewNotes: 'private', evidence: 'private', actorId: 'private' };
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', cases: [{ ...view, ...privateFields, product: { ...view.product, ...privateFields } }], ...privateFields });
    expect(await listFulfillmentApprovals(maya, 'maya')).toEqual({ customerId: 'maya', cases: [view] });
    m.rpc.mockResolvedValueOnce({ ...receipt, ...privateFields });
    expect(await reapproveFulfillment(maya, caseId, payload)).toEqual(receipt);
  });
  it('rejects returned ownership/case mismatches and malformed persisted values', async () => {
    for (const bad of [{ customerId: 'jordan', cases: [] }, { customerId: 'maya', cases: [{ ...view, customerId: 'jordan' }] }]) {
      m.rpc.mockResolvedValueOnce(bad); await expect(listFulfillmentApprovals(maya, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    m.rpc.mockResolvedValueOnce({ ...receipt, customerId: 'jordan' });
    await expect(reapproveFulfillment(maya, caseId, payload)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.rpc.mockResolvedValueOnce({ ...receipt, caseId: orderId });
    await expect(reapproveFulfillment(maya, caseId, payload)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.rpc.mockResolvedValueOnce({ ...view, caseId: orderId });
    await expect(getFulfillmentApproval(operator, caseId)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.rpc.mockResolvedValueOnce({ ...view, blockedReason: 'private arbitrary evidence' });
    await expect(getFulfillmentApproval(operator, caseId)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('requires local storage and same-origin mutations but works independently of Telegram configuration', async () => {
    vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'false');
    expect(await reapproveFulfillment(maya, caseId, payload)).toEqual(receipt); m.rpc.mockClear();
    const req = request(`/api/portal/fulfillment-approvals/${caseId}`, payload);
    const headers = new Headers(req.headers); headers.set('origin', 'https://evil.invalid');
    expect((await approve(new Request(req, { headers }), context())).status).toBe(403);
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    await expect(getFulfillmentApproval(operator, caseId)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); m.configured = false;
    await expect(listFulfillmentApprovals(maya, 'maya')).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
