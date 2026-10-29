import { z } from 'zod';
import type { CustomerRecoveryOffer, DemoPurchaseConsent, PortalRecoveryOffers, RecoveryCase, RecoveryCaseDetail, RecoveryCaseList, ShipmentRecoveryPreview } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';
import { getCustomerContext } from './customer-context';
import { getCatalogWithStock } from '../repositories/reads';
import { applyPurchaseSignals } from '../domain/purchase-signals';
import { rankRecommendations } from '../domain/recommendation-ranking';

const version = z.number().int().positive();
const notes = z.string().trim().min(10).max(2000);
export const recoveryReportInput = z.object({ orderId: z.uuid(), delayEvidence: notes, idempotencyKey }).strict();
export const recoveryProposalInput = z.object({ productId: id, expectedVersion: version, idempotencyKey }).strict();
export const recoveryDecisionInput = z.object({ decision: z.enum(['approve', 'reject']), expectedVersion: version, reviewNotes: notes, idempotencyKey }).strict();
export const recoveryRevokeInput = recoveryDecisionInput.omit({ decision: true });
export const recoveryConsentInput = z.object({ customerId: id, expectedVersion: version, idempotencyKey }).strict();

export function assertRecoveryOffersEnabled(): void {
  if (process.env.AMBASSADORS_RECOVERY_OFFERS_ENABLED !== 'true' || process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true') {
    throw new AppError('NOT_CONFIGURED', 'Shipment recovery offers are not enabled for this workspace.');
  }
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Shipment recovery storage is not configured.');
}
function staff(principal: Principal, role?: 'operator' | 'manager'): void {
  assertRecoveryOffersEnabled();
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role) || (role && principal.role !== role)) {
    throw new AppError('UNAUTHORIZED', role === 'manager' ? 'A manager must review this recovery offer.' : 'An operator session is required.');
  }
}
function customer(principal: Principal, expectedCustomerId: string): string {
  assertRecoveryOffersEnabled();
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'customer' || !principal.customerId || principal.customerId !== expectedCustomerId || principal.actorId !== principal.customerId) {
    throw new AppError('UNAUTHORIZED', 'The recovery offer must belong to the displayed storefront customer.');
  }
  return principal.customerId;
}

