import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), context: vi.fn(), catalog: vi.fn(), customer: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/agents/customer-context', () => ({ getCustomerRecommendationSnapshot: async () => ({ context: await m.context(), inventory: await m.catalog(), feedback: [] }) }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStock: m.catalog, getCustomer: m.customer }));
import { issueSession } from '../../src/server/auth';
import { issuePortalSession } from '../../src/server/portal';
import { getRecoveryCase, proposeRecoveryOffer, decideRecoveryOffer, getPortalRecoveryOffers, createRecoveryOfferConsent, listRecoveryCases } from '../../src/server/agents/recovery-offers';
import { GET as list, POST as report } from '../../src/app/api/v1/recovery-cases/route';
import { POST as propose } from '../../src/app/api/v1/recovery-cases/[id]/proposals/route';
import { POST as decide } from '../../src/app/api/v1/recovery-offers/[id]/decision/route';
import { POST as revoke } from '../../src/app/api/v1/recovery-offers/[id]/revoke/route';
import { GET as portalOffers } from '../../src/app/api/portal/recovery-offers/route';
import { POST as portalConsent } from '../../src/app/api/portal/recovery-offers/[id]/consents/route';
import { AppError } from '../../src/server/errors';
const caseId = '11111111-1111-4111-8111-111111111111';
const offerId = '22222222-2222-4222-8222-222222222222';
const orderId = '33333333-3333-4333-8333-333333333333';
const operator = { actorId: 'operator_demo', orgId: 'northline' as const, role: 'operator' as const, expiresAt: Date.now() + 60000 };
const manager = { ...operator, actorId: 'manager_demo', role: 'manager' as const };
const maya = { ...operator, actorId: 'maya', customerId: 'maya', role: 'customer' as const };
const product = (id: string, color = 'cream', priceCents = 10000, tags = ['relaxed']) => ({ id, name: id, color, priceCents, tags, category: 'tops', isSale: false, imageHint: `${color} top` });
const savedCase = { id: caseId, customerId: 'maya', customerName: 'Maya', version: 1, state: 'reported', delayEvidence: 'An operator recorded the delay.', reportedBy: 'operator_demo',
  order: { orderId, receiptId: 'receipt-id', runId: 'run-id', productId: 'original', productName: 'Cream original', totalCents: 6800, color: 'cream', purchasedAt: '2026-10-28T00:00:00Z' },
  createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z' };
const offer = { id: offerId, caseId, customerId: 'maya', product: { ...product('cream-match'), reviewNotes: 'Nested private staff data' }, catalogPriceCents: 10000, priceCents: 9000, discountPercent: 10, qty: 1,
  status: 'approved', version: 2, expiresAt: '2026-10-29T00:00:00Z', createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z',
  originalOrderId: orderId, originalProductName: 'Cream original', canPurchase: true,
  proposedBy: 'operator_demo', approvedBy: 'manager_demo', reviewNotes: 'Private staff review notes', delayEvidence: 'Private operator evidence' };
const origin = 'http://127.0.0.1:3000';
let portalCookie: string;
function request(path: string, payload?: unknown, role: 'operator' | 'manager' | 'portal' = 'operator') {
  const cookie = role === 'portal' ? portalCookie : issueSession(role === 'manager' ? 'manager_demo' : 'operator_demo').cookie.split(';')[0]!;
  return new Request(origin + path, { method: payload ? 'POST' : 'GET', headers: { cookie, origin, ...(payload ? { 'content-type': 'application/json' } : {}) }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
}
beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'recovery-api-test-session-secret-at-least-32-characters');
  m.customer.mockImplementation(async (id: string) => ({ id, consented: true }));
  portalCookie = (await issuePortalSession('maya')).cookie.split(';')[0]!;
  m.context.mockResolvedValue({ customer: { id: 'maya', name: 'Maya', preferredStyles: ['relaxed'], preferredColors: ['cream'], budgetCents: 9500, consented: true }, purchaseHistory: [{ productId: 'purchased-cream' }], recommendations: [] });
  m.catalog.mockResolvedValue([
    { product: product('original', 'cream', 6800), onlineQty: 3, storeQty: 0 },
    { product: product('cream-match'), onlineQty: 3, storeQty: 0 },
    { product: product('navy-match', 'navy', 6000), onlineQty: 3, storeQty: 0 },
    { product: product('store-only', 'cream', 5000), onlineQty: 0, storeQty: 4 },
    { product: product('over-budget', 'cream', 20000), onlineQty: 3, storeQty: 0 },
    { product: product('purchased-cream', 'cream', 5000), onlineQty: 3, storeQty: 0 },
  ]);
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_cases_list') ? { cases: [savedCase] } : name.endsWith('_portal_offers') ? { customerId: 'maya', offers: [offer] }
    : name.endsWith('_offer_consent') ? { customerId: 'maya', productId: 'cream-match', maxPriceCents: 9000, authorizationToken: 't'.repeat(43), expiresAt: '2026-10-28T00:15:00Z', simulated: true } : savedCase);
});
afterEach(() => vi.unstubAllEnvs());
describe('shipment recovery offers authorized service/API', () => {
  it('hides the flow unless the exact feature flag and local mode are active', async () => {
    for (const [name, value] of [['AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'false'], ['AMBASSADORS_AUTH_MODE', 'supabase'], ['AMBASSADORS_LOCAL_DEMO', 'false']]) {
      vi.stubEnv(name!, value!);
      expect(() => listRecoveryCases(operator)).toThrow('Shipment recovery offers are not enabled');
      vi.stubEnv(name!, name === 'AMBASSADORS_AUTH_MODE' ? 'local' : 'true');
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('keeps the same-color rule with skincare-safe recommendation copy', async () => {
    const beauty = { routineStep: 'moisturize' as const, benefits: ['hydration'], features: ['lightweight'] };
    m.catalog.mockResolvedValue([
      { product: { ...product('original', 'cream', 6800), beauty }, onlineQty: 3, storeQty: 0 },
      { product: { ...product('cream-match'), beauty }, onlineQty: 3, storeQty: 0 },
      { product: { ...product('wrong-color', 'navy', 6000), beauty }, onlineQty: 3, storeQty: 0 },
    ]);
    const value = await getRecoveryCase(operator, caseId);
    expect(value.matches.map(match => match.product.id)).toEqual(['cream-match']);
    expect(value.matches[0]?.reason).toContain('A compatible alternative');
    expect(value.matches[0]?.reason).not.toContain('Same cream color');
  });
  it('preserves canonical beauty facts while excluding private staff offer metadata', async () => {
    const beauty = { routineStep: 'moisturize' as const, benefits: ['hydration'], features: ['lightweight'] };
    m.rpc.mockResolvedValue({ customerId: 'maya', offers: [{ ...offer, product: { ...offer.product, beauty } }] });
    const value = await getPortalRecoveryOffers(maya, 'maya');
    expect(value.offers[0]?.product.beauty).toEqual(beauty);
    expect(value.offers[0]).not.toHaveProperty('reviewNotes');
    expect(value.offers[0]?.product).not.toHaveProperty('reviewNotes');
  });
  it('ranks current same-color online alternatives at the discounted quote within budget', async () => {
    const result = await getRecoveryCase(operator, caseId);
    expect(result.matches.map(item => item.product.id)).toEqual(['cream-match']);
    expect(result.matches[0]).toMatchObject({ product: { priceCents: 10000 }, suggestedPriceCents: 9000, suggestedDiscountPercent: 10 });
    expect(result.matches[0]!.reason).toContain('Same cream color');
  });
  it('keeps the original order color and returns no candidates after profile consent withdrawal', async () => {
    const rows = await m.catalog(); rows[0].product.color = 'navy'; m.catalog.mockResolvedValue(rows);
    expect((await getRecoveryCase(operator, caseId)).matches.map(item => item.product.id)).toEqual(['cream-match']);
    m.context.mockResolvedValue({ customer: { consented: false }, purchaseHistory: [] });
    expect((await getRecoveryCase(operator, caseId)).matches).toEqual([]);
  });
  it('rejects non-candidate products before proposal while preserving durable replay/CAS handling', async () => {
    await expect(proposeRecoveryOffer(operator, caseId, { productId: 'navy-match', expectedVersion: 1, idempotencyKey: 'recovery-wrong-product' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(m.rpc.mock.calls.some(call => call[0].endsWith('_offer_propose'))).toBe(false);
    m.rpc.mockResolvedValue({ ...savedCase, version: 2 });
    await proposeRecoveryOffer(operator, caseId, { productId: 'cream-match', expectedVersion: 1, idempotencyKey: 'recovery-original-key' });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_recovery_offer_propose', expect.objectContaining({ p_expected_version: 1, p_key: 'recovery-original-key' }));
  });
  it('enforces separate operator/manager roles and retains SQL decision fences', async () => {
    await expect(decideRecoveryOffer(operator, offerId, { decision: 'approve', expectedVersion: 1, reviewNotes: 'A reviewed recovery proposal.', idempotencyKey: 'recovery-decide-001' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'Offer version changed.'));
    await expect(decideRecoveryOffer(manager, offerId, { decision: 'approve', expectedVersion: 1, reviewNotes: 'A reviewed recovery proposal.', idempotencyKey: 'recovery-decide-001' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('derives report ownership from explicit order, never caller customer or prices', async () => {
    const payload = { orderId, delayEvidence: 'Carrier tracking was reviewed by the operator.', idempotencyKey: 'recovery-report-001' };
    expect((await report(request('/api/v1/recovery-cases', { ...payload, customerId: 'jordan' }))).status).toBe(400);
    expect((await report(request('/api/v1/recovery-cases', payload, 'manager'))).status).toBe(403);
    expect((await report(request('/api/v1/recovery-cases', payload))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_recovery_case_report', { p_org: 'northline', p_actor: 'operator_demo', p_order: orderId, p_evidence: payload.delayEvidence, p_key: payload.idempotencyKey });
  });
  it('validates review/proposal payloads and same-origin role boundaries', async () => {
    const idContext = { params: Promise.resolve({ id: offerId }) };
    expect((await decide(request(`/api/v1/recovery-offers/${offerId}/decision`, { decision: 'approve', expectedVersion: 1, reviewNotes: 'short', idempotencyKey: 'recovery-decision-001' }, 'manager'), idContext)).status).toBe(400);
    expect((await revoke(request(`/api/v1/recovery-offers/${offerId}/revoke`, { expectedVersion: 1, reviewNotes: 'A valid manager review.', idempotencyKey: 'recovery-revoke-001' }), idContext)).status).toBe(403);
    expect((await propose(request(`/api/v1/recovery-cases/${caseId}/proposals`, { productId: 'cream-match', expectedVersion: 1, priceCents: 1, idempotencyKey: 'recovery-propose-001' }), { params: Promise.resolve({ id: caseId }) })).status).toBe(400);
    const req = request('/api/v1/recovery-cases', { orderId, delayEvidence: 'Valid operator evidence.', idempotencyKey: 'recovery-report-002' });
    const headers = new Headers(req.headers); headers.set('origin', 'https://evil.invalid');
    expect((await report(new Request(req, { headers }))).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('omits staff identity, evidence and review notes from customer offers', async () => {
    const result = await getPortalRecoveryOffers(maya, 'maya');
    const text = JSON.stringify(result);
    expect(text).not.toMatch(/proposedBy|approvedBy|reviewNotes|delayEvidence|Private staff|Private operator/);
    expect(result.offers[0]).toMatchObject({ priceCents: 9000, catalogPriceCents: 10000, canPurchase: true });
  });
  it('fails closed for cross-tab or database owner mismatch before special consent', async () => {
    expect((await portalOffers(request('/api/portal/recovery-offers?customerId=jordan', undefined, 'portal'))).status).toBe(403);
    expect((await portalConsent(request(`/api/portal/recovery-offers/${offerId}/consents`, { customerId: 'jordan', expectedVersion: 2, idempotencyKey: 'recovery-consent-001' }, 'portal'), { params: Promise.resolve({ id: offerId }) })).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
    m.rpc.mockResolvedValue({ customerId: 'jordan', offers: [] });
    await expect(getPortalRecoveryOffers(maya, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('mints consent only from server offer/version and propagates current-quote rejection', async () => {
    const input = { customerId: 'maya', expectedVersion: 2, idempotencyKey: 'recovery-consent-001' };
    expect((await createRecoveryOfferConsent(maya, offerId, input)).maxPriceCents).toBe(9000);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_recovery_offer_consent', { p_org: 'northline', p_actor: 'maya', p_offer: offerId, p_expected_version: 2, p_key: input.idempotencyKey });
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'The quoted product changed.'));
    await expect(createRecoveryOfferConsent(maya, offerId, input)).rejects.toMatchObject({ code: 'CONFLICT' });
    const response = await portalConsent(request(`/api/portal/recovery-offers/${offerId}/consents`, { ...input, maxPriceCents: 1 }, 'portal'), { params: Promise.resolve({ id: offerId }) });
    expect(response.status).toBe(400);
  });
  it('requires strict list filters and expected portal identity', async () => {
    expect((await list(request('/api/v1/recovery-cases?customerId=maya&customerId=jordan'))).status).toBe(400);
    expect((await portalOffers(request('/api/portal/recovery-offers', undefined, 'portal'))).status).toBe(400);
    expect((await list(request('/api/v1/recovery-cases?customerId=maya'))).status).toBe(200);
  });
});
