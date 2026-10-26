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
    expect(maya.provenance[0].scoreComponents).toEqual({ style: 21, color: 12, budget: 18, sale: 5, stock: 3 });
  });
});
