import { describe, expect, it } from 'vitest';
import { garmentShape, productSwatch } from '../../src/lib/client/product-visual';

describe('product thumbnails', () => {
  it('maps catalog colors and categories to distinct visuals', () => {
    expect(productSwatch('navy')).not.toEqual(productSwatch('cream'));
    expect(productSwatch(' Burgundy ')).toEqual(productSwatch('burgundy'));
    expect(garmentShape('Dresses')).toBe('dress');
    expect(garmentShape('Denim')).toBe('bottom');
    expect(garmentShape('Outerwear')).toBe('outer');
  });

  it('falls back safely for values the catalog has not defined', () => {
    expect(productSwatch('ultraviolet')).toEqual(['#809c8b', '#31524f']);
    expect(productSwatch('')).toEqual(['#809c8b', '#31524f']);
    expect(garmentShape('Accessories')).toBe('top');
  });
});
