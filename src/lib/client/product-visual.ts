/** Presentation-only product thumbnails derived from catalog color and category. No images are fetched. */

const swatches: Record<string, [string, string]> = {
  navy: ['#2b4468', '#14223a'],
  cream: ['#e9dfcc', '#b9a98c'],
  black: ['#3a3f45', '#15181c'],
  olive: ['#7d8558', '#454a2c'],
  charcoal: ['#5b6168', '#2c3035'],
  burgundy: ['#7c2f42', '#42141f'],
  red: ['#b4473f', '#6d211c'],
  forest: ['#2f5e48', '#173226'],
};
const fallback: [string, string] = ['#809c8b', '#31524f'];

export type GarmentShape = 'top' | 'dress' | 'bottom' | 'outer' | 'skirt';

const shapes: Record<string, GarmentShape> = {
  outerwear: 'outer',
  knitwear: 'top',
  basics: 'top',
  shirts: 'top',
  tops: 'top',
  dresses: 'dress',
  denim: 'bottom',
  pants: 'bottom',
  shorts: 'bottom',
  skirts: 'skirt',
};

export function productSwatch(color: string): [string, string] {
  return swatches[color.trim().toLowerCase()] ?? fallback;
}

export function garmentShape(category: string): GarmentShape {
  return shapes[category.trim().toLowerCase()] ?? 'top';
}
