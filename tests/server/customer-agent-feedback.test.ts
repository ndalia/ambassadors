import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), customer: vi.fn(), inventory: vi.fn(), feedback: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: mocks.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.customer, getCatalogWithStock: mocks.inventory }));
vi.mock('../../src/server/agents/recommendation-feedback', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/server/agents/recommendation-feedback')>();
  return { ...actual, getRecommendationFeedback: mocks.feedback };
});
import { advanceTask } from '../../src/server/agents/customer-agent';
import { AppError } from '../../src/server/errors';

const taskId = '11111111-1111-4111-8111-111111111111';
const customer = { id: 'maya', name: 'Maya', segment: 'new', preferredStyles: [], preferredColors: [], size: 'M', budgetCents: 10000, consented: true };
const product = (id: string, color: string) => ({ id, name: id, category: 'shirt', color, tags: ['casual'], priceCents: 5000, isSale: false, imageHint: '' });
const prior = { mode: process.env.AMBASSADORS_AUTH_MODE, demo: process.env.AMBASSADORS_LOCAL_DEMO, context: process.env.AMBASSADORS_CONTEXT_LAYER_ENABLED };
afterEach(() => { process.env.AMBASSADORS_AUTH_MODE = prior.mode; process.env.AMBASSADORS_LOCAL_DEMO = prior.demo; process.env.AMBASSADORS_CONTEXT_LAYER_ENABLED = prior.context; vi.clearAllMocks(); });
describe('task feedback without context layer', () => {
  it('uses liked anchors and excludes disliked products with local feedback enabled', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true'; process.env.AMBASSADORS_CONTEXT_LAYER_ENABLED = 'false';
    mocks.customer.mockResolvedValue(customer);
    mocks.inventory.mockResolvedValue(['liked', 'disliked', 'similar'].map(id => ({ product: product(id, 'blue'), onlineQty: 1, storeQty: 1 })));
    mocks.feedback.mockResolvedValue({ customerId: 'maya', revision: 2, feedback: [{ productId: 'liked', value: 'more_like_this' }, { productId: 'disliked', value: 'not_for_me' }] });
    mocks.rpc.mockImplementation(async (name: string, args: any) => {
      if (name === 'ambassadors_get_agent_task') return { id: taskId, state: 'running', brainRevision: 2, memoryConsentId: null, stale: false, checkpoint: { step: 'profile_loaded' } };
      if (name === 'ambassadors_get_customer_agent_brain') return { agent: { brainRevision: 2 }, memoryConsentId: null, memories: [] };
      if (name === 'ambassadors_local_merchant_order_history') return [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', customerId: 'maya', externalOrderId: 'external-1', productId: 'liked', productName: 'liked', quantity: 1, paidTotalCents: 5000, currency: 'USD', source: 'merchant_reported', occurredAt: '2026-10-28T00:00:00Z', receivedAt: '2026-10-28T00:00:00Z' }];
      if (name === 'ambassadors_advance_agent_task') return args.p_payload;
      throw new Error(`unexpected RPC ${name}`);
    });
    const result = await advanceTask({ actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 }, taskId, { expectedVersion: 1, idempotencyKey: 'advance-feedback-001' });
    const proposals = result.checkpoint!.proposals!.proposals;
    expect(proposals.map(item => item.productId)).toEqual(['similar']);
    expect(proposals[0]!.rationale).toContain('feedback on liked');
    expect(mocks.feedback).toHaveBeenCalledOnce();
  });

  it('captures brain authority before catalog preparation and preserves its fence through a concurrent catalog change', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true'; process.env.AMBASSADORS_CONTEXT_LAYER_ENABLED = 'false';
    const brainStarted = Promise.withResolvers<void>();
    const brain = Promise.withResolvers<{ agent: { brainRevision: number }; memoryConsentId: null; memories: [] }>();
    const inventoryStarted = Promise.withResolvers<void>();
    const inventory = Promise.withResolvers<Array<{ product: ReturnType<typeof product>; onlineQty: number; storeQty: number }>>();
    let currentRevision = 2;
    mocks.customer.mockResolvedValue(customer);
    mocks.feedback.mockResolvedValue({ customerId: 'maya', revision: 0, feedback: [] });
    mocks.inventory.mockImplementation(() => { inventoryStarted.resolve(); return inventory.promise; });
    mocks.rpc.mockImplementation(async (name: string, args: any) => {
      if (name === 'ambassadors_get_agent_task') return { id: taskId, state: 'running', brainRevision: 2, memoryConsentId: null, stale: false, checkpoint: { step: 'profile_loaded' } };
      if (name === 'ambassadors_get_customer_agent_brain') { brainStarted.resolve(); return brain.promise; }
      if (name === 'ambassadors_local_merchant_order_history') return [];
      if (name === 'ambassadors_advance_agent_task') {
        // Model the persisted expected-brain guard; the SQL suite verifies that guard.
        if (args.p_payload.brainRevision !== currentRevision) throw new AppError('CONFLICT', 'Brain authority changed.');
        return args.p_payload;
      }
      throw new Error(`unexpected RPC ${name}`);
    });
    const pending = advanceTask({ actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 60000 }, taskId,
      { expectedVersion: 1, idempotencyKey: 'advance-catalog-race-001' });
    await brainStarted.promise;
    expect(mocks.inventory).not.toHaveBeenCalled();
    brain.resolve({ agent: { brainRevision: 2 }, memoryConsentId: null, memories: [] });
    await inventoryStarted.promise;
    currentRevision = 3;
    const rejected = expect(pending).rejects.toMatchObject({ code: 'CONFLICT' });
    inventory.resolve([{ product: { ...product('updated-product', 'blue'), priceCents: 7900 }, onlineQty: 1, storeQty: 1 }]);
    await rejected;
    expect(mocks.rpc.mock.calls.filter(call => call[0] === 'ambassadors_get_customer_agent_brain')).toHaveLength(1);
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_advance_agent_task', expect.objectContaining({ p_payload: expect.objectContaining({
      brainRevision: 2, checkpoint: expect.objectContaining({ brainRevision: 2, proposals: expect.objectContaining({
        proposals: [expect.objectContaining({ productId: 'updated-product', priceCents: 7900 })],
      }) }),
    }) }));
  });
});
