import type { CustomerContextView, Product, ShipmentRecoveryPreview } from '../../contracts';
import type { ProductStock } from '../repositories/reads';
import { applyPurchaseSignals } from './purchase-signals';
import { rankRecommendations, type RecommendationFeedbackSignal } from './recommendation-ranking';

// The persisted-offer preview and governed execution use this same selection policy.
export function rankRecoveryOfferMatches(context: CustomerContextView, inventory: ProductStock[], feedback: RecommendationFeedbackSignal[], original: Product): ShipmentRecoveryPreview['matches'] {
  if (!context.customer.consented) return [];
  const signals = applyPurchaseSignals(context.customer, context.purchaseHistory, inventory);
  const eligible = signals.inventory.filter(item => item.product.id !== original.id && item.onlineQty > 0
    && item.product.color.toLowerCase() === original.color.toLowerCase()
    && Math.round(item.product.priceCents * 0.9) <= context.customer.budgetCents);
  const ranked = rankRecommendations(signals.customer, eligible.map(item => ({ ...item, product: { ...item.product, priceCents: Math.round(item.product.priceCents * 0.9) } })), feedback, signals.styleSources);
  return ranked.provenance.slice(0, 3).map(item => {
    const product = eligible.find(row => row.product.id === item.productId)!.product;
    return { product, reason: `${product.beauty ? `A compatible alternative to your ${original.name}.` : `Same ${original.color} color as your ${original.name}.`} ${item.reason}`, score: item.score,
      suggestedDiscountPercent: 10, suggestedPriceCents: Math.round(product.priceCents * 0.9) };
  });
}
