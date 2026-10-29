import { pathToFileURL } from 'node:url';
import { customers, products } from '../src/fixtures/demo-data.ts';
import { applyPurchaseSignals } from '../src/server/domain/purchase-signals.ts';
import { rankRecommendations } from '../src/server/domain/recommendation-ranking.ts';
import {
  recommendationCounterfactuals,
  recommendationEvaluationCases,
  recommendationFeedbackEvaluationCases,
} from '../src/fixtures/recommendation-evaluations.ts';

const DEFAULT_STOCK = { onlineQty: 12, storeQty: 5 };
const MINIMUM_TOP3_HIT_RATE = 0.8;
const MINIMUM_COVERAGE = 0.8;
function prepareCase(evaluationCase, { customers, products }) {
  const sourceCustomer = customers.find(customer => customer.id === evaluationCase.customerId);
  if (!sourceCustomer) throw new Error(`Unknown customer ${evaluationCase.customerId}`);
  const productById = new Map(products.map(product => [product.id, product]));
  const inventory = evaluationCase.inventoryProductIds.map(productId => {
    const product = productById.get(productId);
    if (!product) throw new Error(`Unknown product ${productId}`);
    return { product, ...(evaluationCase.stockOverrides?.[productId] ?? DEFAULT_STOCK) };
  });
  const customer = {
    ...sourceCustomer,
    ...(evaluationCase.budgetCents === undefined ? {} : { budgetCents: evaluationCase.budgetCents }),
    ...(evaluationCase.preferredStyles === undefined ? {} : { preferredStyles: evaluationCase.preferredStyles }),
    ...(evaluationCase.preferredColors === undefined ? {} : { preferredColors: evaluationCase.preferredColors }),
  };
  const history = (evaluationCase.purchasedProductIds ?? []).map(productId => {
    const product = productById.get(productId);
    if (!product) throw new Error(`Unknown purchased product ${productId}`);
    return {
      orderId: `evaluation-${productId}`,
      productId,
      productName: product.name,
      totalCents: product.priceCents,
      purchasedAt: '2026-01-01T00:00:00.000Z',
    };
  });
  const signals = applyPurchaseSignals(customer, history, inventory);
  const eligibleInventory = signals.inventory.filter(item =>
    item.product.priceCents <= signals.customer.budgetCents && (item.onlineQty > 0 || item.storeQty > 0));
  return { customer: signals.customer, inventory, eligibleInventory, purchased: new Set(history.map(item => item.productId)), styleSources: signals.styleSources };
}

export function evaluateRecommendationCase(evaluationCase, data, recommendationsOverride) {
  const prepared = prepareCase(evaluationCase, data);
  const ranked = rankRecommendations(prepared.customer, prepared.eligibleInventory, [], prepared.styleSources);
  const recommendations = recommendationsOverride ?? ranked.recommendations;
  const rawById = new Map(prepared.inventory.map(item => [item.product.id, item]));
  const violations = [];
  const seen = new Set();

  for (const recommendation of recommendations) {
    if (seen.has(recommendation.productId)) violations.push(`duplicate recommendation ${recommendation.productId}`);
    seen.add(recommendation.productId);
    const item = rawById.get(recommendation.productId);
    if (!item) {
      violations.push(`unknown product ${recommendation.productId}`);
      continue;
    }
    if (item.product.priceCents > prepared.customer.budgetCents) violations.push(`over budget ${recommendation.productId}`);
    if (item.onlineQty + item.storeQty <= 0) violations.push(`unavailable ${recommendation.productId}`);
    if (prepared.purchased.has(recommendation.productId)) violations.push(`already purchased ${recommendation.productId}`);
  }

  for (const productId of evaluationCase.expectedExcludedProductIds ?? []) {
    if (prepared.eligibleInventory.some(item => item.product.id === productId)) {
      violations.push(`expected excluded product remains eligible ${productId}`);
    }
  }
  for (const style of evaluationCase.expectedAffinityStyles ?? []) {
    if (!prepared.customer.preferredStyles.includes(style)) violations.push(`missing purchase affinity ${style}`);
  }

  const top3 = recommendations.slice(0, 3).map(recommendation => recommendation.productId);
  const top10 = recommendations.slice(0, 10).map(recommendation => recommendation.productId);
  const top3Set = new Set(top3);
  const top10Set = new Set(top10);
  const top3Hits = evaluationCase.relevantProductIds.filter(productId => top3Set.has(productId)).length;
  const covered = evaluationCase.relevantProductIds.filter(productId => top10Set.has(productId)).length;
  const coverage = evaluationCase.relevantProductIds.length ? covered / evaluationCase.relevantProductIds.length : 1;
  if (top3Hits < evaluationCase.minimumTop3Hits) violations.push(`top-3 relevance ${top3Hits}/${evaluationCase.minimumTop3Hits}`);
  if (coverage < evaluationCase.minimumCoverage) violations.push(`coverage ${(coverage * 100).toFixed(0)}%`);

  return {
    id: evaluationCase.id,
    label: evaluationCase.label,
    passed: violations.length === 0,
    top3,
    top3Hits,
    coverage,
    recommendations,
    eligibleProductIds: prepared.eligibleInventory.map(item => item.product.id),
    violations,
  };
}

function evaluateCounterfactual(counterfactual, baseCase, data) {
  const base = prepareCase(baseCase, data);
  const changed = prepareCase({
    ...baseCase,
    budgetCents: counterfactual.budgetCents ?? baseCase.budgetCents,
    stockOverrides: { ...baseCase.stockOverrides, ...counterfactual.stockOverrides },
  }, data);
  const before = new Set(base.eligibleInventory.map(item => item.product.id));
  const after = new Set(changed.eligibleInventory.map(item => item.product.id));
  const removed = [...before].filter(productId => !after.has(productId));
  const violations = counterfactual.expectedRemovedProductIds.flatMap(productId => {
    if (!before.has(productId)) return [`counterfactual expected removal was not present ${productId}`];
    return after.has(productId) ? [`counterfactual did not remove ${productId}`] : [];
  });
  return { id: counterfactual.id, label: counterfactual.label, passed: violations.length === 0, removed, violations };
}

