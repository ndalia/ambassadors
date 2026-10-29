import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), inventory: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc, ORG_ID: 'northline', isDbConfigured: () => true }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStock: mocks.inventory }));
import { applyPurchaseSignals, customerContextInput, getCustomerContext, saveCustomerContext } from '../../src/server/agents/customer-context';
vi.mock('../../src/server/agents/recommendation-feedback', () => ({
  getRecommendationFeedback: vi.fn(async (_principal: unknown, customerId: string) => ({ customerId, revision: 0, feedback: [] })),
  recommendationFeedbackSignals: (feedback: { feedback: { productId: string; value: string }[] }, inventory: { product: { id: string } }[]) => feedback.feedback.map(item => ({ product: inventory.find(row => row.product.id === item.productId)!.product, value: item.value })),
}));
const operator = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60_000 };
const input = { name: 'Alex Rivera', preferredStyles: ['technical'], preferredColors: ['olive'], size: 'M', budgetCents: 10000,
  notes: 'Prefers practical layers.', consented: true, idempotencyKey: 'context-create-test' };
afterEach(() => vi.unstubAllEnvs());
describe('customer context', () => {
  it('normalizes preference values and rejects unbounded fields', () => {
    expect(customerContextInput.parse({ ...input, preferredStyles: [' Technical '] }).preferredStyles).toEqual(['technical']);
    expect(customerContextInput.safeParse({ ...input, budgetCents: -1 }).success).toBe(false);
    expect(customerContextInput.safeParse({ ...input, role: 'manager' }).success).toBe(false);
  });
  it('rejects customer-authenticated profile writes before persistence', async () => {
    mocks.rpc.mockClear();
    await expect(saveCustomerContext({ ...operator, actorId: 'maya', role: 'customer', customerId: 'maya' }, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('ranks current inventory from saved context with visible score factors', async () => {
    mocks.rpc.mockResolvedValue({ customer: { id: 'customer-test', name: 'Alex Rivera', segment: 'new', preferredStyles: ['technical'], preferredColors: ['olive'],
      size: 'M', budgetCents: 10000, consented: true }, notes: input.notes, revision: 1, updatedAt: new Date().toISOString(), source: 'operator_demo' });
    const base = { category: 'Outerwear', tags: ['technical'], priceCents: 8800, isSale: false, imageHint: '' };
    mocks.inventory.mockResolvedValue([
      { product: { ...base, id: 'olive', name: 'Olive layer', color: 'olive' }, onlineQty: 5, storeQty: 3 },
      { product: { ...base, id: 'red', name: 'Red layer', color: 'red' }, onlineQty: 5, storeQty: 3 },
      { product: { ...base, id: 'expensive', name: 'Over budget', color: 'olive', priceCents: 11000 }, onlineQty: 5, storeQty: 3 },
    ]);
    const result = await getCustomerContext(operator, 'customer-test');
    expect(result.recommendations.map(item => item.product.id)).toEqual(['olive', 'red']);
    expect(result.recommendations[0].factors.color).toBe(12);
    expect(result.recommendations[0].score - result.recommendations[1].score).toBe(12);
  });
  it('uses completed purchase evidence for affinity and avoids recommending the same item', () => {
    const customer = { id: 'alex', name: 'Alex', segment: 'new' as const, preferredStyles: ['minimal'], preferredColors: ['olive'], size: 'M', budgetCents: 10000, consented: true };
    const inventory = [{ product: { id: 'bought', name: 'Layer', category: 'Outerwear', color: 'olive', tags: ['technical'], priceCents: 5000, isSale: false, imageHint: '' }, onlineQty: 5, storeQty: 3 }];
    const result = applyPurchaseSignals(customer, [{ orderId: 'order', productId: 'bought', productName: 'Layer', totalCents: 5000, purchasedAt: new Date().toISOString() }], inventory);
    expect(result.customer.preferredStyles).toEqual(['minimal', 'technical']);
    expect(result.inventory).toEqual([]);
  });
  it('merges merchant facts by time even when event ingestion is disabled', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_ZAPIER_ORDER_EVENTS_ENABLED', 'false');
    const customer = { id:'customer-test', name:'Alex', segment:'new', preferredStyles:[], preferredColors:[], size:'M', budgetCents:10000, consented:true };
    const fact = { id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', customerId:'customer-test', externalOrderId:'merchant-one', productId:'bought', productName:'Layer', quantity:1, paidTotalCents:5000, currency:'USD', source:'merchant_reported', occurredAt:'2026-10-29T00:00:00Z', receivedAt:'2026-10-29T00:00:00Z' };
    mocks.rpc.mockImplementation(async (name:string) => name === 'ambassadors_local_merchant_order_history' ? [fact] : { customer, notes:'', revision:1, updatedAt:'2026-10-28T00:00:00Z', source:'operator_demo', purchaseHistory:[{orderId:'canonical',productId:'old',productName:'Old',totalCents:100,purchasedAt:'2026-10-28T00:00:00Z'}] });
    mocks.inventory.mockResolvedValue([{ product:{ id:'bought', name:'Layer', category:'Outerwear', color:'olive', tags:['technical'], priceCents:5000, isSale:false, imageHint:'' }, onlineQty:1, storeQty:1 }]);
    const result = await getCustomerContext(operator, 'customer-test');
    expect(result.purchaseHistory.map(item => item.orderId)).toEqual([fact.id, 'canonical']);
    expect(result.purchaseHistory[0]).toMatchObject({ source:'merchant_reported', externalOrderId:'merchant-one' });
    expect(result.recommendations).toEqual([]);
  });
});
