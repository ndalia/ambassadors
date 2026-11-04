import { hostedPilotEnabled, operationalRuntimeEnabled } from './runtime';
import type { Product, SkincareContext, SkincareOverview } from '../contracts';
import type { BoundedSkincareOverview, SkincareOverviewOptions } from '../contracts/skincare-overview';
import type { SkincarePromotionOverview, SkincarePromotionOverviewOptions } from '../contracts/skincare-promotion-overview';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { getCatalog, getCatalogWithStock, getCustomer, getSkincareAudience, getSkincareComparisonCustomers } from './repositories/reads';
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
type SkincareContextSelection = { context: SkincareContext; product: Product | null };
type SkincarePromotionSelection = { context: SkincareContext; product: Product; options: SkincarePromotionOverviewOptions };

async function loadSkincareContext(principal: Principal, customerId?: string): Promise<SkincareContextSelection> {
  requireScenarioRuntime();
  const selected = customerId || principal.customerId;
  authorize(principal, selected);
  const inactive: SkincareContext = { active: false, brand: null, campaign: null, customerId: selected ?? null, access: null };
  // Hosted storefronts derive the launch from canonical business data, not a local launcher flag.
  const hosted = hostedPilotEnabled();
  if (!hosted && process.env.AMBASSADORS_DEMO_SCENARIO !== 'skincare') return { context: inactive, product: null };
  const products = await getCatalog();
  const product = products.find(item => item.beauty?.launch);
  if (!product?.beauty?.launch && hosted) return { context: inactive, product: null };
  if (!product?.beauty?.launch) throw new AppError('NOT_CONFIGURED', 'The skincare launch has not been seeded.');
  const launch = product.beauty.launch;
  const customer = selected ? await getCustomer(selected) : null;
  if (selected && !customer) throw new AppError('NOT_FOUND', 'Customer not found.');
  return { context: { active: true, brand: { name: 'Dew Edit', fictional: true }, customerId: selected ?? null,
    campaign: { id: launch.campaignId, title: 'The Dew Drop', productId: product.id,
      earlyAccessAt: launch.earlyAccessAt, publicReleaseAt: launch.publicReleaseAt },
    access: customer ? skincareDropAccess(customer, product) : null }, product };
}

export async function getSkincareContext(principal: Principal, customerId?: string): Promise<SkincareContext> {
  return (await loadSkincareContext(principal, customerId)).context;
}

async function selectSkincarePromotion(principal: Principal, options: SkincarePromotionOverviewOptions): Promise<SkincarePromotionSelection> {
  requireScenarioRuntime(); authorize(principal);
  if (!['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  if (!hostedPilotEnabled() && process.env.AMBASSADORS_DEMO_SCENARIO !== 'skincare') throw new AppError('NOT_CONFIGURED', 'Select the skincare demo scenario.');
  const ids = options.customerIds;
  if (ids && (ids.length > 3 || new Set(ids).size !== ids.length || ids.some(id => !/^[a-zA-Z0-9_-]{1,128}$/.test(id)))) throw new AppError('INVALID_INPUT', 'Choose at most three distinct customer IDs.');
  const selection = await loadSkincareContext(principal);
  if (!selection.context.campaign || !selection.product) throw new AppError('NOT_CONFIGURED', 'The skincare launch has not been seeded.');
  return { context: selection.context, product: selection.product, options };
}

async function buildSkincarePromotionOverview(principal: Principal, selection: SkincarePromotionSelection): Promise<SkincarePromotionOverview> {
  const { context, options, product } = selection;
  if (!context.campaign) throw new AppError('NOT_CONFIGURED', 'The skincare launch has not been seeded.');
  const campaign = context.campaign;
  const asOf = new Date().toISOString();
  const [audience, customers, preparedInventory] = await Promise.all([
    getSkincareAudience(product, asOf),
    options.includePreviews === false ? Promise.resolve([]) : getSkincareComparisonCustomers(options.customerIds),
    options.includePreviews === false ? Promise.resolve(undefined) : getCatalogWithStock(),
  ]);
  const previews = await Promise.all(customers.map(async customer => ({
    customer, access: skincareDropAccess(customer, product, Date.parse(asOf)),
    recommendations: (await getCustomerContext(principal, customer.id, preparedInventory)).recommendations.slice(0, 3).map(({ product, score, reason }) => ({ product, score, reason })),
  })));
  return { brand: { name: 'Dew Edit', fictional: true }, asOf, campaign,
    audience, customers: previews, comparison: { limit: 3, total: audience.total, hasMore: audience.total > previews.length } };
}

export async function getSkincarePromotionOverview(principal: Principal, options: SkincarePromotionOverviewOptions = {}): Promise<SkincarePromotionOverview> {
  return buildSkincarePromotionOverview(principal, await selectSkincarePromotion(principal, options));
}

export async function getSkincareOverview(principal: Principal, options: SkincareOverviewOptions = {}): Promise<BoundedSkincareOverview> {
  const selection = await selectSkincarePromotion(principal, options);
  const saved = await rpc<Pick<SkincareOverview, 'outcomes' | 'scenarioStartedAt'>>('ambassadors_skincare_state', { p_org: ORG_ID, p_actor: principal.actorId });
  return { ...await buildSkincarePromotionOverview(principal, selection), ...saved };
}