export function evaluateRecommendationFeedbackCase(evaluationCase, data) {
  const productById = new Map(data.products.map(product => [product.id, product]));
  const prepared = prepareCase({
    ...evaluationCase, preferredStyles: [], preferredColors: [],
  }, data);
  const feedback = evaluationCase.feedback.map(vote => {
    const product = productById.get(vote.productId);
    if (!product) throw new Error(`Unknown feedback product ${vote.productId}`);
    return { product, value: vote.value };
  });
  const ranked = rankRecommendations(prepared.customer, prepared.eligibleInventory, feedback, prepared.styleSources);
  const rankedProductIds = ranked.recommendations.map(item => item.productId);
  const feedbackPoints = Object.fromEntries(ranked.provenance.map(item => [item.productId, item.scoreComponents.feedback]));
  const violations = [];
  for (const productId of evaluationCase.expectedExcludedProductIds) {
    if (rankedProductIds.includes(productId)) violations.push(`feedback restored an excluded product ${productId}`);
  }
  for (const [productId, expected] of Object.entries(evaluationCase.expectedFeedbackPoints)) {
    if (feedbackPoints[productId] !== expected) violations.push(`feedback points ${productId}: expected ${expected}, received ${feedbackPoints[productId]}`);
  }
  if (evaluationCase.expectedFirstProductId && rankedProductIds[0] !== evaluationCase.expectedFirstProductId) violations.push(`expected first product ${evaluationCase.expectedFirstProductId}`);
  for (const points of Object.values(feedbackPoints)) {
    if (!Number.isInteger(points) || points < 0 || points > 12) violations.push('feedback contribution is outside 0..12');
  }
  return { id: evaluationCase.id, label: evaluationCase.label, passed: violations.length === 0, rankedProductIds, feedbackPoints, violations };
}

export function runRecommendationEvaluation(
  data,
  cases,
  counterfactuals,
) {
  const evaluationCases = cases ?? recommendationEvaluationCases;
  const evaluationCounterfactuals = counterfactuals ?? recommendationCounterfactuals;
  const caseResults = evaluationCases.map(evaluationCase => evaluateRecommendationCase(evaluationCase, data));
  const feedbackResults = recommendationFeedbackEvaluationCases.map(evaluationCase => evaluateRecommendationFeedbackCase(evaluationCase, data));
  const byId = new Map(evaluationCases.map(evaluationCase => [evaluationCase.id, evaluationCase]));
  const counterfactualResults = evaluationCounterfactuals.map(counterfactual => {
    const baseCase = byId.get(counterfactual.baseCaseId);
    if (!baseCase) return { id: counterfactual.id, label: counterfactual.label, passed: false, removed: [], violations: [`unknown base case ${counterfactual.baseCaseId}`] };
    return evaluateCounterfactual(counterfactual, baseCase, data);
  });
  const totalRelevant = evaluationCases.reduce((sum, evaluationCase) => sum + evaluationCase.relevantProductIds.length, 0);
  const totalCovered = caseResults.reduce((sum, result) => sum + Math.round(result.coverage * (evaluationCases.find(item => item.id === result.id)?.relevantProductIds.length ?? 0)), 0);
  const top3HitRate = caseResults.length ? caseResults.filter(result => result.top3Hits > 0).length / caseResults.length : 0;
  const coverage = totalRelevant ? totalCovered / totalRelevant : 1;
  const failures = [
    ...caseResults.filter(result => !result.passed).map(result => `${result.id}: ${result.violations.join(', ')}`),
    ...counterfactualResults.filter(result => !result.passed).map(result => `${result.id}: ${result.violations.join(', ')}`),
    ...feedbackResults.filter(result => !result.passed).map(result => `${result.id}: ${result.violations.join(', ')}`),
  ];
  if (top3HitRate < MINIMUM_TOP3_HIT_RATE) failures.push(`aggregate top-3 hit rate ${(top3HitRate * 100).toFixed(0)}%`);
  if (coverage < MINIMUM_COVERAGE) failures.push(`aggregate coverage ${(coverage * 100).toFixed(0)}%`);
  return {
    passed: failures.length === 0,
    scope: 'illustrative_demo_fixture_not_customer_metrics',
    summary: { cases: caseResults.length, counterfactuals: evaluationCounterfactuals.length, feedbackCases: feedbackResults.length, top3HitRate, coverage },
    cases: caseResults,
    counterfactuals: counterfactualResults,
    feedback: feedbackResults,
    failures,
  };
}

async function main() {
  const report = runRecommendationEvaluation({ customers, products });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report));
  else {
    const status = report.passed ? 'PASS' : 'FAIL';
    console.log(`Offline recommendation fixture benchmark (not customer metrics): ${status}`);
    console.log(`Cases ${report.summary.cases}; counterfactuals ${report.summary.counterfactuals}; feedback checks ${report.summary.feedbackCases}; top3 hit ${(report.summary.top3HitRate * 100).toFixed(0)}%; coverage ${(report.summary.coverage * 100).toFixed(0)}%`);
    for (const result of [...report.cases, ...report.counterfactuals, ...report.feedback]) console.log(`${result.passed ? '✓' : '✗'} ${result.id}${result.violations.length ? ` — ${result.violations.join('; ')}` : ''}`);
  }
  process.exitCode = report.passed ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
