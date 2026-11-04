import type { Principal } from '../auth';
import { rpc, ORG_ID } from '../db';
import { AppError } from '../errors';
import { getCatalogWithStockByIds } from '../repositories/reads';
import { getTaskReasoning } from './task-reasoning';

export type ShoppingSelection = {
  id: string; taskId: string; taskVersion: number; customerId: string; productId: string;
  priceCents: number; state: 'selected'; purchaseApprovalRequired: true; createdAt: string;
};

export async function recordTelegramProductSelection(principal: Principal, taskId: string, input: {
  expectedVersion: number; productId: string; idempotencyKey: string;
}): Promise<ShoppingSelection> {
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0 || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 160) {
    throw new AppError('INVALID_INPUT', 'A versioned, idempotent product selection is required.');
  }
  const reasoning = await getTaskReasoning(principal, taskId);
  if (reasoning.status !== 'ready' || reasoning.taskVersion !== input.expectedVersion || !reasoning.result) {
    throw new AppError('CONFLICT', 'Current model-backed recommendations are required before selecting a product.');
  }
  const candidate = reasoning.result.candidateRationales.find(item => item.productId === input.productId);
  const stock = (await getCatalogWithStockByIds([input.productId])).find(item => item.product.id === input.productId);
  if (!candidate || !stock || stock.product.priceCents !== candidate.priceCents || stock.onlineQty + stock.storeQty <= 0) {
    throw new AppError('CONFLICT', 'This recommendation changed. Prepare current offers before selecting it.');
  }
  return rpc<ShoppingSelection>('ambassadors_local_telegram_select_product', { p_org: ORG_ID, p_actor: principal.actorId,
    p_task: taskId, p_task_version: input.expectedVersion, p_product_id: input.productId, p_key: input.idempotencyKey });
}
