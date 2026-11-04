import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/server/agents/customer-context', () => ({ getCustomerContext: vi.fn() }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStockByIds: vi.fn() }));
import { rankRecoveryMatches, getShipmentRecoveryPreview } from '../../src/server/agents/shipment-recovery';
import { getCustomerContext } from '../../src/server/agents/customer-context';
import { getCatalogWithStockByIds } from '../../src/server/repositories/reads';
import type { Product } from '../../src/contracts';

const product: Product = { id: 'purchased', name: 'Satin dress', category: 'Dresses', color: 'burgundy', tags: ['dress', 'statement'], priceCents: 11800, isSale: true, imageHint: '' };
describe('shipment recovery personalization', () => {
  it('prioritizes purchased color and shared style, excludes the original item and computes a review-only offer', () => {
    const candidate = (id: string, color: string, tags: string[], score: number) => ({ product: { ...product, id, color, tags, priceCents: 7800 }, score, reason: '', factors: { style: 0, color: 0, budget: 0, sale: 0, stock: 0, feedback: 0 } });
    const matches = rankRecoveryMatches(product, [candidate('purchased', 'burgundy', ['dress'], 99), candidate('green', 'forest', ['dress'], 50), candidate('matching', 'burgundy', ['statement'], 40), candidate('unrelated', 'navy', ['technical'], 90)]);
    expect(matches.map(item => item.product.id)).toEqual(['matching', 'green']);
    expect(matches[0].reason).toContain('Same burgundy color');
    expect(matches[0].suggestedPriceCents).toBe(7020);
    expect(matches[0].suggestedDiscountPercent).toBe(10);
  });
  it('denies customer sessions before reading any private context', async () => {
    await expect(getShipmentRecoveryPreview({ actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: Date.now() + 60000 }, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('selects a canonical purchase even when a newer merchant report exists', async () => {
    vi.mocked(getCustomerContext).mockResolvedValue({ customer: { id:'maya', name:'Maya', segment:'new', preferredStyles:[], preferredColors:[], size:'M', budgetCents:15000, consented:true },
      purchaseHistory:[{ orderId:'merchant', productId:'other', productName:'Other', totalCents:100, purchasedAt:'2026-10-29T00:00:00Z', source:'merchant_reported' },
        { orderId:'canonical', productId:'purchased', productName:'Satin dress', totalCents:11800, purchasedAt:'2026-10-28T00:00:00Z' }], recommendations:[] } as never);
    vi.mocked(getCatalogWithStockByIds).mockResolvedValue([{ product, onlineQty:1, storeQty:1 }]);
    const result = await getShipmentRecoveryPreview({ actorId:'operator_demo', role:'operator', orgId:'northline', expiresAt:Date.now()+60000 }, 'maya');
    expect(result.order?.orderId).toBe('canonical');
    expect(getCatalogWithStockByIds).toHaveBeenCalledExactlyOnceWith(['purchased']);
  });
});
