import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ reasoning: vi.fn(), catalogByIds: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getTaskReasoning: mocks.reasoning }));
vi.mock('../../src/server/repositories/reads', () => ({ getCatalogWithStockByIds: mocks.catalogByIds }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc }));
import { recordTelegramProductSelection } from '../../src/server/agents/shopping-actions';
const principal = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const input = { productId: 'denim', expectedVersion: 2, idempotencyKey: 'choose-product-001' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.reasoning.mockResolvedValue({ status: 'ready', taskVersion: 2, result: { candidateRationales: [{ productId: 'denim', priceCents: 8900 }] } });
  mocks.catalogByIds.mockResolvedValue([{ product: { id: 'denim', priceCents: 8900 }, onlineQty: 0, storeQty: 3 }]);
  mocks.rpc.mockResolvedValue({ state: 'selected', purchaseApprovalRequired: true });
});
describe('shopping selection without purchase authority', () => {
  it('records only the current server-priced, model-eligible product selection', async () => {
    expect(await recordTelegramProductSelection(principal, 'task-id', input)).toEqual({ state: 'selected', purchaseApprovalRequired: true });
    expect(mocks.catalogByIds).toHaveBeenCalledExactlyOnceWith(['denim']);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_select_product', {
      p_org: 'northline', p_actor: 'maya', p_task: 'task-id', p_task_version: 2, p_product_id: 'denim', p_key: input.idempotencyKey,
    });
  });
  it('rejects stale, unranked or repriced offers before persisting selection', async () => {
    await expect(recordTelegramProductSelection(principal, 'task-id', { ...input, expectedVersion: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(recordTelegramProductSelection(principal, 'task-id', { ...input, productId: 'unknown' })).rejects.toMatchObject({ code: 'CONFLICT' });
    mocks.catalogByIds.mockResolvedValue([{ product: { id: 'denim', priceCents: 9900 }, onlineQty: 3, storeQty: 3 }]);
    await expect(recordTelegramProductSelection(principal, 'task-id', input)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
