import type { Customer, DropAccess, Product } from '../../contracts';

/** Shared by every recommendation transport; checkout repeats this check in SQL. */
export function skincareDropAccess(customer: Customer, product: Product, now = Date.now()): DropAccess {
  const launch = product.beauty?.launch;
  if (!launch) throw new Error('A launch product is required.');
  const opensAt = Date.parse(launch.earlyAccessAt);
  const publicAt = Date.parse(launch.publicReleaseAt);
  const validWindow = Number.isFinite(opensAt) && Number.isFinite(publicAt) && publicAt > opensAt;
  const vipEligible = customer.beauty?.vipEarlyAccess === true;
  const reason: DropAccess['reason'] = !validWindow || now < opensAt ? 'WINDOW_NOT_OPEN'
    : now >= publicAt ? 'PUBLIC_RELEASE' : vipEligible ? 'VIP_EARLY_ACCESS' : 'NOT_RELEASED';
  return { campaignId: launch.campaignId, productId: product.id, opensAt: launch.earlyAccessAt,
    publicReleaseAt: launch.publicReleaseAt, vipEligible,
    eligible: validWindow && customer.consented && (reason === 'PUBLIC_RELEASE' || reason === 'VIP_EARLY_ACCESS'),
    reason, checkedAt: new Date(now).toISOString() };
}
