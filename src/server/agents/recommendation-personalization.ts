import type { Customer, CustomerContextView } from '../../contracts';
import type { ProductStock } from '../repositories/reads';
import { applyPurchaseSignals } from '../domain/purchase-signals';
import { rankRecommendations, type RecommendationFeedbackSignal } from '../domain/recommendation-ranking';

type PreferenceMemory = { key: 'preferred_styles' | 'preferred_colors'; value: string[] };

export function effectiveRecommendationPreferences(customer: Customer, memories: readonly PreferenceMemory[]) {
  const styles = memories.find(memory => memory.key === 'preferred_styles')?.value;
  const colors = memories.find(memory => memory.key === 'preferred_colors')?.value;
  return {
    customer: { ...customer, preferredStyles: styles ?? customer.preferredStyles, preferredColors: colors ?? customer.preferredColors },
    preferences: {
      styles: { values: styles ?? customer.preferredStyles, source: styles === undefined ? 'profile' as const : 'customer_confirmed' as const },
      colors: { values: colors ?? customer.preferredColors, source: colors === undefined ? 'profile' as const : 'customer_confirmed' as const },
    },
  };
}

export function rankPurchaseRecommendations(customer: Customer, history: CustomerContextView['purchaseHistory'], allInventory: ProductStock[], feedback: RecommendationFeedbackSignal[]) {
  const signals = applyPurchaseSignals(customer, history, allInventory);
  const inventory = signals.inventory.filter(({ product, onlineQty, storeQty }) =>
    product.priceCents <= customer.budgetCents && (onlineQty > 0 || storeQty > 0));
  const ranked = rankRecommendations(signals.customer, inventory, feedback, signals.styleSources);
  return { ...ranked, inventory, entries: ranked.provenance.map(item => ({
    product: inventory.find(row => row.product.id === item.productId)!.product,
    score: item.score, reason: item.reason, factors: item.scoreComponents,
  })) };
}
