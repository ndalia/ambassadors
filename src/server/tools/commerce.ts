import type { OrderAttempt } from '../../contracts';
import { getDb, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { getCatalog } from '../repositories/reads';
import { isSupabaseAuthMode } from '../auth';

export type ToolPrincipal = { customerId: string; orgId: 'northline'; actor: 'customer' | 'personal_agent'; allowPurchases: boolean; delegationId?: string };
export type PurchaseInput = { productId: string; qty: number; authorizationToken: string; idempotencyKey: string };

export async function createSimulatedOrder(principal: ToolPrincipal, input: PurchaseInput, retry = false): Promise<OrderAttempt> {
  if (principal.orgId !== ORG_ID || !principal.allowPurchases) throw new AppError('UNAUTHORIZED', 'This delegation does not permit purchases.');
  const payload = { customerId: principal.customerId, productId: input.productId, qty: input.qty, authorizationToken: input.authorizationToken, idempotencyKey: input.idempotencyKey };
  if (principal.actor === 'personal_agent' && principal.delegationId) {
    return rpc<OrderAttempt>('ambassadors_delegated_agent_order', {
      p_org: ORG_ID, p_customer: principal.customerId, p_delegation_id: principal.delegationId, p_payload: payload, p_retry: retry,
    });
  }
  if (principal.actor === 'personal_agent' && isSupabaseAuthMode()) {
    throw new AppError('UNAUTHORIZED', 'A persisted customer delegation is required.');
  }
  return principal.actor === 'customer'
    ? rpc<OrderAttempt>('ambassadors_order', { p_org: ORG_ID, p_actor: principal.customerId, p_payload: payload, p_retry: retry })
    : rpc<OrderAttempt>('ambassadors_agent_order', { p_org: ORG_ID, p_customer: principal.customerId, p_principal: 'personal_agent_demo', p_payload: payload, p_retry: retry });
}

async function recordRead(tool: string, productId?: string): Promise<void> {
  await rpc('ambassadors_emit_event', { p_org: ORG_ID, p_run: null, p_event_type: 'tool_called', p_actor_type: 'personal_agent', p_status: 'ok', p_tool_name: tool, p_case: null, p_duration_ms: null, p_summary: 'A scoped external agent read the simulated business catalog or inventory.', p_redacted_data: productId ? { productId } : {} });
}

export async function catalogSearch(query: string, limit: number, offset: number) {
  getDb();
  const needle = query.trim().toLowerCase();
  const matches = (await getCatalog()).filter(product => !needle || [product.name, product.category, product.color, ...product.tags].some(value => value.toLowerCase().includes(needle)));
  await recordRead('catalog_search');
  return { products: matches.slice(offset, offset + limit), total: matches.length, offset, hasMore: offset + limit < matches.length, simulated: true as const };
}

export async function inventoryCheck(productId: string) {
  const { data, error } = await getDb().from('inventory').select('location_id,qty').eq('org_id', ORG_ID).eq('product_id', productId).order('location_id');
  if (error) throw new AppError('INTERNAL_ERROR', 'Inventory could not be read.');
  if (!data?.length) throw new AppError('NOT_FOUND', 'Product inventory was not found.');
  await recordRead('inventory_check', productId);
  return { productId, locations: data.map(row => ({ locationId: String(row.location_id), qty: Number(row.qty) })), simulated: true as const };
}
