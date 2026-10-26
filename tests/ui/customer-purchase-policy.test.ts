import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ProductCard } from '../../src/components/ProductCard';
import { getBudgetDisabledReason } from '../../src/lib/client/customer-purchase-policy';

it('keeps Priya’s over-budget saved offer visible but disables purchase with the budget reason', () => {
  const product = {
    id: 'blazer-red-01',
    name: 'Red Tailored Blazer',
    category: 'Blazer',
    color: 'red',
    tags: ['tailored'],
    priceCents: 13_800,
    isSale: false,
    imageHint: 'red blazer',
  };
  const reason = getBudgetDisabledReason(product.priceCents, 12_000, 'Priya Shah');
  const markup = renderToStaticMarkup(createElement(ProductCard, {
    product,
    reason: 'Saved campaign recommendation.',
    onBuy: () => undefined,
    onFindAlternative: () => undefined,
    buyDisabledReason: reason,
  }));

  expect(reason).toBe("This item costs $138.00, above Priya Shah's $120 budget.");
  expect(markup).toContain('id="product-blazer-red-01"');
  expect(markup).toContain('disabled=""');
  expect(markup).toContain('This item costs $138.00');
  expect(markup).toContain('$120 budget.');
});

it('does not block a product at or below the customer budget', () => {
  expect(getBudgetDisabledReason(12_000, 12_000, 'Priya Shah')).toBeUndefined();
});

it('blocks a stored-case retry using the current catalog price when it exceeds the customer budget', () => {
  const currentCatalogPriceCents = 13_800;

  expect(getBudgetDisabledReason(currentCatalogPriceCents, 12_000, 'Priya Shah'))
    .toBe("This item costs $138.00, above Priya Shah's $120 budget.");
});
