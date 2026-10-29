import type { CustomerContextView, DemoPurchaseConsent, PortalOrderResult, Product, Result, WorkflowJobList } from '../../contracts';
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
export async function openPortalSession(customerId: string) {
  const session = await portalRequest<{ customerId: string; role: 'customer'; expiresAt: string; simulated: true }>('/session', { customerId });
  if (session.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The store session does not match this customer.');
  return session;
}
export const getPortalCustomers = () => portalRequest<{ id: string; name: string }[]>('/customers');
export const getPortalCatalog = () => portalRequest<Product[]>('/catalog');
export async function getPortalCustomer(customerId: string) {
  const view = await portalRequest<CustomerContextView>('/customer?customerId=' + encodeURIComponent(customerId));
  if (view.customer.id !== customerId) throw new ApiError('UNAUTHORIZED', 'The store session changed. Reload this customer view.');
  return view;
}
export const createPortalConsent = (input: { customerId: string; productId: string; maxPriceCents: number; idempotencyKey: string }) => portalRequest<DemoPurchaseConsent>('/consents', input);
export const createPortalOrder = (input: { customerId: string; productId: string; qty: number; authorizationToken: string; idempotencyKey: string }) => portalRequest<PortalOrderResult>('/orders', input);

export type PortalPendingPurchase = { consentKey: string; orderKey: string; consent?: DemoPurchaseConsent };
export async function purchasePortalProduct(customerId: string, product: Product, confirmed: boolean, pending: PortalPendingPurchase): Promise<PortalOrderResult> {
  if (!confirmed) throw new ApiError('CONSENT_REQUIRED', 'Confirm this purchase before placing the order.');
  await openPortalSession(customerId);
  if (!pending.consent) pending.consent = await createPortalConsent({ customerId, productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: pending.consentKey });
  if (pending.consent.customerId !== customerId || pending.consent.productId !== product.id) throw new ApiError('UNAUTHORIZED', 'This approval belongs to another customer or item.');
  try {
    const result = await createPortalOrder({ customerId, productId: product.id, qty: 1, authorizationToken: pending.consent.authorizationToken, idempotencyKey: pending.orderKey });
    if (result.order.run.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The order response does not match this customer.');
    if (result.workflowJobs?.some((job) => job.customerId !== customerId || job.orderId !== result.order.orderId)) throw new ApiError('UNAUTHORIZED', 'The workflow response does not match this customer and order.');
    return result;
  }
  catch (reason) {
    if (reason instanceof ApiError && reason.code === 'CONSENT_REQUIRED') {
      pending.consent = undefined; pending.consentKey = createIdempotencyKey('shop-consent'); pending.orderKey = createIdempotencyKey('shop-order');
    }
    throw reason;
  }
}

export async function updatePortalPreferences(input: { customerId: string; messagePreference: 'proactive' | 'transactional' | 'none'; idempotencyKey: string }) {
  await openPortalSession(input.customerId);
  const view = await portalRequest<CustomerContextView>('/preferences', input);
  if (view.customer.id !== input.customerId) throw new ApiError('UNAUTHORIZED', 'The preference response does not match this customer.');
  return view;
}

export async function getPortalWorkflowJobs(customerId: string, orderId: string): Promise<WorkflowJobList> {
  const result = await portalRequest<WorkflowJobList>('/workflow-jobs?customerId=' + encodeURIComponent(customerId) + '&orderId=' + encodeURIComponent(orderId));
  if (result.jobs.some((job) => job.customerId !== customerId || job.orderId !== orderId)) throw new ApiError('UNAUTHORIZED', 'The workflow response does not match this customer and order.');
  return result;
}

function assertTelegramCustomer<T extends { customerId: string }>(result: T, customerId: string): T {
  if (result.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The Telegram connection response does not match this customer.');
  return result;
}
export async function getPortalTelegramConnection(customerId: string) {
  return assertTelegramCustomer(await portalRequest<import('../../contracts').TelegramConnectionWorkspace>('/telegram?customerId=' + encodeURIComponent(customerId)), customerId);
}
export async function issuePortalTelegramLink(input: { customerId: string; purpose: import('../../contracts').TelegramContactPurpose; expectedContactRevision: number | null; idempotencyKey: string }) {
  await openPortalSession(input.customerId);
  const result = assertTelegramCustomer(await portalRequest<import('../../contracts').TelegramLinkIssue>('/telegram/links', input), input.customerId);
  let url: URL;
  try { url = new URL(result.deepLink); } catch { throw new ApiError('INVALID_RESPONSE', 'The connection link is invalid. Create a new link.'); }
  if (url.protocol !== 'https:' || url.hostname !== 't.me') throw new ApiError('INVALID_RESPONSE', 'The connection link is invalid. Create a new link.');
  return result;
}
export async function confirmPortalTelegramLink(id: string, input: { customerId: string; expectedContactRevision: number | null; idempotencyKey: string }) {
  await openPortalSession(input.customerId);
  return assertTelegramCustomer(await portalRequest<import('../../contracts').TelegramConnectionWorkspace>('/telegram/links/' + encodeURIComponent(id) + '/confirm', input), input.customerId);
}
export async function revokePortalTelegramContact(id: string, input: { customerId: string; expectedRevision: number; idempotencyKey: string }) {
  await openPortalSession(input.customerId);
  return assertTelegramCustomer(await portalRequest<import('../../contracts').TelegramConnectionWorkspace>('/telegram/contacts/' + encodeURIComponent(id) + '/revoke', input), input.customerId);
}
export async function updatePortalTelegramPurpose(id: string, input: { customerId: string; purpose: import('../../contracts').TelegramContactPurpose; expectedRevision: number; idempotencyKey: string }) {
  await openPortalSession(input.customerId);
  return assertTelegramCustomer(await portalRequest<import('../../contracts').TelegramConnectionWorkspace>('/telegram/contacts/' + encodeURIComponent(id) + '/purpose', input), input.customerId);
}
