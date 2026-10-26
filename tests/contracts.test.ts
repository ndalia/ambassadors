import { describe, expect, it } from 'vitest';
import { customers, products } from '../src/fixtures/demo-data';
describe('demo fixtures', () => {
 it('has three distinct customers', () => expect(new Set(customers.map(c=>c.id)).size).toBe(3));
 it('has 30 unique products', () => { expect(products).toHaveLength(30); expect(new Set(products.map(p=>p.id)).size).toBe(30) });
 it('uses integer cents for catalog prices', () => expect(products.every(p=>Number.isInteger(p.priceCents)&&p.priceCents>0)).toBe(true));
});
