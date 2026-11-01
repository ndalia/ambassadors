import { hostedPilotEnabled, operationalRuntimeEnabled } from './runtime';
import type { SkincareContext, SkincareOverview } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { getCatalog, getCustomers, getCustomer } from './repositories/reads';
import { skincareDropAccess } from './domain/skincare';
import { getCustomerContext } from './agents/customer-context';

function requireScenarioRuntime() {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'The skincare scenario requires the configured workspace.');
  }
}
function authorize(principal: Principal, customerId?: string) {
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager', 'customer'].includes(principal.role)
    || (principal.role === 'customer' && (!customerId || principal.customerId !== customerId))) {
    throw new AppError('UNAUTHORIZED', 'This scenario is outside your customer session.');
  }
}
export async function getSkincareContext(principal: Principal, customerId?: string): Promise<SkincareContext> {
  requireScenarioRuntime();
  const selected = customerId || principal.customerId;
  authorize(principal, selected);
  const inactive: SkincareContext = { active: false, brand: null, campaign: null, customerId: selected ?? null, access: null };
  // Hosted storefronts derive the launch from canonical business data, not a local launcher flag.
  const hosted = hostedPilotEnabled();
  if (!hosted && process.env.AMBASSADORS_DEMO_SCENARIO !== 'skincare') return inactive;
  const products = await getCatalog();
  const product = products.find(item => item.beauty?.launch);
  if (!product?.beauty?.launch && hosted) return inactive;
  if (!product?.beauty?.launch) throw new AppError('NOT_CONFIGURED', 'The skincare launch has not been seeded.');
  const launch = product.beauty.launch;
  const customer = selected ? await getCustomer(selected) : null;
  if (selected && !customer) throw new AppError('NOT_FOUND', 'Customer not found.');
  return { active: true, brand: { name: 'Dew Edit', fictional: true }, customerId: selected ?? null,
    campaign: { id: launch.campaignId, title: 'The Dew Drop', productId: product.id,
      earlyAccessAt: launch.earlyAccessAt, publicReleaseAt: launch.publicReleaseAt },
    access: customer ? skincareDropAccess(customer, product) : null };
}
export async function getSkincareOverview(principal: Principal): Promise<SkincareOverview> {
  requireScenarioRuntime(); authorize(principal);
  if (!['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  if (!hostedPilotEnabled() && process.env.AMBASSADORS_DEMO_SCENARIO !== 'skincare') throw new AppError('NOT_CONFIGURED', 'Select the skincare demo scenario.');
  const context = await getSkincareContext(principal);
  if (!context.campaign) throw new AppError('NOT_CONFIGURED', 'The skincare launch has not been seeded.');
  const saved = await rpc<Pick<SkincareOverview, 'outcomes' | 'scenarioStartedAt'>>('ambassadors_skincare_state', { p_org: ORG_ID, p_actor: principal.actorId });
  const customers = await getCustomers();
  const product = (await getCatalog()).find(item => item.id === context.campaign!.productId)!;
  const asOf = new Date().toISOString();
  const previews = await Promise.all(customers.filter(customer => customer.beauty).map(async customer => ({
    customer, access: skincareDropAccess(customer, product, Date.parse(asOf)),
    recommendations: (await getCustomerContext(principal, customer.id)).recommendations.slice(0, 3).map(({ product, score, reason }) => ({ product, score, reason })),
  })));
  const vip = previews.filter(item => item.customer.beauty?.vipEarlyAccess).length;
  const fresh = previews.filter(item => !item.customer.beauty?.vipEarlyAccess && item.customer.segment === 'new').length;
  return { brand: { name: 'Dew Edit', fictional: true }, asOf, campaign: context.campaign,
    audience: { total: previews.length, vip, new: fresh, returning: previews.length - vip - fresh,
      eligible: previews.filter(item => item.access.eligible).length }, customers: previews, ...saved };
}
