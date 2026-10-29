export type StockOverride = { onlineQty: number; storeQty: number };

export type RecommendationEvaluationCase = {
  id: string;
  label: string;
  customerId: 'maya' | 'jordan' | 'priya';
  inventoryProductIds: string[];
  relevantProductIds: string[];
  minimumTop3Hits: number;
  minimumCoverage: number;
  budgetCents?: number;
  preferredStyles?: string[];
  preferredColors?: string[];
  purchasedProductIds?: string[];
  stockOverrides?: Record<string, StockOverride>;
  expectedExcludedProductIds?: string[];
  expectedAffinityStyles?: string[];
};

export type RecommendationCounterfactual = {
  id: string;
  label: string;
  baseCaseId: string;
  budgetCents?: number;
  stockOverrides?: Record<string, StockOverride>;
  expectedRemovedProductIds: string[];
};

export type RecommendationFeedbackEvaluationCase = {
  id: string;
  label: string;
  customerId: 'maya' | 'jordan' | 'priya';
  inventoryProductIds: string[];
  feedback: { productId: string; value: 'more_like_this' | 'not_for_me' }[];
  budgetCents?: number;
  purchasedProductIds?: string[];
  expectedExcludedProductIds: string[];
  expectedFeedbackPoints: Record<string, number>;
  expectedFirstProductId?: string;
};

/**
 * Hand-authored demo checks. Relevant IDs are evaluation labels, not observed
 * customer conversion data or a claim about real Northline customers.
 */
export const recommendationEvaluationCases: RecommendationEvaluationCase[] = [
  {
    id: 'maya-style-color',
    label: 'Maya style and neutral-color fit',
    customerId: 'maya',
    inventoryProductIds: ['denim-wide-01', 'cardigan-cream-01', 'trench-cream-01', 'tee-black-01', 'shirt-navy-01'],
    relevantProductIds: ['denim-wide-01', 'cardigan-cream-01', 'trench-cream-01'],
    minimumTop3Hits: 3,
    minimumCoverage: 1,
  },
  {
    id: 'jordan-style-color',
    label: 'Jordan technical relaxed basics',
    customerId: 'jordan',
    inventoryProductIds: ['overshirt-olive-01', 'pant-olive-01', 'hoodie-charcoal-01', 'shell-charcoal-01'],
    relevantProductIds: ['overshirt-olive-01', 'pant-olive-01', 'hoodie-charcoal-01'],
    minimumTop3Hits: 3,
    minimumCoverage: 1,
  },
  {
    id: 'priya-style-color',
    label: 'Priya bold-color dress fit',
    customerId: 'priya',
    inventoryProductIds: ['dress-burgundy-01', 'dress-forest-01', 'blazer-red-01', 'skirt-burgundy-01', 'knit-red-01'],
    relevantProductIds: ['dress-burgundy-01', 'dress-forest-01', 'skirt-burgundy-01'],
    minimumTop3Hits: 3,
    minimumCoverage: 1,
    expectedExcludedProductIds: ['blazer-red-01'],
  },
  {
    id: 'maya-tight-budget',
    label: 'Maya tight budget',
    customerId: 'maya',
    inventoryProductIds: ['denim-wide-01', 'cardigan-cream-01', 'trench-cream-01', 'tee-black-01', 'shirt-navy-01'],
    relevantProductIds: ['cardigan-cream-01', 'tee-black-01', 'shirt-navy-01'],
    minimumTop3Hits: 3,
    minimumCoverage: 1,
    budgetCents: 7000,
    expectedExcludedProductIds: ['denim-wide-01', 'trench-cream-01'],
  },
  {
    id: 'maya-unavailable-inventory',
    label: 'Maya unavailable inventory',
    customerId: 'maya',
    inventoryProductIds: ['denim-wide-01', 'cardigan-cream-01', 'tee-black-01', 'shirt-navy-01'],
    relevantProductIds: ['tee-black-01', 'shirt-navy-01'],
    minimumTop3Hits: 2,
    minimumCoverage: 1,
    stockOverrides: {
      'denim-wide-01': { onlineQty: 0, storeQty: 0 },
      'cardigan-cream-01': { onlineQty: 0, storeQty: 0 },
      'tee-black-01': { onlineQty: 4, storeQty: 0 },
      'shirt-navy-01': { onlineQty: 0, storeQty: 2 },
    },
    expectedExcludedProductIds: ['denim-wide-01', 'cardigan-cream-01'],
  },
  {
    id: 'maya-purchase-affinity',
    label: 'Maya purchase affinity with purchased-item exclusion',
    customerId: 'maya',
    inventoryProductIds: ['denim-wide-01', 'cardigan-cream-01', 'trench-cream-01', 'tee-black-01'],
    relevantProductIds: ['cardigan-cream-01', 'trench-cream-01', 'tee-black-01'],
    minimumTop3Hits: 3,
    minimumCoverage: 1,
    preferredStyles: [],
    preferredColors: ['cream'],
    purchasedProductIds: ['denim-wide-01'],
    expectedExcludedProductIds: ['denim-wide-01'],
    expectedAffinityStyles: ['wide-leg', 'classic', 'minimal'],
  },
];

