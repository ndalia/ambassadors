import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, RecommendationFeedbackValue } from '../../src/contracts';
const m = vi.hoisted(() => ({ rpc: vi.fn(), catalog: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStock: m.catalog }));
import { getRecoveryCase, proposeRecoveryOffer, getPortalRecoveryOffers, createRecoveryOfferConsent } from '../../src/server/agents/recovery-offers';

const caseId = '11111111-1111-4111-8111-111111111111';
const offerId = '22222222-2222-4222-8222-222222222222';
const operator = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const customer = { id: 'maya', name: 'Maya', segment: 'new', preferredStyles: [], preferredColors: [], size: 'M', budgetCents: 10000, consented: true };
const product = (id: string, category = 'tops', color = 'cream', tags = ['relaxed'], priceCents = 8000): Product => ({ id, name: id, category, color, tags, priceCents, isSale: false, imageHint: '' });
const alternative = product('a-cream-alternative');
const fallback = product('z-cream-fallback', 'coats', 'cream', ['structured'], 5000);
const anchor = product('saved-anchor');
const original = product('original', 'outerwear', 'cream', ['outer'], 6800);
const savedCase = { id: caseId, customerId: 'maya', customerName: 'Maya', state: 'reported', version: 1, delayEvidence: 'An operator recorded the delay.', reportedBy: 'operator_demo',
  order: { orderId: '33333333-3333-4333-8333-333333333333', receiptId: 'receipt', runId: 'run', productId: original.id, productName: 'Cream original', color: 'cream', totalCents: 6800, purchasedAt: '2026-10-28T00:00:00Z' },
  createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z' };
let votes: { productId: string; productName: string; value: RecommendationFeedbackValue; updatedAt: string }[];
let consented: boolean;
function feedback(product: Product, value: RecommendationFeedbackValue) { return { productId: product.id, productName: product.name, value, updatedAt: '2026-10-29T00:00:00Z' }; }
beforeEach(() => {
  vi.resetAllMocks(); votes = []; consented = true;
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true');
  m.catalog.mockResolvedValue([original, alternative, fallback, anchor, product('navy', 'tops', 'navy'), product('over-budget', 'tops', 'cream', ['relaxed'], 20000)]
    .map(product => ({ product, onlineQty: 3, storeQty: 0 })).concat([{ product: product('store-only'), onlineQty: 0, storeQty: 4 }]));
  m.rpc.mockImplementation(async (name: string) => {
    if (name === 'ambassadors_local_context_get') return { customer: { ...customer, consented }, notes: '', revision: 1,
      purchaseHistory: [original, anchor].map(product => ({ orderId: `purchase-${product.id}`, productId: product.id, productName: product.name, totalCents: product.priceCents, purchasedAt: '2026-10-28T00:00:00Z' })) };
    if (name === 'ambassadors_local_recommendation_feedback_get') return { customerId: 'maya', revision: 2, feedback: votes };
    if (name === 'ambassadors_local_merchant_order_history') return [];
    if (name === 'ambassadors_local_recovery_case_get' || name === 'ambassadors_local_recovery_offer_propose') return savedCase;
    throw new Error(`Unexpected RPC ${name}`);
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('persisted customer feedback in recovery recommendations', () => {
  it('excludes a disliked eligible same-color alternative while keeping the safe fallback', async () => {
    votes = [feedback(alternative, 'not_for_me')];
    const result = await getRecoveryCase(operator, caseId);
    expect(result.matches.map(item => item.product.id)).toEqual([fallback.id]);
    expect(result.matches[0]).toMatchObject({ product: { priceCents: 5000 }, suggestedPriceCents: 4500, suggestedDiscountPercent: 10 });
    expect(result.matches[0]!.reason).toContain('Same cream color');
  });

  it('rejects a fresh disliked proposal before the proposal mutation RPC', async () => {
    votes = [feedback(alternative, 'not_for_me')];
    await expect(proposeRecoveryOffer(operator, caseId, { productId: alternative.id, expectedVersion: 1, idempotencyKey: 'disliked-recovery-proposal' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(m.rpc.mock.calls.some(call => call[0] === 'ambassadors_local_recovery_offer_propose')).toBe(false);
  });

  it('uses the actual deterministic feedback score and explanation for eligible alternatives', async () => {
    const before = await getRecoveryCase(operator, caseId);
    votes = [feedback(anchor, 'more_like_this')];
    const after = await getRecoveryCase(operator, caseId);
    const score = (result: typeof after, id: string) => result.matches.find(item => item.product.id === id)!.score;
    expect(score(after, alternative.id) - score(before, alternative.id)).toBe(12);
    expect(score(after, fallback.id) - score(before, fallback.id)).toBe(4);
    expect(after.matches.find(item => item.product.id === alternative.id)!.reason).toContain(`Your feedback on ${anchor.name} adds 12 points`);
    expect(after.matches.map(item => item.product.id)).toEqual([alternative.id, fallback.id]);
  });

  it('restores eligibility after the persisted choice is cleared without weakening stock, color, budget or purchase exclusions', async () => {
    votes = [feedback(alternative, 'not_for_me')];
    expect((await getRecoveryCase(operator, caseId)).matches.map(item => item.product.id)).toEqual([fallback.id]);
    votes = [];
    expect((await getRecoveryCase(operator, caseId)).matches.map(item => item.product.id)).toEqual([alternative.id, fallback.id]);
    consented = false;
    expect((await getRecoveryCase(operator, caseId)).matches).toEqual([]);
  });

  it('does not reinterpret or invalidate an already approved offer or its server-issued consent', async () => {
    votes = [feedback(alternative, 'not_for_me')];
    const portal = { ...operator, actorId: 'maya', customerId: 'maya', role: 'customer' as const };
    const approved = { id: offerId, caseId, customerId: 'maya', product: alternative, catalogPriceCents: 8000, priceCents: 7200, discountPercent: 10, qty: 1,
      status: 'approved', version: 2, expiresAt: '2026-10-30T00:00:00Z', createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z',
      originalOrderId: savedCase.order.orderId, originalProductName: savedCase.order.productName, canPurchase: true };
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', offers: [approved] });
    expect((await getPortalRecoveryOffers(portal, 'maya')).offers[0]).toMatchObject({ id: offerId, status: 'approved', canPurchase: true });
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', productId: alternative.id, maxPriceCents: 7200, authorizationToken: 't'.repeat(43), expiresAt: '2026-10-30T00:00:00Z', simulated: true });
    await expect(createRecoveryOfferConsent(portal, offerId, { customerId: 'maya', expectedVersion: 2, idempotencyKey: 'approved-recovery-consent' })).resolves.toMatchObject({ productId: alternative.id, maxPriceCents: 7200 });
    expect(m.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_local_recovery_portal_offers', 'ambassadors_local_recovery_offer_consent']);
  });
});
