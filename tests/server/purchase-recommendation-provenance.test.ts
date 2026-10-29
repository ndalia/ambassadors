import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Customer, CustomerContextView, Product } from '../../src/contracts';
const m = vi.hoisted(() => ({ rpc: vi.fn(), inventory: vi.fn(), customer: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStock: m.inventory, getCustomer: m.customer }));
import { applyPurchaseSignals } from '../../src/server/domain/purchase-signals';
import { rankRecommendations } from '../../src/server/domain/recommendation-ranking';
import { getCustomerContext } from '../../src/server/agents/customer-context';
import { advanceTask } from '../../src/server/agents/customer-agent';
import { getRecoveryCase } from '../../src/server/agents/recovery-offers';
import { generateOpenAIReasoning } from '../../src/server/agents/openai-reasoning';

const customer: Customer = { id: 'maya', name: 'Alex', segment: 'new', preferredStyles: ['technical'], preferredColors: ['olive'], size: 'M', budgetCents: 10000, consented: true };
const product = (id: string, tags: string[], priceCents = 5000, color = 'olive'): Product => ({ id, name: id, category: 'layers', tags, priceCents, color, isSale: false, imageHint: '' });
const catalog = [product('checkout-item', ['relaxed']), product('merchant-item', ['essentials']), product('candidate', ['technical', 'formal', 'relaxed', 'essentials']),
  product('unrelated', ['classic']), product('expensive', ['relaxed'], 20000), product('sold-out', ['relaxed']), product('red', ['relaxed'], 5000, 'red')];
