import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Customer, Product } from '../../src/contracts';
import { skincareDropAccess } from '../../src/server/domain/skincare';
import { rankRecommendations } from '../../src/server/domain/recommendation-ranking';
import { rankPurchaseRecommendations } from '../../src/server/agents/recommendation-personalization';
import { beautyPreferencePatch, beautyProductPatch } from '../../src/server/beauty-validation';
import { zapierCustomerUpdateInput } from '../../src/server/integrations/zapier-customer-updates';
import { zapierCatalogUpdateInput } from '../../src/server/integrations/zapier-catalog-updates';

const now = Date.parse('2026-11-01T12:00:00Z');
const customer: Customer = { id: 'maya', name: 'Maya', segment: 'loyal', preferredStyles: [], preferredColors: [], size: 'N/A', budgetCents: 5000, consented: true,
  beauty: { routineInterests: ['lip-care', 'hydration'], productPreferences: ['fragrance-free', 'glossy'], vipEarlyAccess: true, source: 'customer_confirmation', updatedAt: new Date(now).toISOString() } };
const drop: Product = { id: 'dew-lip-drop', name: 'Cushion Lip Veil', category: 'Lip care', color: 'clear', tags: ['lip-care'], priceCents: 2400, isSale: false, imageHint: 'lip veil',
  beauty: { routineStep: 'lip', benefits: ['lip-care', 'hydration'], features: ['fragrance-free', 'glossy'],
    launch: { campaignId: 'dew-drop', earlyAccessAt: '2026-11-01T11:00:00Z', publicReleaseAt: '2026-11-02T12:00:00Z' } } };
const cleanser: Product = { id: 'dew-cleanser', name: 'Soft Reset Cleanser', category: 'Cleanser', color: 'clear', tags: ['cleanse'], priceCents: 2800, isSale: false, imageHint: 'cleanser',
  beauty: { routineStep: 'cleanse', benefits: ['cleanse', 'simple-routine'], features: ['lightweight', 'fragrance-free'] } };
const essence: Product = { id: 'dew-essence', name: 'Daily Dew Essence', category: 'Essence', color: 'clear', tags: ['glow'], priceCents: 3200, isSale: false, imageHint: 'essence',
  beauty: { routineStep: 'essence', benefits: ['glow', 'hydration'], features: ['lightweight'] } };
const inventory = [drop, cleanser, essence].map(product => ({ product, onlineQty: product === drop ? 0 : 10, storeQty: 12 }));
afterEach(() => vi.useRealTimers());