export const recommendationCounterfactuals: RecommendationCounterfactual[] = [
  {
    id: 'maya-budget-tightens',
    label: 'Budget change removes expensive Maya options',
    baseCaseId: 'maya-style-color',
    budgetCents: 7000,
    expectedRemovedProductIds: ['denim-wide-01', 'trench-cream-01'],
  },
  {
    id: 'maya-stock-depletes',
    label: 'Stock change removes unavailable Maya options',
    baseCaseId: 'maya-style-color',
    stockOverrides: {
      'denim-wide-01': { onlineQty: 0, storeQty: 0 },
      'cardigan-cream-01': { onlineQty: 0, storeQty: 0 },
    },
    expectedRemovedProductIds: ['denim-wide-01', 'cardigan-cream-01'],
  },
];

/** Controlled feedback checks with no style/color preferences; not merchant outcome metrics. */
export const recommendationFeedbackEvaluationCases: RecommendationFeedbackEvaluationCase[] = [
  {
    id: 'feedback-baseline', label: 'No feedback preserves the baseline', customerId: 'maya',
    inventoryProductIds: ['cardigan-cream-01', 'hoodie-charcoal-01', 'tee-black-01', 'shirt-navy-01'], feedback: [],
    expectedExcludedProductIds: [], expectedFeedbackPoints: { 'cardigan-cream-01': 0, 'hoodie-charcoal-01': 0, 'tee-black-01': 0, 'shirt-navy-01': 0 },
    expectedFirstProductId: 'cardigan-cream-01',
  },
  {
    id: 'feedback-positive', label: 'An explicit like changes ranking and explains similarity', customerId: 'maya',
    inventoryProductIds: ['cardigan-cream-01', 'hoodie-charcoal-01', 'tee-black-01', 'shirt-navy-01'],
    feedback: [{ productId: 'hoodie-charcoal-01', value: 'more_like_this' }],
    expectedExcludedProductIds: [], expectedFeedbackPoints: { 'hoodie-charcoal-01': 12, 'cardigan-cream-01': 4, 'tee-black-01': 4, 'shirt-navy-01': 0 },
    expectedFirstProductId: 'hoodie-charcoal-01',
  },
  {
    id: 'feedback-negative-exact', label: 'Not for me hides only the exact item', customerId: 'maya',
    inventoryProductIds: ['cardigan-cream-01', 'hoodie-charcoal-01', 'tee-black-01', 'shirt-navy-01'],
    feedback: [{ productId: 'hoodie-charcoal-01', value: 'not_for_me' }],
    expectedExcludedProductIds: ['hoodie-charcoal-01'], expectedFeedbackPoints: { 'cardigan-cream-01': 0, 'tee-black-01': 0, 'shirt-navy-01': 0 },
    expectedFirstProductId: 'cardigan-cream-01',
  },
  {
    id: 'feedback-bounded-anchors', label: 'Multiple likes use a maximum rather than accumulating points', customerId: 'maya',
    inventoryProductIds: ['cardigan-cream-01', 'hoodie-charcoal-01', 'tee-black-01', 'shirt-navy-01'],
    feedback: [{ productId: 'hoodie-charcoal-01', value: 'more_like_this' }, { productId: 'cardigan-cream-01', value: 'more_like_this' }, { productId: 'shirt-navy-01', value: 'more_like_this' }],
    expectedExcludedProductIds: [], expectedFeedbackPoints: { 'cardigan-cream-01': 12, 'hoodie-charcoal-01': 12, 'tee-black-01': 4, 'shirt-navy-01': 12 },
    expectedFirstProductId: 'cardigan-cream-01',
  },
  {
    id: 'feedback-budget-preserved', label: 'Feedback never restores an over-budget candidate', customerId: 'maya', budgetCents: 7000,
    inventoryProductIds: ['cardigan-cream-01', 'hoodie-charcoal-01', 'tee-black-01', 'shirt-navy-01'],
    feedback: [{ productId: 'hoodie-charcoal-01', value: 'more_like_this' }],
    expectedExcludedProductIds: ['hoodie-charcoal-01'], expectedFeedbackPoints: { 'cardigan-cream-01': 4, 'tee-black-01': 4, 'shirt-navy-01': 0 },
    expectedFirstProductId: 'cardigan-cream-01',
  },
  {
    id: 'feedback-purchase-preserved', label: 'A liked purchased anchor remains excluded', customerId: 'maya',
    inventoryProductIds: ['cardigan-cream-01', 'hoodie-charcoal-01', 'tee-black-01', 'shirt-navy-01'], purchasedProductIds: ['hoodie-charcoal-01'],
    feedback: [{ productId: 'hoodie-charcoal-01', value: 'more_like_this' }],
    expectedExcludedProductIds: ['hoodie-charcoal-01'], expectedFeedbackPoints: { 'cardigan-cream-01': 4, 'tee-black-01': 4, 'shirt-navy-01': 0 },
  },
];
