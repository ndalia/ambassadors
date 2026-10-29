import { describe, expect, it } from 'vitest';
import { customers, products } from '../../src/fixtures/demo-data';
import { rankRecommendations } from '../../src/server/domain/recommendation-ranking';

const inventory = products.map((product) => ({
  product,
  onlineQty: product.id === 'denim-wide-01' ? 0 : 12,
  storeQty: product.id === 'denim-wide-01' ? 3 : 5,
}));

describe('rankRecommendations', () => {
  it('returns a stable top ten with distinct persona rankings and score provenance', () => {
    const maya = rankRecommendations(customers[0], inventory);
    const jordan = rankRecommendations(customers[1], inventory);
    const priya = rankRecommendations(customers[2], inventory);

    expect(maya).toEqual(rankRecommendations(customers[0], inventory));
    expect(maya.recommendations).toHaveLength(10);
    expect(jordan.recommendations).toHaveLength(10);
    expect(priya.recommendations).toHaveLength(10);
    expect(new Set([
      maya.recommendations[0].productId,
      jordan.recommendations[0].productId,
      priya.recommendations[0].productId,
    ]).size).toBe(3);
    expect(maya.recommendations[0].productId).toBe('denim-wide-01');
    expect(maya.provenance[0]).toMatchObject({
      productId: 'denim-wide-01',
      styleMatches: ['minimal', 'wide-leg', 'classic'],
      colorMatch: true,
      withinBudget: true,
      onlineQty: 0,
      storeQty: 3,
    });
    expect(maya.provenance[0].scoreComponents).toEqual({ style: 21, color: 12, budget: 18, sale: 5, stock: 3, feedback: 0 });
  });
  it('uses maximum positive similarity, exact-only negative exclusion, and restores the baseline after clear', () => {
    const customer = { ...customers[0], preferredStyles: [], preferredColors: [] };
    const base = products[0];
    const anchor = { ...base, id: 'anchor', name: 'Blue relaxed trousers', category: 'bottoms', color: 'blue', tags: ['relaxed'] };
    const same = { ...anchor, id: 'same', name: 'Matching trousers' };
    const colorOnly = { ...anchor, id: 'color', category: 'tops', tags: ['formal'] };
    const unrelated = { ...anchor, id: 'other', category: 'tops', color: 'red', tags: ['formal'] };
    const stock = [anchor, same, colorOnly, unrelated].map(product => ({ product, onlineQty: 1, storeQty: 1 }));
    const baseline = rankRecommendations(customer, stock);
    const liked = [{ product: anchor, value: 'more_like_this' as const }, { product: same, value: 'more_like_this' as const }];
    const ranked = rankRecommendations(customer, stock, liked);
    expect(ranked.provenance.find(item => item.productId === 'same')!.scoreComponents.feedback).toBe(12);
    expect(ranked.provenance.find(item => item.productId === 'color')!.scoreComponents.feedback).toBe(4);
    expect(ranked.provenance.find(item => item.productId === 'other')!.scoreComponents.feedback).toBe(0);
    expect(ranked.provenance.find(item => item.productId === 'color')!.reason).toContain('same blue color');
    expect(ranked.provenance.every(item => item.scoreComponents.feedback <= 12)).toBe(true);
    const disliked = rankRecommendations(customer, stock, [{ product: anchor, value: 'not_for_me' }]);
    expect(disliked.recommendations.map(item => item.productId)).not.toContain('anchor');
    expect(disliked.recommendations.map(item => item.productId)).toContain('same');
    expect(disliked.provenance.every(item => item.scoreComponents.feedback === 0)).toBe(true);
    expect(rankRecommendations(customer, stock, [])).toEqual(baseline);
  });
});
