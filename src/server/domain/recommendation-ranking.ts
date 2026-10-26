import type { Customer, Product, Recommendation } from '../../contracts';
import type { ProductStock } from '../repositories/reads';

export type RecommendationProvenance = {
  productId: string;
  score: number;
  reason: string;
  styleMatches: string[];
  colorMatch: boolean;
  withinBudget: boolean;
  sale: boolean;
  onlineQty: number;
  storeQty: number;
  scoreComponents: { style: number; color: number; budget: number; sale: number; stock: number };
};

export function rankRecommendations(customer: Customer, inventory: ProductStock[]): {
  recommendations: Recommendation[];
  provenance: RecommendationProvenance[];
} {
  const ranked = inventory.map(({ product, onlineQty, storeQty }) => {
    const styleMatches = customer.preferredStyles.filter((style) => product.tags.includes(style));
    const colorMatch = customer.preferredColors.some((color) => color.toLowerCase() === product.color.toLowerCase());
    const withinBudget = product.priceCents <= customer.budgetCents;
    const budgetRatio = customer.budgetCents > 0 ? product.priceCents / customer.budgetCents : Number.POSITIVE_INFINITY;
    const components = {
      style: styleMatches.length * 7,
      color: colorMatch ? 12 : 0,
      budget: withinBudget ? 18 : Math.max(0, 6 - Math.ceil((budgetRatio - 1) * 20)),
      sale: product.isSale ? 5 : 0,
      stock: (onlineQty > 0 ? 5 : 0) + (storeQty > 0 ? 3 : -6),
    };
    const score = Object.values(components).reduce((total, component) => total + component, 0);
    const reason = describeFit(styleMatches, colorMatch, withinBudget, product, onlineQty, storeQty);
    return {
      product,
      score,
      reason,
      provenance: {
        productId: product.id,
        score,
        reason,
        styleMatches,
        colorMatch,
        withinBudget,
        sale: product.isSale,
        onlineQty,
        storeQty,
        scoreComponents: components,
      } satisfies RecommendationProvenance,
    };
  });
  ranked.sort((a, b) => b.score - a.score || a.product.id.localeCompare(b.product.id));
  return {
    recommendations: ranked.slice(0, 10).map(({ product, score, reason }) => ({ productId: product.id, score, reason })),
    provenance: ranked.slice(0, 10).map(({ provenance }) => provenance),
  };
}

function describeFit(
  styleMatches: string[],
  colorMatch: boolean,
  withinBudget: boolean,
  product: Product,
  onlineQty: number,
  storeQty: number,
): string {
  const fit: string[] = [];
  if (styleMatches.length) fit.push(`matches your ${styleMatches.join(' and ')} style${styleMatches.length > 1 ? 's' : ''}`);
  if (colorMatch) fit.push(`comes in a preferred ${product.color} color`);
  if (withinBudget) fit.push('fits your budget');
  else fit.push('is above your budget');
  if (product.isSale) fit.push('is on sale');
  if (onlineQty > 0) fit.push('is available online');
  else if (storeQty > 0) fit.push(`is available at SF-STORE (${storeQty} in stock)`);
  else fit.push('is currently out of stock');
  return `Recommended because it ${fit.join(', ')}.`;
}
