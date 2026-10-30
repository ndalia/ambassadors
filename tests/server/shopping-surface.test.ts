import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/server/errors';
import { A2UI_CATALOG, A2UI_VERSION } from '../../src/server/protocols/a2ui/task-surface';
import { buildShoppingSurface, validateShoppingAction, type ShoppingSurfaceInput } from '../../src/server/protocols/a2ui/shopping-surface';

const taskId = '11111111-1111-4111-8111-111111111111';
const products = [
  { productId: 'denim-01', productName: 'Wide Leg Denim', priceCents: 8900, rationale: 'Matches your relaxed style.' },
  { productId: 'knit-02', productName: 'Soft Knit', priceCents: 9900, rationale: 'The color fits your preferences.' },
  { productId: 'jacket-03', productName: 'Canvas Jacket', priceCents: 12_000, rationale: 'Adds a versatile layer.' },
];
const input: ShoppingSurfaceInput = {
  taskId, expectedVersion: 4, message: 'Hi Maya, these picks fit your style.', products, hasMore: true,
};

function action(name: 'explain_product' | 'choose_product' | 'more_options', productId: string, sourceComponentId: string, expectedVersion = 4) {
  return {
    idempotencyKey: 'shopping-action-0001',
    message: { version: A2UI_VERSION, action: { name, surfaceId: `shopping-${taskId}-v${expectedVersion}`,
      sourceComponentId, timestamp: new Date('2026-10-28T12:00:00.000Z').toISOString(),
      context: { taskId, expectedVersion, productId } } },
  };
}

