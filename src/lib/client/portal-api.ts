import type { CustomerContextView, DemoPurchaseConsent, OrderAttempt, PortalOrderResult, Product, Result } from '../../contracts';
import { ApiError, createIdempotencyKey } from '../api-client';

async function portalRequest<T>(path: string, input?: unknown): Promise<T> {
  const response = await fetch('/api/portal' + path, { method: input === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
    ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) });
  let result: Result<T>;
  try { result = await response.json() as Result<T>; } catch { throw new ApiError('INVALID_RESPONSE', 'The store returned an unreadable response.'); }
  if (!result.ok) throw new ApiError(result.error.code, result.error.message, result.error.details);
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'The store could not complete this request.');
  return result.data;
}
export const openPortalSession = (customerId: string) => portalRequest<{ customerId: string; role: 'customer'; expiresAt: string; simulated: true }>('/session', { customerId });
export const getPortalCustomers = () => portalRequest<{ id: string; name: string }[]>('/customers');
export const getPortalCatalog = () => portalRequest<Product[]>('/catalog');
export const getPortalCustomer = () => portalRequest<CustomerContextView>('/customer');
export const createPortalConsent = (input: { productId: string; maxPriceCents: number; idempotencyKey: string }) => portalRequest<DemoPurchaseConsent>('/consents', input);
export const createPortalOrder = (input: { productId: string; qty: number; authorizationToken: string; idempotencyKey: string }) => portalRequest<PortalOrderResult>('/orders', input);

export type PortalPendingPurchase = { consentKey: string; orderKey: string; consent?: DemoPurchaseConsent };
export async function purchasePortalProduct(product: Product, confirmed: boolean, pending: PortalPendingPurchase): Promise<PortalOrderResult> {
  if (!confirmed) throw new ApiError('CONSENT_REQUIRED', 'Confirm this purchase before placing the order.');
  if (!pending.consent) pending.consent = await createPortalConsent({ productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: pending.consentKey });
  try { return await createPortalOrder({ productId: product.id, qty: 1, authorizationToken: pending.consent.authorizationToken, idempotencyKey: pending.orderKey }); }
  catch (reason) {
    if (reason instanceof ApiError && reason.code === 'CONSENT_REQUIRED') {
      pending.consent = undefined; pending.consentKey = createIdempotencyKey('shop-consent'); pending.orderKey = createIdempotencyKey('shop-order');
    }
    throw reason;
  }
}

export const updatePortalPreferences = (input: { messagePreference: 'proactive' | 'transactional' | 'none'; idempotencyKey: string }) => portalRequest<CustomerContextView>('/preferences', input);