describe('persisted skincare entitlement and shared ranking', () => {
  it('permits explicit VIP entitlement during early access', () => {
    expect(skincareDropAccess(customer, drop, now)).toMatchObject({ eligible: true, reason: 'VIP_EARLY_ACCESS', vipEligible: true });
  });
  it('does not infer entitlement from loyal or high-value segments', () => {
    for (const segment of ['loyal', 'high_value'] as const) expect(skincareDropAccess({ ...customer, segment, beauty: { ...customer.beauty!, vipEarlyAccess: false } }, drop, now)).toMatchObject({ eligible: false, reason: 'NOT_RELEASED' });
  });
  it('enforces exact opening and public-release boundaries', () => {
    const opens = Date.parse(drop.beauty!.launch!.earlyAccessAt);
    const release = Date.parse(drop.beauty!.launch!.publicReleaseAt);
    expect(skincareDropAccess(customer, drop, opens - 1).eligible).toBe(false);
    expect(skincareDropAccess(customer, drop, opens).eligible).toBe(true);
    expect(skincareDropAccess({ ...customer, beauty: undefined }, drop, release - 1).eligible).toBe(false);
    expect(skincareDropAccess({ ...customer, beauty: undefined }, drop, release)).toMatchObject({ eligible: true, reason: 'PUBLIC_RELEASE' });
  });
  it('denies withdrawn profile consent and malformed launch windows', () => {
    expect(skincareDropAccess({ ...customer, consented: false }, drop, now).eligible).toBe(false);
    expect(skincareDropAccess(customer, { ...drop, beauty: { ...drop.beauty!, launch: { ...drop.beauty!.launch!, publicReleaseAt: 'invalid' } } }, now).eligible).toBe(false);
  });
  it('computes three distinct top recommendations from skincare fields', () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const jordan = { ...customer, id: 'jordan', beauty: { ...customer.beauty!, vipEarlyAccess: false, routineInterests: ['cleanse', 'simple-routine'], productPreferences: ['lightweight'] } };
    const priya = { ...customer, id: 'priya', beauty: { ...customer.beauty!, vipEarlyAccess: false, routineInterests: ['glow', 'hydration'], productPreferences: ['lightweight'] } };
    expect([customer, jordan, priya].map(value => rankRecommendations(value, inventory).recommendations[0].productId)).toEqual(['dew-lip-drop', 'dew-cleanser', 'dew-essence']);
    expect(rankRecommendations(customer, inventory).recommendations[0].reason).toContain('saved VIP benefit');
    expect(rankRecommendations(jordan, inventory).recommendations.some(item => item.productId === drop.id)).toBe(false);
  });
  it.each([
    { interests: ['simple-routine'], label: 'simple' },
    { interests: ['lip-care'], label: 'lip care' },
    { interests: ['cleanse'], label: 'cleansing' },
    { interests: ['cleanse', 'simple-routine'], label: 'simple cleansing' },
  ])('humanizes $interests in display copy without changing source matches or scoring', ({ interests, label }) => {
    const profile = { ...customer, beauty: { ...customer.beauty!, routineInterests: interests, productPreferences: [] } };
    const product = { ...cleanser, beauty: { ...cleanser.beauty!, benefits: interests } };
    const value = rankRecommendations(profile, [{ product, onlineQty: 10, storeQty: 0 }]);
    expect(value.recommendations[0]?.reason).toContain(`Selected for your ${label} routine.`);
    expect(value.provenance[0]?.styleMatches).toEqual(interests);
    expect(value.provenance[0]?.scoreComponents.style).toBe(interests.length * 7);
    expect(profile.beauty.routineInterests).toEqual(interests);
    expect(product.beauty.benefits).toEqual(interests);
  });
  it('applies existing budget, inventory, purchase and feedback constraints', () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    expect(rankPurchaseRecommendations({ ...customer, budgetCents: 1000 }, [], inventory, []).entries).toEqual([]);
    expect(rankPurchaseRecommendations(customer, [], inventory.map(item => ({ ...item, onlineQty: 0, storeQty: 0 })), []).entries).toEqual([]);
    const history = [{ orderId: 'old-order', productId: drop.id, productName: drop.name, totalCents: drop.priceCents, purchasedAt: new Date(now - 10000).toISOString() }];
    expect(rankPurchaseRecommendations(customer, history, inventory, []).entries.some(item => item.product.id === drop.id)).toBe(false);
    expect(rankRecommendations(customer, inventory, [{ product: drop, value: 'not_for_me' }]).recommendations.some(item => item.productId === drop.id)).toBe(false);
  });
});

describe('beauty ingestion authority', () => {
  const preferences = { routineInterests: ['Hydration'], productPreferences: ['Fragrance-Free'] };
  const attributes = { routineStep: 'lip', benefits: ['hydration'], features: ['fragrance-free'] };
  it('normalizes preference terms and accepts explicit empty preferences', () => {
    expect(beautyPreferencePatch.parse(preferences)).toEqual({ routineInterests: ['hydration'], productPreferences: ['fragrance-free'] });
    expect(beautyPreferencePatch.parse({ routineInterests: [], productPreferences: [] })).toEqual({ routineInterests: [], productPreferences: [] });
  });
  it('rejects attempts to grant VIP access through preference updates', () => {
    expect(beautyPreferencePatch.safeParse({ ...preferences, vipEarlyAccess: true }).success).toBe(false);
  });
  it('rejects launch-policy changes through product-attribute updates', () => {
    expect(beautyProductPatch.safeParse({ ...attributes, launch: drop.beauty!.launch }).success).toBe(false);
  });
  it('uses the existing authenticated integration envelopes', () => {
    const common = { eventId: 'beauty-source-event', occurredAt: new Date(now).toISOString(), expectedRevision: 1 };
    expect(zapierCustomerUpdateInput.parse({ ...common, customerId: 'maya', patch: { beauty: preferences } }).patch.beauty?.routineInterests).toEqual(['hydration']);
    expect(zapierCatalogUpdateInput.parse({ ...common, productId: drop.id, patch: { beauty: attributes } }).patch.beauty?.routineStep).toBe('lip');
  });
});
