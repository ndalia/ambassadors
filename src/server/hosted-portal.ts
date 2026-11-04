import { z } from 'zod';
import { handle, body, AppError } from './http';
import { hostedPilotEnabled } from './runtime';
import { isSupabaseAuthMode } from './auth';
import { getCustomer, getCatalog } from './repositories/reads';
import { getCustomerContext, customerMessagingInput, setCustomerMessagingPreference } from './agents/customer-context';
import { getRecommendationFeedback, recommendationFeedbackInput, setRecommendationFeedback } from './agents/recommendation-feedback';
import { getPortalRecoveryOffers, createRecoveryOfferConsent, recoveryConsentInput } from './agents/recovery-offers';
import { getPortalOrderHistory, getPortalOrderHistoryPage, parsePortalOrderHistoryPage } from './portal-order-history';
import { getPortalOrderOutcome, closePortalOrderRequest } from './portal-order-outcomes';
import { getPortalCatalogAvailability } from './portal-catalog-availability';
import { fulfillmentApprovalInput, listFulfillmentApprovals, reapproveFulfillment } from './agents/fulfillment-approvals';
import { getSkincareContext } from './skincare-demo';
import { createSimulatedOrder } from './tools/commerce';
import { listWorkflowJobs } from './workflow-jobs';
import { consentInput, orderInput, id, idempotencyKey } from './validation';
import { rpc } from './db';
import type { DemoPurchaseConsent, PortalOrderResult } from '../contracts';
import { getTelegramConnections, issueTelegramLink, confirmTelegramLink, changeTelegramContact, telegramBrowserCookie, telegramIssueInput, telegramConfirmInput, telegramPurposeInput, telegramRevokeInput } from './notifications/telegram-contacts';