describe('shopping A2UI surface', () => {
  it('builds only canonical Text/Column/Button cards with per-product actions and a More options cursor', () => {
    const [created, updated] = buildShoppingSurface(input);
    expect(created).toEqual({ version: A2UI_VERSION, createSurface: {
      surfaceId: `shopping-${taskId}-v4`, catalogId: A2UI_CATALOG, sendDataModel: false,
    } });
    expect(updated.updateComponents.components.every(component => ['Text', 'Column', 'Button'].includes(component.component))).toBe(true);
    const buttons = updated.updateComponents.components.filter(component => component.component === 'Button');
    expect(buttons).toHaveLength(7);
    expect(buttons.filter(button => button.component === 'Button').map(button => button.action.event.name)).toEqual([
      'explain_product', 'choose_product', 'explain_product', 'choose_product',
      'explain_product', 'choose_product', 'more_options',
    ]);
    expect(buttons.at(-1)).toMatchObject({ id: 'more-options', action: { event: { name: 'more_options', context: { productId: 'jacket-03', expectedVersion: 4 } } } });
    expect(JSON.stringify(updated)).not.toContain('"Image"');
  });

  it('validates a product-bound action and rejects a caller-selected product outside the cards', () => {
    expect(validateShoppingAction(action('choose_product', 'knit-02', 'choose-1'), input).message.action.context)
      .toEqual({ taskId, expectedVersion: 4, productId: 'knit-02' });
    expect(() => validateShoppingAction(action('choose_product', 'other-product', 'choose-1'), input))
      .toThrowError(AppError);
  });

  it('rejects stale task versions and invalid More options cursors', () => {
    expect(() => validateShoppingAction(action('explain_product', 'denim-01', 'explain-0', 3), input))
      .toThrowError(AppError);
    const noMore = { ...input, hasMore: false };
    expect(() => validateShoppingAction(action('more_options', 'jacket-03', 'more-options'), noMore))
      .toThrowError(AppError);
    expect(validateShoppingAction(action('more_options', 'jacket-03', 'more-options'), input).message.action.name)
      .toBe('more_options');
  });

  it('rejects malformed card inputs before producing any wire actions', () => {
    expect(() => buildShoppingSurface({ ...input, products: [{ ...products[0], productId: '' }] })).toThrowError(AppError);
    expect(() => buildShoppingSurface({ ...input, products: [products[0], products[0]] })).toThrowError(AppError);
  });
  it('binds feedback buttons to the displayed revision within the surface bounds', () => {
    const current = { ...input, feedbackRevision: 7 };
    const components = buildShoppingSurface(current)[1].updateComponents.components;
    expect(components.length).toBeLessThanOrEqual(48);
    const root = components.find(item => item.id === 'root');
    expect(root?.component === 'Column' && root.children.length).toBeLessThanOrEqual(28);
    const vote = { idempotencyKey: 'shopping-feedback-001', message: { version: A2UI_VERSION, action: {
      name: 'feedback_clear', surfaceId: `shopping-${taskId}-v4`, sourceComponentId: 'feedback-clear-0', timestamp: '2026-10-28T12:00:00.000Z',
      context: { taskId, expectedVersion: 4, productId: 'denim-01', expectedFeedbackRevision: 7 },
    } } };
    expect(validateShoppingAction(vote, current).message.action.name).toBe('feedback_clear');
    expect(() => validateShoppingAction({ ...vote, message: { ...vote.message, action: { ...vote.message.action, context: { ...vote.message.action.context, expectedFeedbackRevision: 8 } } } }, current)).toThrowError(AppError);
  });

  it.each([1, 2, 3])('adds one Telegram pause control on the first of %s visible cards within component bounds', count => {
    const current = { ...input, products: products.slice(0, count), hasMore: count === 3, feedbackRevision: 7, pauseRecommendations: true };
    const components = buildShoppingSurface(current)[1].updateComponents.components;
    const pauses = components.filter(component => component.component === 'Button' && component.action.event.name === 'pause_recommendations');
    expect(pauses).toEqual([expect.objectContaining({ id: 'pause-recommendations-0', action: { event: {
      name: 'pause_recommendations', context: { taskId, expectedVersion: 4, productId: 'denim-01' },
    } } })]);
    expect(components.length).toBeLessThanOrEqual(48);
    expect(components.find(component => component.id === 'pause-recommendations-0-label')).toMatchObject({ text: 'Pause recommendations' });
  });

  it('rejects a pause-plus-More single-card layout and never accepts pause through generic web actions', () => {
    expect(() => buildShoppingSurface({ ...input, products: [products[0]], pauseRecommendations: true })).toThrowError(AppError);
    const pause = action('explain_product', 'denim-01', 'pause-recommendations-0');
    const value = { ...pause, message: { ...pause.message, action: { ...pause.message.action, name: 'pause_recommendations' } } };
    const current = { ...input, pauseRecommendations: true };
    expect(() => validateShoppingAction(value, current)).toThrowError(AppError);
  });
  it('replaces only the first refresh slot with a dedicated request independent of Pause', () => {
    const current = { ...input, feedbackRevision: 7, freshRecommendations: true, pauseRecommendations: false };
    const components = buildShoppingSurface(current)[1].updateComponents.components;
    const buttons = components.filter(component => component.component === 'Button');
    expect(buttons.filter(button => button.action.event.name === 'request_fresh_recommendations')).toEqual([
      expect.objectContaining({ id: 'fresh-recommendations-0', action: { event: { name: 'request_fresh_recommendations',
        context: { taskId, expectedVersion: 4, productId: 'denim-01' } } } }),
    ]);
    expect(buttons.some(button => button.id === 'feedback-refresh-0')).toBe(false);
    expect(buttons.filter(button => button.action.event.name === 'show_updated_picks')).toHaveLength(2);
    expect(buttons.some(button => button.action.event.name === 'pause_recommendations')).toBe(false);
    const value = action('explain_product', 'denim-01', 'fresh-recommendations-0');
    expect(() => validateShoppingAction({ ...value, message: { ...value.message, action: { ...value.message.action, name: 'request_fresh_recommendations' } } }, current)).toThrowError(AppError);
    expect(buildShoppingSurface({ ...current, pauseRecommendations: true })[1].updateComponents.components.length).toBeLessThanOrEqual(48);
  });
});