async function detail(principal: Principal, recoveryCase: RecoveryCase): Promise<RecoveryCaseDetail> {
  const [context, allInventory] = await Promise.all([getCustomerContext(principal, recoveryCase.customerId), getCatalogWithStock()]);
  const originalCatalog = allInventory.find(item => item.product.id === recoveryCase.order.productId)?.product;
  if (!originalCatalog || !context.customer.consented) return { recoveryCase, matches: [] };
  const original = { ...originalCatalog, name: recoveryCase.order.productName, color: recoveryCase.order.color };
  const signals = applyPurchaseSignals(context.customer, context.purchaseHistory, allInventory);
  const eligible = signals.inventory.filter(item => item.product.id !== original.id && item.onlineQty > 0
    && item.product.color.toLowerCase() === original.color.toLowerCase()
    && Math.round(item.product.priceCents * 0.9) <= context.customer.budgetCents);
  // Rank at the quoted price, then return the untouched catalog product and explicit discounted quote.
  const ranked = rankRecommendations(signals.customer, eligible.map(item => ({ ...item, product: { ...item.product, priceCents: Math.round(item.product.priceCents * 0.9) } })));
  const matches: ShipmentRecoveryPreview['matches'] = ranked.provenance.slice(0, 3).map(item => {
    const product = eligible.find(row => row.product.id === item.productId)!.product;
    return { product, reason: `Same ${original.color} color as your ${original.name}. ${item.reason}`, score: item.score,
      suggestedDiscountPercent: 10, suggestedPriceCents: Math.round(product.priceCents * 0.9) };
  });
  return { recoveryCase, matches };
}
export function listRecoveryCases(principal: Principal, customerId?: string): Promise<RecoveryCaseList> {
  staff(principal);
  return rpc('ambassadors_local_recovery_cases_list', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customerId ?? null });
}
export async function getRecoveryCase(principal: Principal, caseId: string): Promise<RecoveryCaseDetail> {
  staff(principal);
  return detail(principal, await rpc<RecoveryCase>('ambassadors_local_recovery_case_get', { p_org: ORG_ID, p_actor: principal.actorId, p_id: z.uuid().parse(caseId) }));
}
export async function reportRecoveryCase(principal: Principal, input: z.infer<typeof recoveryReportInput>): Promise<RecoveryCaseDetail> {
  staff(principal, 'operator');
  const record = await rpc<RecoveryCase>('ambassadors_local_recovery_case_report', { p_org: ORG_ID, p_actor: principal.actorId,
    p_order: input.orderId, p_evidence: input.delayEvidence, p_key: input.idempotencyKey });
  return detail(principal, record);
}
export async function proposeRecoveryOffer(principal: Principal, caseId: string, input: z.infer<typeof recoveryProposalInput>): Promise<RecoveryCaseDetail> {
  staff(principal, 'operator');
  const current = await getRecoveryCase(principal, caseId);
  // A changed version may be a legitimate replay; the durable RPC resolves it before applying CAS.
  if (current.recoveryCase.version === input.expectedVersion && !current.matches.some(item => item.product.id === input.productId)) {
    throw new AppError('CONFLICT', 'Choose a current eligible same-color product from this recovery case.');
  }
  const record = await rpc<RecoveryCase>('ambassadors_local_recovery_offer_propose', { p_org: ORG_ID, p_actor: principal.actorId,
    p_case: z.uuid().parse(caseId), p_product: input.productId, p_expected_version: input.expectedVersion, p_key: input.idempotencyKey });
  return detail(principal, record);
}
export async function decideRecoveryOffer(principal: Principal, offerId: string, input: z.infer<typeof recoveryDecisionInput>): Promise<RecoveryCaseDetail> {
  staff(principal, 'manager');
  const record = await rpc<RecoveryCase>('ambassadors_local_recovery_offer_decide', { p_org: ORG_ID, p_actor: principal.actorId,
    p_offer: z.uuid().parse(offerId), p_decision: input.decision, p_expected_version: input.expectedVersion, p_notes: input.reviewNotes, p_key: input.idempotencyKey });
  return detail(principal, record);
}
export async function revokeRecoveryOffer(principal: Principal, offerId: string, input: z.infer<typeof recoveryRevokeInput>): Promise<RecoveryCaseDetail> {
  staff(principal, 'manager');
  const record = await rpc<RecoveryCase>('ambassadors_local_recovery_offer_revoke', { p_org: ORG_ID, p_actor: principal.actorId,
    p_offer: z.uuid().parse(offerId), p_expected_version: input.expectedVersion, p_notes: input.reviewNotes, p_key: input.idempotencyKey });
  return detail(principal, record);
}
function customerOffer(offer: CustomerRecoveryOffer): CustomerRecoveryOffer {
  return { id: offer.id, caseId: offer.caseId, customerId: offer.customerId, product: { id: offer.product.id, name: offer.product.name,
    category: offer.product.category, color: offer.product.color, tags: offer.product.tags, priceCents: offer.product.priceCents, isSale: offer.product.isSale, imageHint: offer.product.imageHint },
    catalogPriceCents: offer.catalogPriceCents, priceCents: offer.priceCents, discountPercent: offer.discountPercent, qty: offer.qty,
    status: offer.status, version: offer.version, expiresAt: offer.expiresAt, createdAt: offer.createdAt, updatedAt: offer.updatedAt,
    originalOrderId: offer.originalOrderId, originalProductName: offer.originalProductName, canPurchase: offer.canPurchase,
    ...(offer.notificationJobId ? { notificationJobId: offer.notificationJobId } : {}), ...(offer.redemption ? { redemption: { orderId: offer.redemption.orderId, receiptId: offer.redemption.receiptId, totalCents: offer.redemption.totalCents } } : {}),
    ...(offer.blockedReason ? { blockedReason: offer.blockedReason } : {}) };
}
export async function getPortalRecoveryOffers(principal: Principal, expectedCustomerId: string): Promise<PortalRecoveryOffers> {
  const owner = customer(principal, expectedCustomerId);
  const result = await rpc<PortalRecoveryOffers>('ambassadors_local_recovery_portal_offers', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: owner });
  if (result.customerId !== owner || result.offers.some(offer => offer.customerId !== owner)) throw new AppError('UNAUTHORIZED', 'The recovery offers are outside this storefront.');
  return { customerId: owner, offers: result.offers.map(customerOffer) };
}
export async function createRecoveryOfferConsent(principal: Principal, offerId: string, input: z.infer<typeof recoveryConsentInput>): Promise<DemoPurchaseConsent> {
  const owner = customer(principal, input.customerId);
  const result = await rpc<DemoPurchaseConsent>('ambassadors_local_recovery_offer_consent', { p_org: ORG_ID, p_actor: principal.actorId,
    p_offer: z.uuid().parse(offerId), p_expected_version: input.expectedVersion, p_key: input.idempotencyKey });
  if (result.customerId !== owner) throw new AppError('UNAUTHORIZED', 'The purchase consent is outside this storefront.');
  return result;
}