// Hosted customers use their verified Auth binding. This adapter never creates a persona.
export async function hostedPortal(request: Request, path: string[]) {
  let status = 200;
  let telegramCookie: string | undefined;
  const response = await handle(request, async principal => {
    if (!isSupabaseAuthMode() || !hostedPilotEnabled()) throw new AppError('NOT_CONFIGURED', 'The invited hosted storefront is disabled.');
    if (!principal.customerId || principal.actorId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'An owned customer session is required.');
    const customerId = principal.customerId;
    const query = new URL(request.url).searchParams;
    if ([...query.keys()].some(key => query.getAll(key).length !== 1)) throw new AppError('INVALID_INPUT', 'Duplicate storefront query fields are not supported.');
    if (query.has('customerId') && query.get('customerId') !== customerId) throw new AppError('UNAUTHORIZED', 'The requested storefront belongs to another customer.');
    const own = (expected: string | undefined) => { if (expected !== undefined && expected !== customerId) throw new AppError('UNAUTHORIZED', 'The requested action belongs to another customer.'); };
    const route = path.join('/');
    const isGet = request.method === 'GET';
    const allowedQuery = route === 'order-requests' ? ['customerId', 'productId', 'orderKey'] : route === 'workflow-jobs' ? ['customerId', 'orderId'] : route === 'order-history/page' ? ['customerId', 'limit', 'cursor'] : ['customerId'];
    if ([...query.keys()].some(key => !allowedQuery.includes(key)) || (!isGet && query.size)) throw new AppError('INVALID_INPUT', 'Unexpected storefront query fields.');
    if (isGet) {
      switch (route) {
        case 'session': return { customerId, role: 'customer' as const, expiresAt: new Date(principal.expiresAt).toISOString(), simulated: true as const };
        case 'customer': return getCustomerContext(principal, customerId);
        case 'customers': { const customer = await getCustomer(customerId); if (!customer) throw new AppError('NOT_FOUND', 'Customer not found.'); return [{ id: customer.id, name: customer.name }]; }
        case 'catalog': return getCatalog();
        case 'catalog-availability': return getPortalCatalogAvailability(principal);
        case 'order-history': return getPortalOrderHistory(principal);
        case 'order-history/page': return getPortalOrderHistoryPage(principal, parsePortalOrderHistoryPage(request));
        case 'recommendation-feedback': return getRecommendationFeedback(principal, customerId);
        case 'fulfillment-approvals': return listFulfillmentApprovals(principal, customerId);
        case 'recovery-offers': return getPortalRecoveryOffers(principal, customerId);
        case 'skincare/context': return getSkincareContext(principal, customerId);
        case 'telegram': return getTelegramConnections(request, principal, customerId);
        case 'order-requests': return getPortalOrderOutcome(principal, id.parse(query.get('productId')), idempotencyKey.parse(query.get('orderKey')));
        case 'workflow-jobs': return listWorkflowJobs(principal, { customerId, orderId: z.uuid().parse(query.get('orderId')) });
      }
    } else if (request.method === 'POST') {
      switch (route) {
        case 'telegram/links': {
          const input = await body(request, telegramIssueInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
          const binding = telegramBrowserCookie(request);
          const result = await issueTelegramLink(principal, { ...input, customerId }, binding); telegramCookie = binding.setCookie;
          return result;
        }
        case 'consents': {
          const input = await body(request, consentInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
          return rpc<DemoPurchaseConsent>('ambassadors_consent', { p_org: principal.orgId, p_actor: principal.actorId, p_payload: { ...input, customerId } });
        }
        case 'orders': {
          const input = await body(request, orderInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
          const { customerId: _requestedCustomer, ...purchase } = input;
          const order = await createSimulatedOrder({ customerId, orgId: principal.orgId, actor: 'customer', allowPurchases: true }, purchase);
          if (order.run.state === 'needs_human') status = 202;
          return { order, outreach: { status: 'skipped', reason: 'Outbound messaging is disabled for this invited hosted pilot.' } } satisfies PortalOrderResult;
        }
        case 'preferences': {
          const input = await body(request, customerMessagingInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
          return setCustomerMessagingPreference(principal, { messagePreference: input.messagePreference, idempotencyKey: input.idempotencyKey });
        }
        case 'recommendation-feedback': {
          const input = await body(request, recommendationFeedbackInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
          return setRecommendationFeedback(principal, { ...input, customerId });
        }
        case 'order-requests/close': {
          const input = await body(request, z.object({ customerId: id.optional(), productId: id, idempotencyKey }).strict()); own(input.customerId);
          return closePortalOrderRequest(principal, input.productId, input.idempotencyKey);
        }
      }
      if (path.length === 2 && path[0] === 'fulfillment-approvals') {
        const input = await body(request, fulfillmentApprovalInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
        return reapproveFulfillment(principal, z.uuid().parse(path[1]), { ...input, customerId });
      }
      if (path.length === 3 && path[0] === 'recovery-offers' && path[2] === 'consents') {
        const input = await body(request, recoveryConsentInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
        return createRecoveryOfferConsent(principal, z.uuid().parse(path[1]), { ...input, customerId });
      }
      if (path.length === 4 && path[0] === 'telegram' && path[1] === 'links' && path[3] === 'confirm') {
        const input = await body(request, telegramConfirmInput.extend({ customerId: id.optional() }).strict()); own(input.customerId);
        return confirmTelegramLink(request, principal, path[2], { ...input, customerId });
      }
      if (path.length === 4 && path[0] === 'telegram' && path[1] === 'contacts' && ['purpose', 'revoke'].includes(path[3])) {
        const action = path[3] as 'purpose' | 'revoke';
        const input = await body(request, (action === 'purpose' ? telegramPurposeInput : telegramRevokeInput).extend({ customerId: id.optional() }).strict()); own(input.customerId);
        return changeTelegramContact(request, principal, path[2], action, { ...input, customerId });
      }
    }
    if (path[0] === 'telegram') throw new AppError('NOT_CONFIGURED', 'Hosted Telegram onboarding and delivery are not enabled.');
    throw new AppError('NOT_FOUND', 'Storefront endpoint not found.');
  }, { role: 'customer', mutation: request.method !== 'GET', successStatus: () => status });
  if (response.ok && telegramCookie) response.headers.append('Set-Cookie', telegramCookie);
  return response;
}