const inventory = () => catalog.map(product => ({ product, onlineQty: product.id === 'sold-out' ? 0 : 2, storeQty: 0 }));
const at = '2026-10-29T00:00:00Z';
const history = (productId: string): CustomerContextView['purchaseHistory'][number] => ({ orderId: 'order-' + productId, productId, productName: 'Past name is not a preference', totalCents: 5000, purchasedAt: at });
const taskId = '11111111-1111-4111-8111-111111111111';
const memoryId = '22222222-2222-4222-8222-222222222222';
const caseId = '33333333-3333-4333-8333-333333333333';
const operator = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
let source: 'checkout' | 'merchant' | 'blended';
let memory: string[];
beforeEach(() => {
  vi.resetAllMocks(); source = 'blended'; memory = [];
  for (const [key, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CONTEXT_LAYER_ENABLED: 'true', AMBASSADORS_RECOVERY_OFFERS_ENABLED: 'true' })) vi.stubEnv(key, value);
  m.customer.mockResolvedValue(customer); m.inventory.mockImplementation(async () => inventory());
  m.rpc.mockImplementation(async (name: string, args: any) => {
    if (name === 'ambassadors_local_context_get') return { customer, notes: '', revision: 1, purchaseHistory: source === 'merchant' ? [] : [history('checkout-item')] };
    if (name === 'ambassadors_local_recommendation_feedback_get') return { customerId: customer.id, revision: 0, feedback: [] };
    if (name === 'ambassadors_local_merchant_order_history') return source === 'checkout' ? [] : [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', customerId: customer.id,
      externalOrderId: 'external-order', productId: 'merchant-item', productName: 'Past merchant name', quantity: 1, paidTotalCents: 5000, currency: 'USD', source: 'merchant_reported', occurredAt: at, receivedAt: at }];
    if (name === 'ambassadors_get_agent_task') return { id: taskId, state: 'running', brainRevision: 2, memoryConsentId: memory.length ? memoryId : null, stale: false, checkpoint: { step: 'profile_loaded' } };
    if (name === 'ambassadors_get_customer_agent_brain') return { agent: { brainRevision: 2 }, memoryConsentId: memory.length ? memoryId : null,
      memories: memory.length ? [{ key: 'preferred_styles', value: memory }] : [] };
    if (name === 'ambassadors_advance_agent_task') return args.p_payload;
    if (name === 'ambassadors_local_recovery_case_get') return { id: caseId, customerId: customer.id, customerName: customer.name, state: 'reported', version: 1,
      delayEvidence: 'A recorded shipment delay.', reportedBy: operator.actorId, createdAt: at, updatedAt: at,
      order: { orderId: '44444444-4444-4444-8444-444444444444', receiptId: 'receipt', runId: 'run', productId: 'checkout-item', productName: 'Original layer', color: 'olive', totalCents: 5000, purchasedAt: at } };
    throw new Error('Unexpected RPC ' + name);
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('purchase-derived recommendation explanations', () => {
  it('keeps pre-purchase preferences separate and changes only prose, not ranking or factors', () => {
    const saved = structuredClone(customer); const stock = inventory(); const before = structuredClone(stock);
    const signals = applyPurchaseSignals(customer, [history('checkout-item'), history('merchant-item')], stock);
    expect(signals.styleSources).toEqual({ preferences: ['technical'], purchases: ['relaxed', 'essentials'] });
    const feedback = [{ product: catalog.find(item => item.id === 'candidate')!, value: 'more_like_this' as const },
      { product: catalog.find(item => item.id === 'red')!, value: 'not_for_me' as const }];
    const previous = rankRecommendations(signals.customer, signals.inventory, feedback);
    const explained = rankRecommendations(signals.customer, signals.inventory, feedback, signals.styleSources);
    const numeric = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) => key === 'reason' ? undefined : item));
    expect(numeric(explained)).toEqual(numeric(previous));
    const reason = explained.recommendations.find(item => item.productId === 'candidate')!.reason;
    expect(reason).toContain('matches your technical style');
    expect(reason).toContain('shares styles with items in your recorded purchase history (relaxed, essentials)');
    expect(reason).not.toContain('matches your technical and relaxed');
    expect(customer).toEqual(saved); expect(stock).toEqual(before);
  });

  it('attributes an overlapping style to the preference once and ignores duplicate purchases', () => {
    const stock = [{ product: product('bought', ['technical', 'relaxed']), onlineQty: 1, storeQty: 0 }, { product: product('candidate', ['technical', 'relaxed']), onlineQty: 1, storeQty: 0 }];
    const once = applyPurchaseSignals(customer, [history('bought')], stock);
    const twice = applyPurchaseSignals(customer, [history('bought'), history('bought')], stock);
    const ranked = rankRecommendations(once.customer, once.inventory, [], once.styleSources);
    expect(rankRecommendations(twice.customer, twice.inventory, [], twice.styleSources)).toEqual(ranked);
    expect(ranked.recommendations[0]!.reason).toContain('matches your technical style');
    expect(ranked.recommendations[0]!.reason).toContain('shares a style with items in your recorded purchase history (relaxed)');
    expect(ranked.recommendations[0]!.reason.match(/technical/g)).toHaveLength(1);
  });

  it.each([{ purchases: [] }, { purchases: [history('missing-catalog-product')] }])('does not infer affinities from absent catalog evidence: %j', ({ purchases }) => {
    const signals = applyPurchaseSignals(customer, purchases, inventory());
    const ranked = rankRecommendations(signals.customer, signals.inventory, [], signals.styleSources);
    expect(ranked).toEqual(rankRecommendations(customer, signals.inventory));
    expect(ranked.recommendations.every(item => !item.reason.includes('recorded purchase history'))).toBe(true);
  });

  it.each(['checkout', 'merchant', 'blended'] as const)('threads %s evidence into actual context ranking without editing the profile', async mode => {
    source = mode;
    const result = await getCustomerContext(operator, customer.id);
    expect(result.customer.preferredStyles).toEqual(['technical']);
    const match = result.recommendations.find(item => item.product.id === 'candidate')!;
    expect(match.reason).toContain('matches your technical style');
    expect(match.reason).toContain('recorded purchase history');
    if (mode !== 'merchant') expect(match.reason).toContain('relaxed');
    if (mode !== 'checkout') expect(match.reason).toContain('essentials');
    const excluded = ['expensive', 'sold-out', ...(mode !== 'merchant' ? ['checkout-item'] : []), ...(mode !== 'checkout' ? ['merchant-item'] : [])];
    for (const id of excluded) expect(result.recommendations.some(item => item.product.id === id)).toBe(false);
  });

  it('preserves confirmed task-memory preferences as preferences before applying purchase affinity', async () => {
    memory = ['formal'];
    const result = await advanceTask({ actorId: customer.id, customerId: customer.id, role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 }, taskId,
      { expectedVersion: 1, idempotencyKey: 'provenance-task-advance' });
    const proposal = result.checkpoint!.proposals!.proposals.find(item => item.productId === 'candidate')!;
    expect(proposal.rationale).toContain('matches your formal style');
    expect(proposal.rationale).toContain('shares styles with items in your recorded purchase history (relaxed, essentials)');
    expect(proposal.rationale).not.toContain('matches your technical');
    expect(customer.preferredStyles).toEqual(['technical']);
  });

  it('threads the same origins through fresh recovery matching without changing quote eligibility', async () => {
    const result = await getRecoveryCase(operator, caseId);
    const match = result.matches.find(item => item.product.id === 'candidate')!;
    expect(match.reason).toContain('matches your technical style');
    expect(match.reason).toContain('shares styles with items in your recorded purchase history (relaxed, essentials)');
    expect(match.suggestedPriceCents).toBe(4500);
    expect(result.matches.every(item => item.product.color === 'olive' && item.product.id !== 'checkout-item' && item.product.id !== 'merchant-item' && item.product.id !== 'expensive' && item.product.id !== 'sold-out')).toBe(true);
  });

  it.each(['x', '🧥'])('keeps longer task explanations valid for both checkpoint and reasoning limits (%s)', async character => {
    source = 'checkout';
    const tags = Array.from({ length: 10 }, (_, index) => ('history-' + index + '-').padEnd(31, 'x'));
    tags[0] = character + tags[0]!.slice(1);
    const stock = [{ product: product('checkout-item', tags), onlineQty: 1, storeQty: 0 }, { product: product('candidate', ['technical', ...tags]), onlineQty: 1, storeQty: 0 }];
    m.inventory.mockResolvedValue(stock);
    const signals = applyPurchaseSignals(customer, [history('checkout-item')], stock);
    expect(Array.from(rankRecommendations(signals.customer, signals.inventory).recommendations[0]!.reason).length).toBeLessThanOrEqual(500);
    expect(Array.from(rankRecommendations(signals.customer, signals.inventory, [], signals.styleSources).recommendations[0]!.reason).length).toBeGreaterThan(500);
    const result = await advanceTask({ actorId: customer.id, customerId: customer.id, role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 }, taskId,
      { expectedVersion: 1, idempotencyKey: 'bounded-provenance-task' });
    const reason = result.checkpoint!.proposals!.proposals[0]!.rationale;
    expect(Array.from(reason).length).toBeLessThanOrEqual(500);
    expect(reason.endsWith('…')).toBe(true);
    expect(reason).toContain('recorded purchase history');
    const create = vi.fn(async () => ({ id: 'response-test', model: 'test-model', status: 'completed',
      output_text: JSON.stringify({ summary: 'A layer that fits your style.', candidateRationales: [{ candidateRef: 'candidate_1', rationale: 'A comfortable layer.' }] }),
      usage: { input_tokens: 1, output_tokens: 1 } }));
    await expect(generateOpenAIReasoning({ customer: { firstName: customer.name, preferredStyles: customer.preferredStyles,
      preferredColors: customer.preferredColors, budgetCents: customer.budgetCents },
      candidates: [{ productId: 'candidate', productName: 'candidate', priceCents: 5000, color: 'olive', tags: ['technical', ...tags], rationale: reason }] },
    { client: { responses: { create } } as never })).resolves.toMatchObject({ topProductId: 'candidate' });
    expect(create).toHaveBeenCalledOnce();
    expect(reason).not.toMatch(/[\uD800-\uDBFF]…$/u);
  });
});
