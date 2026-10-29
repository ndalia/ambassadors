import type { Customer, CustomerContextView } from '../../contracts';
import type { ProductStock } from '../repositories/reads';

export function applyPurchaseSignals(customer: Customer, history: CustomerContextView['purchaseHistory'], inventory: ProductStock[]) {
  const purchased = new Set(history.map(item => item.productId));
  const previousProducts = inventory.filter(item => purchased.has(item.product.id)).map(item => item.product);
  return {
    customer: { ...customer, preferredStyles: [...new Set([...customer.preferredStyles, ...previousProducts.flatMap(item => item.tags)])] },
    inventory: inventory.filter(item => !purchased.has(item.product.id)),
  };
}
