import { describe, expect, it } from 'vitest';
import { customers, products } from '../../src/fixtures/demo-data';
import {
  recommendationCounterfactuals,
  recommendationEvaluationCases,
} from '../../src/fixtures/recommendation-evaluations';
import {
  evaluateRecommendationCase,
  runRecommendationEvaluation,
} from '../../scripts/evaluate-recommendations.mjs';

const data = { customers, products };

describe('offline recommendation evaluation', () => {
  it('passes the hand-authored demo benchmark and counterfactual checks', async () => {
    const report = await runRecommendationEvaluation(data);

    expect(report.passed).toBe(true);
    expect(report.summary.top3HitRate).toBeGreaterThanOrEqual(0.8);
    expect(report.summary.coverage).toBeGreaterThanOrEqual(0.8);
    expect(report.cases).toHaveLength(recommendationEvaluationCases.length);
    expect(report.counterfactuals).toHaveLength(recommendationCounterfactuals.length);
    expect(report.counterfactuals.find((result: { id: string; removed: string[] }) => result.id === 'maya-budget-tightens')?.removed)
      .toEqual(expect.arrayContaining(['denim-wide-01', 'trench-cream-01']));
    expect(report.counterfactuals.find((result: { id: string; removed: string[] }) => result.id === 'maya-stock-depletes')?.removed)
      .toEqual(expect.arrayContaining(['denim-wide-01', 'cardigan-cream-01']));
  });

  it('detects an intentionally over-budget recommendation', async () => {
    const tightBudget = recommendationEvaluationCases.find(item => item.id === 'maya-tight-budget');
    expect(tightBudget).toBeDefined();
    const result = await evaluateRecommendationCase(tightBudget!, data, [
      { productId: 'denim-wide-01', score: 999, reason: 'intentionally invalid' },
    ]);

    expect(result.passed).toBe(false);
    expect(result.violations).toContain('over budget denim-wide-01');
  });

  it('detects purchased and unavailable products in an overridden ranking', async () => {
    const purchaseCase = recommendationEvaluationCases.find(item => item.id === 'maya-purchase-affinity');
    const stockCase = recommendationEvaluationCases.find(item => item.id === 'maya-unavailable-inventory');
    expect(purchaseCase).toBeDefined();
    expect(stockCase).toBeDefined();

    const purchased = await evaluateRecommendationCase(purchaseCase!, data, [
      { productId: 'denim-wide-01', score: 999, reason: 'intentionally invalid' },
    ]);
    const unavailable = await evaluateRecommendationCase(stockCase!, data, [
      { productId: 'denim-wide-01', score: 999, reason: 'intentionally invalid' },
    ]);

    expect(purchased.violations).toContain('already purchased denim-wide-01');
    expect(unavailable.violations).toContain('unavailable denim-wide-01');
  });

  it('rejects a counterfactual removal that is absent from the base inventory', () => {
    const report = runRecommendationEvaluation(data, undefined, [{
      id: 'invalid-counterfactual',
      label: 'invalid counterfactual',
      baseCaseId: 'maya-style-color',
      expectedRemovedProductIds: ['tank-cream-01'],
    }]);

    expect(report.passed).toBe(false);
    expect(report.counterfactuals[0].violations).toContain(
      'counterfactual expected removal was not present tank-cream-01',
    );
  });
});
