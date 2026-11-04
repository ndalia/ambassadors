import type { ActionReceipt, CustomerContextView, DemoPurchaseConsent, PortalOrderResult, Product, Result, WorkflowJobList } from '../../contracts';
import type { PortalOrderRequestEntry, PortalPurchaseJournal } from './portal-order-journal';
import { getAuthConfiguration } from './auth-session';
import { ApiError, createIdempotencyKey, getBrowserSessionRevision, HOSTED_SESSION_CHECK_EVENT } from '../api-client';

async function portalRequest<T>(path: string, input?: unknown): Promise<T> {
  const mode = await getAuthConfiguration();
  if (!mode.configured) throw new ApiError('NOT_CONFIGURED', 'This workspace is not ready for sign-in yet.');
  const revision = getBrowserSessionRevision();
  const response = await fetch((mode.mode === 'supabase' ? '/api/v1/portal' : '/api/portal') + path, { method: input === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store',
    ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) });
  let result: Result<T>;
  try { result = await response.json() as Result<T>; } catch { throw new ApiError('INVALID_RESPONSE', 'The store returned an unreadable response.'); }
  if (!result.ok) {
    if (mode.mode === 'supabase' && result.error.code === 'UNAUTHORIZED' && revision === getBrowserSessionRevision() && typeof window !== 'undefined') window.dispatchEvent(new Event(HOSTED_SESSION_CHECK_EVENT));
    throw new ApiError(result.error.code, result.error.message, result.error.details);
  }
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'The store could not complete this request.');
  return result.data;
}
export async function openPortalSession(customerId: string) {
  const config = await getAuthConfiguration();
  const session = await portalRequest<{ customerId: string; role: 'customer'; expiresAt: string; simulated: true }>(config.mode === 'supabase' ? '/session?customerId=' + encodeURIComponent(customerId) : '/session', config.mode === 'supabase' ? undefined : { customerId });
  if (session.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The store session does not match this customer.');
  return session;
}
export const getPortalCustomers = () => portalRequest<{ id: string; name: string }[]>('/customers');
export const getPortalCatalog = () => portalRequest<Product[]>('/catalog');
export async function getPortalSkincareContext(customerId: string) {
  const context = await portalRequest<import('../../contracts').SkincareContext>('/skincare/context?customerId=' + encodeURIComponent(customerId));
  if (context.customerId !== customerId || context.access && (typeof context.access.eligible !== 'boolean' || !Number.isFinite(Date.parse(context.access.checkedAt)))) throw new ApiError('INVALID_RESPONSE', 'The drop access snapshot does not match this customer.');
  return context;
}
export async function getPortalCatalogAvailability(customerId: string) {
  const result = await portalRequest<import('../../contracts').PortalCatalogAvailability>('/catalog-availability?customerId=' + encodeURIComponent(customerId));
  if (result.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The availability snapshot does not match this customer.');
  if (!Array.isArray(result.products) || (typeof result.checkedAt !== 'string' || !Number.isFinite(Date.parse(result.checkedAt))) || result.products.some((product) => typeof product.productId !== 'string' || typeof product.onlineAvailable !== 'boolean' || typeof product.storeAvailable !== 'boolean') || new Set(result.products.map((product) => product.productId)).size !== result.products.length) throw new ApiError('INVALID_RESPONSE', 'The store returned an unreadable availability snapshot.');
  return result;
}
export async function getPortalCustomer(customerId: string) {
  const view = await portalRequest<CustomerContextView>('/customer?customerId=' + encodeURIComponent(customerId));
  if (view.customer.id !== customerId) throw new ApiError('UNAUTHORIZED', 'The store session changed. Reload this customer view.');
  return view;
}
export async function getPortalRecommendationFeedback(customerId: string) {
  const result = await portalRequest<import('../../contracts').RecommendationFeedbackWorkspace>('/recommendation-feedback?customerId=' + encodeURIComponent(customerId));
  if (result.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The recommendation feedback does not match this customer.');
  return result;
}
export async function setPortalRecommendationFeedback(input: { customerId: string; productId: string; value: import('../../contracts').RecommendationFeedbackValue | 'clear'; expectedFeedbackRevision: number; idempotencyKey: string }) {
  await openPortalSession(input.customerId);
  const result = await portalRequest<import('../../contracts').RecommendationFeedbackWorkspace>('/recommendation-feedback', input);
  if (result.customerId !== input.customerId) throw new ApiError('INVALID_RESPONSE', 'The saved recommendation feedback did not match this customer.');
  return result;
}
function validReceipt(receipt: ActionReceipt, productId: string, runId: string, totalCents: number): boolean {
  return typeof receipt.id === 'string' && receipt.id.trim().length > 0 && receipt.id.length <= 200 && receipt.productId === productId && typeof receipt.runId === 'string' && receipt.runId.trim().length > 0 && receipt.runId === runId
    && receipt.totalCents === totalCents && receipt.status === 'completed' && receipt.simulated === true && typeof receipt.completedAt === 'string' && Number.isFinite(Date.parse(receipt.completedAt))
    && ['simulated_order', 'simulated_store_fulfillment'].includes(receipt.kind);
}
function validatePurchaseResult(result: PortalOrderResult, customerId: string, productId: string, maxPriceCents: number) {
  const order = result.order, receipt = order.receipt, humanCase = order.humanCase;
  if (typeof order.orderId !== 'string' || !order.orderId.trim() || typeof order.run.id !== 'string' || !order.run.id.trim() || order.run.customerId !== customerId || (order.run.state === 'completed'
    ? !receipt || !Number.isSafeInteger(receipt.totalCents) || receipt.totalCents <= 0 || receipt.totalCents > maxPriceCents || !validReceipt(receipt, productId, order.run.id, receipt.totalCents)
    : order.run.state !== 'needs_human' || Boolean(receipt) || !humanCase || humanCase.customerId !== customerId || humanCase.productId !== productId || humanCase.runId !== order.run.id)) throw new ApiError('INVALID_RESPONSE', 'The order result could not be verified for the approved customer, item and amount.');
}
function validateOrderRequestOutcome(result: import('../../contracts').PortalOrderRequestOutcome, entry: PortalOrderRequestEntry) {
  const states = ['requested', 'running', 'needs_human', 'completed', 'failed'];
  const current = result?.current;
  const closure = result?.closure;
  if (!result || typeof result !== 'object' || result.customerId !== entry.customerId || result.productId !== entry.productId || result.orderKey !== entry.orderKey || (typeof result.checkedAt !== 'string' || !Number.isFinite(Date.parse(result.checkedAt)))
    || closure !== null && (!closure || typeof closure.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(closure.id) || typeof closure.closedAt !== 'string' || !Number.isFinite(Date.parse(closure.closedAt)) || result.recordedState !== null || current !== null)
    || result.recordedState !== null && !states.includes(result.recordedState) || (result.recordedState === null) !== (current === null)
    || current && (typeof current.orderId !== 'string' || !current.orderId.trim() || typeof current.runId !== 'string' || !current.runId.trim() || !states.includes(current.state) || !Number.isSafeInteger(current.totalCents) || current.totalCents <= 0
      || (current.state === 'completed') !== Boolean(current.receipt) || result.recordedState === 'completed' && current.state !== 'completed'
      || current.receipt && !validReceipt(current.receipt, entry.productId, current.runId, current.totalCents))) throw new ApiError('INVALID_RESPONSE', 'The saved order outcome does not match this customer, product and request.');
  return result;
}
function validatePortalOrderHistory<T extends { customerId: string; asOf: string; limit: number; total: number; orders: import('../../contracts').PortalOrderHistoryEntry[] }>(result: T, customerId: string, expectedLimit: number, firstPage: boolean): T {
  const states = ['requested', 'running', 'needs_human', 'completed', 'failed'];
  const validId = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
  const validTime = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  if (!result || result.customerId !== customerId || !validTime(result.asOf) || result.limit !== expectedLimit || !Number.isSafeInteger(result.total) || result.total < 0 || !Array.isArray(result.orders) || result.orders.length > Math.min(result.total, expectedLimit) || firstPage && result.orders.length !== Math.min(result.total, expectedLimit)
    || result.orders.some((order) => !order || !validId(order.orderId) || !validId(order.runId) || !validId(order.productId) || (order.productName !== null && typeof order.productName !== 'string')
      || !Number.isSafeInteger(order.quantity) || order.quantity <= 0 || !Number.isSafeInteger(order.totalCents) || order.totalCents <= 0 || !validTime(order.requestedAt) || !states.includes(order.state)
      || (order.state === 'completed' ? !order.receipt || !validReceipt(order.receipt, order.productId, order.runId, order.totalCents) : order.receipt !== null))
    || new Set(result.orders.map((order) => order.orderId)).size !== result.orders.length) throw new ApiError('INVALID_RESPONSE', 'Order history could not be verified for this customer.');
  return result;
}
export async function getPortalOrderHistory(customerId: string): Promise<import('../../contracts').PortalOrderHistory> {
  return validatePortalOrderHistory(await portalRequest<import('../../contracts').PortalOrderHistory>('/order-history?customerId=' + encodeURIComponent(customerId)), customerId, 20, true);
}
export async function getPortalOrderHistoryPage(customerId: string, input: import('../../contracts/portal-order-history').PortalOrderHistoryQuery = {}): Promise<import('../../contracts/portal-order-history').PortalOrderHistoryPage> {
  const limit = input.limit ?? 20;
  const query = new URLSearchParams({ customerId, limit: String(limit), ...(input.cursor ? { cursor: input.cursor } : {}) });
  const result = validatePortalOrderHistory(await portalRequest<import('../../contracts/portal-order-history').PortalOrderHistoryPage>('/order-history/page?' + query), customerId, limit, !input.cursor);
  if (!input.cursor && (result.nextCursor !== null) !== (result.total > result.orders.length)
    || result.nextCursor !== null && (typeof result.nextCursor !== 'string' || !/^[A-Za-z0-9_-]{1,1800}$/.test(result.nextCursor) || result.orders.length !== limit || result.nextCursor === input.cursor)) throw new ApiError('INVALID_RESPONSE', 'The next order-history page could not be verified.');
  return result;
}
export async function getPortalOrderRequestOutcome(entry: PortalOrderRequestEntry) {
  const query = new URLSearchParams({ customerId: entry.customerId, productId: entry.productId, orderKey: entry.orderKey });
  return validateOrderRequestOutcome(await portalRequest<import('../../contracts').PortalOrderRequestOutcome>('/order-requests?' + query.toString()), entry);
}
export async function closePortalOrderRequest(entry: PortalOrderRequestEntry) {
  return validateOrderRequestOutcome(await portalRequest<import('../../contracts').PortalOrderRequestOutcome>('/order-requests/close', { customerId: entry.customerId, productId: entry.productId, idempotencyKey: entry.orderKey }), entry);
}
export const createPortalConsent = (input: { customerId: string; productId: string; maxPriceCents: number; idempotencyKey: string }) => portalRequest<DemoPurchaseConsent>('/consents', input);
export const createPortalOrder = (input: { customerId: string; productId: string; qty: number; authorizationToken: string; idempotencyKey: string }) => portalRequest<PortalOrderResult>('/orders', input);

export type PortalPendingPurchase = { consentKey: string; orderKey: string; consent?: DemoPurchaseConsent; orderSubmitted?: boolean };
async function obtainPortalPurchaseConsent(pending: PortalPendingPurchase, issue: () => Promise<DemoPurchaseConsent>) {
  if (pending.consent) return;
  try { pending.consent = await issue(); }
  catch (reason) {
    const details = reason instanceof ApiError && reason.details && typeof reason.details === 'object' ? reason.details as Record<string, unknown> : undefined;
    if (reason instanceof ApiError && (reason.code === 'CREDENTIAL_ALREADY_ISSUED' || reason.code === 'CONFLICT' && details?.reason === 'CREDENTIAL_ALREADY_ISSUED')) {
      pending.consentKey = createIdempotencyKey('shop-consent');
      if (!pending.orderSubmitted) pending.orderKey = createIdempotencyKey('shop-order');
      throw new ApiError('CONSENT_REQUIRED', 'The previous approval could not be recovered. Confirm this item and total again to create a new approval.');
    }
    throw reason;
  }
}
async function submitPortalPurchaseOrder(pending: PortalPendingPurchase, input: Parameters<typeof createPortalOrder>[0], journal?: PortalPurchaseJournal): Promise<PortalOrderResult> {
  const entry = { customerId: input.customerId, productId: input.productId, orderKey: input.idempotencyKey };
  journal?.beforeSubmit(entry);
  pending.orderSubmitted = true;
  try { return await createPortalOrder(input); }
  catch (reason) {
    if (reason instanceof ApiError && reason.code === 'CONSENT_REQUIRED') {
      journal?.resolved(entry);
      pending.consent = undefined;
      pending.consentKey = createIdempotencyKey('shop-consent');
      pending.orderKey = createIdempotencyKey('shop-order');
      pending.orderSubmitted = false;
    }
    throw reason;
  }
}
export async function purchasePortalProduct(customerId: string, product: Product, confirmed: boolean, pending: PortalPendingPurchase, journal?: PortalPurchaseJournal): Promise<PortalOrderResult> {
  if (!confirmed) throw new ApiError('CONSENT_REQUIRED', 'Confirm this purchase before placing the order.');
  await openPortalSession(customerId);
  await obtainPortalPurchaseConsent(pending, () => createPortalConsent({ customerId, productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: pending.consentKey }));
  if (pending.consent!.customerId !== customerId || pending.consent!.productId !== product.id) throw new ApiError('UNAUTHORIZED', 'This approval belongs to another customer or item.');
  const result = await submitPortalPurchaseOrder(pending, { customerId, productId: product.id, qty: 1, authorizationToken: pending.consent!.authorizationToken, idempotencyKey: pending.orderKey }, journal);
  if (result.order.run.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The order response does not match this customer.');
  if (result.workflowJobs?.some((job) => job.customerId !== customerId || job.orderId !== result.order.orderId)) throw new ApiError('UNAUTHORIZED', 'The workflow response does not match this customer and order.');
  validatePurchaseResult(result, customerId, product.id, pending.consent!.maxPriceCents);
  journal?.resolved({ customerId, productId: product.id, orderKey: pending.orderKey });
  return result;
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

export async function getPortalRecoveryOffers(customerId: string) {
  const result = await portalRequest<import('../../contracts').PortalRecoveryOffers>('/recovery-offers?customerId=' + encodeURIComponent(customerId));
  if (result.customerId !== customerId || result.offers.some((offer) => offer.customerId !== customerId)) throw new ApiError('UNAUTHORIZED', 'The recovery offers do not match this customer.');
  return result;
}
export async function getPortalFulfillmentApprovals(customerId: string) {
  const result = await portalRequest<import('../../contracts').FulfillmentApprovalList>('/fulfillment-approvals?customerId=' + encodeURIComponent(customerId));
  if (result.customerId !== customerId || result.cases.some((item) => item.customerId !== customerId)) throw new ApiError('UNAUTHORIZED', 'The fulfillment approvals do not match this customer. Reload this customer view.');
  return result;
}
export async function approvePortalFulfillment(caseId: string, input: { customerId: string; expectedConsentReference: string; approved: boolean; idempotencyKey: string }) {
  if (input.approved !== true) throw new ApiError('CONSENT_REQUIRED', 'Confirm the existing item, quantity and total before approving fulfillment.');
  await openPortalSession(input.customerId);
  const result = await portalRequest<import('../../contracts').FulfillmentApprovalReceipt>('/fulfillment-approvals/' + encodeURIComponent(caseId), { ...input, approved: true });
  if (result.customerId !== input.customerId || result.caseId !== caseId) throw new ApiError('INVALID_RESPONSE', 'The approval record did not match this customer and request.');
  return result;
}
export const createPortalRecoveryConsent = (id: string, input: { customerId: string; expectedVersion: number; idempotencyKey: string }) => portalRequest<DemoPurchaseConsent>('/recovery-offers/' + encodeURIComponent(id) + '/consents', input);
export async function purchasePortalRecoveryOffer(customerId: string, offer: import('../../contracts').CustomerRecoveryOffer, confirmed: boolean, pending: PortalPendingPurchase, journal?: PortalPurchaseJournal): Promise<PortalOrderResult> {
  if (!confirmed) throw new ApiError('CONSENT_REQUIRED', 'Approve this new one-item order before purchasing.');
  if (offer.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'This offer belongs to another customer.');
  if (!offer.canPurchase || offer.status !== 'approved' || Date.parse(offer.expiresAt) <= Date.now()) throw new ApiError('CONFLICT', offer.blockedReason ?? 'This offer is no longer available. Refresh the offers.');
  await openPortalSession(customerId);
  await obtainPortalPurchaseConsent(pending, () => createPortalRecoveryConsent(offer.id, { customerId, expectedVersion: offer.version, idempotencyKey: pending.consentKey }));
  if (pending.consent!.customerId !== customerId || pending.consent!.productId !== offer.product.id || pending.consent!.maxPriceCents !== offer.priceCents) throw new ApiError('CONFLICT', 'The approved item or total changed. Refresh the offers before approving again.');
  const result = await submitPortalPurchaseOrder(pending, { customerId, productId: offer.product.id, qty: 1, authorizationToken: pending.consent!.authorizationToken, idempotencyKey: pending.orderKey }, journal);
  if (result.order.run.customerId !== customerId || result.order.receipt && (result.order.receipt.productId !== offer.product.id || result.order.receipt.totalCents !== offer.priceCents) || result.workflowJobs?.some((job) => job.customerId !== customerId || job.orderId !== result.order.orderId)) throw new ApiError('UNAUTHORIZED', 'The order response does not match the approved customer, item, and total.');
  validatePurchaseResult(result, customerId, offer.product.id, offer.priceCents);
  journal?.resolved({ customerId, productId: offer.product.id, orderKey: pending.orderKey });
  return result;
}
