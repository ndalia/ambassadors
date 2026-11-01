import type { Customer, Product, Recommendation, RecommendationFeedbackValue } from '../../contracts';
import { skincareDropAccess } from './skincare';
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
  scoreComponents: { style: number; color: number; budget: number; sale: number; stock: number; feedback: number };
};

export type RecommendationFeedbackSignal = { product: Product; value: RecommendationFeedbackValue };
export type RecommendationStyleSources = { preferences: readonly string[]; purchases: readonly string[] };

export function applyRecommendationFeedback(inventory: ProductStock[], feedback: RecommendationFeedbackSignal[]) {
  const excluded = new Set(feedback.filter(item => item.value === 'not_for_me').map(item => item.product.id));
  const liked = feedback.filter(item => item.value === 'more_like_this').sort((a, b) => a.product.id.localeCompare(b.product.id));
  return inventory.filter(item => !excluded.has(item.product.id)).map(item => {
    let score = 0;
    let reason = '';
    for (const anchor of liked) {
      const exact = anchor.product.id === item.product.id;
      const category = item.product.category.toLowerCase() === anchor.product.category.toLowerCase();
      const color = item.product.beauty && anchor.product.beauty ? item.product.beauty.features.some(value => anchor.product.beauty!.features.includes(value)) : item.product.color.toLowerCase() === anchor.product.color.toLowerCase();
      const sharedTags = item.product.tags.filter(tag => anchor.product.tags.includes(tag));
      const candidate = exact ? 12 : (category ? 4 : 0) + (color ? 4 : 0) + (sharedTags.length ? 4 : 0);
      if (candidate <= score) continue;
      score = candidate;
      const matches = [category ? `the same ${item.product.category} category` : '', color ? (item.product.beauty ? 'shared product preferences' : `the same ${item.product.color} color`) : '',
        sharedTags.length ? `the ${[...sharedTags].sort().join(', ')} ${item.product.beauty ? 'routine' : 'style'}` : ''].filter(Boolean);
      reason = exact ? `You asked for more like ${anchor.product.name}.`
        : `Your feedback on ${anchor.product.name} adds ${candidate} points for ${matches.join(', ')}.`;
    }
    return { ...item, feedbackScore: score, feedbackReason: reason };
  });
}

export function rankRecommendations(customer: Customer, inventory: ProductStock[], feedback: RecommendationFeedbackSignal[] = [], styleSources?: RecommendationStyleSources): {
  recommendations: Recommendation[];
  provenance: RecommendationProvenance[];
} {
  const eligibleInventory = inventory.filter(({ product }) => !product.beauty?.launch || skincareDropAccess(customer, product).eligible);
  const ranked = applyRecommendationFeedback(eligibleInventory, feedback).map(({ product, onlineQty, storeQty, feedbackScore, feedbackReason }) => {
    const beauty = customer.beauty && product.beauty;
    const styleMatches = beauty ? customer.beauty!.routineInterests.filter(value => product.beauty!.benefits.includes(value)) : customer.preferredStyles.filter((style) => product.tags.includes(style));
    const preferenceMatches = beauty ? customer.beauty!.productPreferences.filter(value => product.beauty!.features.includes(value)) : [];
    const colorMatch = beauty ? preferenceMatches.length > 0 : customer.preferredColors.some((color) => color.toLowerCase() === product.color.toLowerCase());
    const withinBudget = product.priceCents <= customer.budgetCents;
    const budgetRatio = customer.budgetCents > 0 ? product.priceCents / customer.budgetCents : Number.POSITIVE_INFINITY;
    const components = {
      style: styleMatches.length * 7 + (beauty && product.beauty?.launch ? 15 : 0),
      color: colorMatch ? 12 : 0,
      budget: withinBudget ? 18 : Math.max(0, 6 - Math.ceil((budgetRatio - 1) * 20)),
      sale: product.isSale ? 5 : 0,
      stock: (onlineQty > 0 ? 5 : 0) + (storeQty > 0 ? 3 : -6),
      feedback: feedbackScore,
    };
    const score = Object.values(components).reduce((total, component) => total + component, 0);
    const routineLabels = styleMatches.map(value => value === 'simple-routine' ? 'simple' : value === 'cleanse' ? 'cleansing' : value.replaceAll('-', ' '));
    const routineDescription = routineLabels.includes('simple')
      ? ['simple', routineLabels.filter(value => value !== 'simple').join(' and ')].filter(Boolean).join(' ')
      : routineLabels.join(' and ') || 'everyday';
    const beautyReason = beauty ? `Selected for your ${routineDescription} routine${preferenceMatches.length ? ` and ${preferenceMatches.join(', ')} preference` : ''}. ${product.beauty?.launch ? (skincareDropAccess(customer, product).reason === 'VIP_EARLY_ACCESS' ? 'Your saved VIP benefit unlocks this new drop before public release. ' : 'This new drop is now publicly available. ') : ''}${withinBudget ? 'Within your saved budget.' : 'Above your saved budget.'} ${onlineQty > 0 ? 'Available online.' : storeQty > 0 ? 'Available from our reserve location.' : 'Currently unavailable.'}` : '';
    const reason = [beautyReason || describeFit(styleMatches, colorMatch, withinBudget, product, onlineQty, storeQty, styleSources), feedbackReason].filter(Boolean).join(' ');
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
  styleSources?: RecommendationStyleSources,
): string {
  const fit: string[] = [];
  const preferenceMatches = styleSources ? styleMatches.filter(style => styleSources.preferences.includes(style)) : styleMatches;
  const purchaseMatches = styleSources ? styleMatches.filter(style => !styleSources.preferences.includes(style) && styleSources.purchases.includes(style)) : [];
  if (preferenceMatches.length) fit.push(`matches your ${preferenceMatches.join(' and ')} style${preferenceMatches.length > 1 ? 's' : ''}`);
  if (purchaseMatches.length) fit.push(`shares ${purchaseMatches.length === 1 ? 'a style' : 'styles'} with items in your recorded purchase history (${purchaseMatches.join(', ')})`);
  if (colorMatch) fit.push(`comes in a preferred ${product.color} color`);
  if (withinBudget) fit.push('fits your budget');
  else fit.push('is above your budget');
  if (product.isSale) fit.push('is on sale');
  if (onlineQty > 0) fit.push('is available online');
  else if (storeQty > 0) fit.push(`is available at SF-STORE (${storeQty} in stock)`);
  else fit.push('is currently out of stock');
  return `Recommended because it ${fit.join(', ')}.`;
}
