import type { CustomerContextView, Product, ShipmentRecoveryPreview } from '../../contracts';
import type { Principal } from '../auth';
import { AppError } from '../errors';
import { getCustomerContext } from './customer-context';
import { getCatalogWithStockByIds } from '../repositories/reads';

export function rankRecoveryMatches(orderProduct: Product, recommendations: CustomerContextView['recommendations']): ShipmentRecoveryPreview['matches'] {
  return recommendations.filter(item => item.product.id !== orderProduct.id).map(item => {
    const sameColor = item.product.color.toLowerCase() === orderProduct.color.toLowerCase();
    const sharedStyles = item.product.tags.filter(tag => orderProduct.tags.includes(tag));
    const beauty = item.product.beauty && orderProduct.beauty;
    const sharedBenefits = beauty ? item.product.beauty!.benefits.filter(value => orderProduct.beauty!.benefits.includes(value)) : [];
    const reasons = beauty ? [`Fits your saved routine${sharedBenefits.length ? ` with shared ${sharedBenefits.join(' and ')} interests` : ''}`] : [sameColor ? `Same ${orderProduct.color} color as your ${orderProduct.name}` : '',
      sharedStyles.length ? `shares the ${sharedStyles.join(' and ')} style` : ''].filter(Boolean);
    return { product: item.product, reason: reasons.join('; ') + '.',
      score: item.score + (sameColor ? 30 : 0) + sharedStyles.length * 10,
      suggestedDiscountPercent: 10, suggestedPriceCents: Math.round(item.product.priceCents * 0.9), relevance: beauty ? sharedBenefits.length > 0 : sameColor || sharedStyles.length > 0 };
  }).filter(item => item.relevance).sort((a, b) => b.score - a.score || a.product.id.localeCompare(b.product.id)).slice(0, 3)
    .map(({ relevance: _, ...item }) => item);
}

export async function getShipmentRecoveryPreview(principal: Principal, customerId: string): Promise<ShipmentRecoveryPreview> {
  if (!['operator', 'manager'].includes(principal.role) || principal.orgId !== 'northline') throw new AppError('UNAUTHORIZED', 'Staff access is required to review shipment recovery.');
  const context = await getCustomerContext(principal, customerId);
  const latest = context.purchaseHistory.find(item => item.source !== 'merchant_reported');
  const base = { customerId, customerName: context.customer.name, scenario: 'shipment_delay' as const, requiresManagerApproval: true as const };
  if (!latest) return { ...base, state: 'needs_purchase', message: 'A completed purchase is needed to preview a personalized shipment recovery.', matches: [] };
  const original = (await getCatalogWithStockByIds([latest.productId])).find(item => item.product.id === latest.productId)?.product;
  if (!original) throw new AppError('NOT_FOUND', 'The purchased item is no longer in the catalog.');
  return { ...base, state: 'proposed', order: { ...latest, color: original.color },
    message: `Hi ${context.customer.name.split(' ')[0]}, we’re sorry your ${latest.productName} is running late. We’ve selected ${context.customer.beauty ? 'products around your saved routine' : 'pieces that complement its color and style'}, with a proposed goodwill offer for our team to review.`,
    matches: rankRecoveryMatches(original, context.recommendations) };
}
