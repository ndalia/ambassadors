import type {
  AgentEvent,
  AgentRun,
  Customer,
  DashboardMetrics,
  HumanCase,
  Playbook,
  Product,
  RecommendationSet,
} from '../../contracts';
import { z } from 'zod';
import { customers, products, sampleCases, samplePlaybooks, seededMetrics } from '../../fixtures/demo-data';
import { AppError } from '../http';
import { getDb, isDbConfigured, ORG_ID, rpc } from '../db';
import { id } from '../validation';

export type ProductStock = { product: Product; onlineQty: number; storeQty: number };

const catalogProductIdsSchema = z.array(id).max(5).refine((ids) => new Set(ids).size === ids.length, 'Product IDs must be unique.');

const catalogSearchProductSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  category: z.string(),
  color: z.string(),
  tags: z.array(z.string()),
  priceCents: z.number().int().positive(),
  isSale: z.boolean(),
  imageHint: z.string(),
  beauty: z.unknown().optional(),
}).strict();

const catalogSearchPageSchema = z.object({
  products: z.array(catalogSearchProductSchema),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  simulated: z.literal(true),
}).strict();

const skincareAudienceSchema = z.object({
  total: z.number().int().nonnegative().safe(),
  vip: z.number().int().nonnegative().safe(),
  new: z.number().int().nonnegative().safe(),
  returning: z.number().int().nonnegative().safe(),
  eligible: z.number().int().nonnegative().safe(),
}).strict();

export type CatalogSearchPage = z.infer<typeof catalogSearchPageSchema>;

function queryFailure(message: string): never {
  throw new AppError('INTERNAL_ERROR', message);
}

export function mapCustomer(row: Record<string, unknown>): Customer {
  return {
    id: String(row.id),
    name: String(row.name),
    segment: row.segment as Customer['segment'],
    preferredStyles: (row.preferred_styles as string[]) ?? [],
    preferredColors: (row.preferred_colors as string[]) ?? [],
    size: String(row.size),
    budgetCents: Number(row.budget_cents),
    ...(row.last_purchased ? { lastPurchased: String(row.last_purchased) } : {}),
    consented: Boolean(row.consented),
    ...(row.beauty ? { beauty: row.beauty as Customer['beauty'] } : {}),
  };
}

function mapProduct(row: Record<string, unknown>): Product {
  return {
    id: String(row.id),
    name: String(row.name),
    category: String(row.category),
    color: String(row.color),
    tags: (row.tags as string[]) ?? [],
    priceCents: Number(row.price_cents),
    isSale: Boolean(row.is_sale),
    imageHint: `${String(row.color)} ${String(row.category)}`,
    ...(row.beauty ? { beauty: row.beauty as Product['beauty'] } : {}),
  };
}

export function mapCase(row: Record<string, unknown>): HumanCase {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    customerId: String(row.customer_id),
    failureCode: String(row.failure_code),
    state: row.state as HumanCase['state'],
    productId: String(row.product_id),
    summary: String(row.summary),
    ...(row.location_suggestion ? { locationSuggestion: String(row.location_suggestion) } : {}),
    ...(row.operator_minutes != null ? { operatorMinutes: Number(row.operator_minutes) } : {}),
    ...(row.resolution ? { resolution: String(row.resolution) } : {}),
    ...(row.evidence ? { evidence: String(row.evidence) } : {}),
  };
}

export function mapPlaybook(row: Record<string, unknown>): Playbook {
  const conditions = (row.conditions as Record<string, unknown> | null) ?? {};
  return {
    id: String(row.id),
    code: String(row.code),
    status: row.status as Playbook['status'],
    description: String(row.description),
    constraints: {
      maxOrderValueCents: Number(conditions.max_order_value_cents ?? conditions.maxOrderValueCents ?? 0),
      storeStockGte: Number(conditions.store_stock_gte ?? conditions.storeStockGte ?? 0),
      customerConsentRequired: Boolean(row.requires_customer_consent ?? conditions.customerConsentRequired),
    },
    ...(row.approved_by ? { approvedBy: String(row.approved_by) } : {}),
    sourceCaseId: String(row.source_case_id ?? ''),
    enabled: Boolean(row.enabled),
  };
}

const eventTypes = new Set<AgentEvent['type']>([
  'requested', 'tool_called', 'tool_failed', 'human_case_created', 'human_resolved',
  'playbook_proposed', 'playbook_approved', 'completed', 'failed', 'checkout_request_closed',
]);

export function mapEvent(row: Record<string, unknown>): AgentEvent {
  const rawType = String(row.event_type);
  const type = eventTypes.has(rawType as AgentEvent['type'])
    ? rawType as AgentEvent['type']
    : rawType === 'playbook_reused' || rawType === 'campaign_launched' || rawType === 'offer_personalized'
      ? 'tool_called'
      : 'tool_called';
  const rawActor = String(row.actor_type);
  const actor: AgentEvent['actor'] = rawActor === 'customer' || rawActor === 'personal_agent' || rawActor === 'operator' || rawActor === 'manager'
    ? rawActor
    : 'brand_agent';
  const redacted = (row.redacted_data as Record<string, unknown> | null) ?? {};
  return {
    id: String(row.id),
    runId: String(row.run_id ?? ''),
    type,
    actor,
    timestamp: String(row.created_at),
    summary: String(row.summary),
    ...(row.tool_name || rawType !== type ? { metadata: { ...redacted, ...(row.tool_name ? { toolName: row.tool_name } : {}), ...(rawType !== type ? { sourceEventType: rawType } : {}) } } : Object.keys(redacted).length ? { metadata: redacted } : {}),
  };
}

function mapRun(row: Record<string, unknown>, eventRows: Record<string, unknown>[]): AgentRun {
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    state: row.state as AgentRun['state'],
    task: String(row.task),
    events: eventRows.map(mapEvent),
    ...(row.receipt_id ? { receiptId: String(row.receipt_id) } : {}),
  };
}

export async function getCustomers(): Promise<Customer[]> {
  if (!isDbConfigured()) return customers;
  const { data, error } = await getDb().from('customers').select('*').eq('org_id', ORG_ID).order('name');
  if (error) queryFailure('Could not load customers.');
  return (data ?? []).map((row) => mapCustomer(row as Record<string, unknown>));
}

export async function getCustomerDirectory(query: string): Promise<{ customers: Customer[]; hasMore: boolean }> {
  const limit = 50;
  if (!isDbConfigured()) {
    const matches = customers.filter(customer => customer.name.toLowerCase().startsWith(query.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { customers: matches.slice(0, limit), hasMore: matches.length > limit };
  }
  let request = getDb().from('customers').select('*').eq('org_id', ORG_ID);
  if (query) request = request.ilike('name', query.replace(/[\\%_]/g, '\\$&') + '%');
  const { data, error } = await request.order('name').order('id').limit(limit + 1);
  if (error) queryFailure('Could not search customers.');
  return { customers: (data ?? []).slice(0, limit).map(row => mapCustomer(row as Record<string, unknown>)), hasMore: (data?.length ?? 0) > limit };
}

/** Organization counts never depend on the bounded comparison list. */
export async function getSkincareAudience(product: Product, asOf: string) {
  const now = Date.parse(asOf);
  if (!Number.isFinite(now)) queryFailure('Could not count the skincare audience.');
  const launch = product.beauty?.launch;
  const opens = Date.parse(launch?.earlyAccessAt ?? '');
  const publicAt = Date.parse(launch?.publicReleaseAt ?? '');
  const validLaunch = Number.isFinite(opens) && Number.isFinite(publicAt) && publicAt > opens;
  const args = {
    p_org: ORG_ID,
    p_as_of: new Date(now).toISOString(),
    p_early_access_at: validLaunch ? new Date(opens).toISOString() : null,
    p_public_release_at: validLaunch ? new Date(publicAt).toISOString() : null,
  };
  const raw = validLaunch
    ? await rpc<unknown>('ambassadors_skincare_audience_counts', args, { get: true })
    : await rpc<unknown>('ambassadors_skincare_audience_counts', args);
  const parsed = skincareAudienceSchema.safeParse(raw);
  if (!parsed.success || [parsed.data.vip, parsed.data.new, parsed.data.returning, parsed.data.eligible].some(value => value > parsed.data.total)) {
    queryFailure('Could not count the skincare audience.');
  }
  return parsed.data;
}

export async function getSkincareComparisonCustomers(customerIds?: string[]): Promise<Customer[]> {
  let query = getDb().from('customers').select('*').eq('org_id', ORG_ID).not('beauty', 'is', null);
  if (customerIds) query = query.in('id', customerIds);
  const { data, error } = await query.order('name').order('id').limit(3);
  if (error) queryFailure('Could not load skincare comparison customers.');
  const rows = (data ?? []).map(row => mapCustomer(row as Record<string, unknown>));
  return customerIds ? customerIds.flatMap(id => rows.filter(row => row.id === id)) : rows;
}

export async function getCustomer(id: string): Promise<Customer | null> {
  if (!isDbConfigured()) return customers.find((customer) => customer.id === id) ?? null;
  const { data, error } = await getDb().from('customers').select('*').eq('org_id', ORG_ID).eq('id', id).maybeSingle();
  if (error) queryFailure('Could not load customer.');
  return data ? mapCustomer(data as Record<string, unknown>) : null;
}

export async function getCatalog(): Promise<Product[]> {
  if (!isDbConfigured()) return products;
  const { data, error } = await getDb().from('products').select('*').eq('org_id', ORG_ID).order('name');
  if (error) queryFailure('Could not load catalog.');
  return (data ?? []).map((row) => mapProduct(row as Record<string, unknown>));
}

export async function getCurrentSkincareLaunchProduct(): Promise<Product | null> {
  if (!isDbConfigured()) return products.find((product) => product.beauty?.launch) ?? null;
  const { data, error } = await getDb().from('products').select('*').eq('org_id', ORG_ID)
    .not('beauty->>launch', 'is', null).order('name').order('id').limit(1).maybeSingle();
  if (error) queryFailure('Could not load the skincare launch product.');
  return data ? mapProduct(data as Record<string, unknown>) : null;
}

export async function searchCatalogPage(query: string, limit: number, offset: number): Promise<CatalogSearchPage> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 30 || !Number.isInteger(offset) || offset < 0 || offset > 10000 || query.length > 120) {
    throw new AppError('INVALID_INPUT', 'Catalog search parameters are invalid.');
  }
  const normalizedQuery = query.trim().toLowerCase();
  const parsed = catalogSearchPageSchema.safeParse(await rpc<unknown>('ambassadors_catalog_search_page', {
    p_org: ORG_ID,
    p_query: normalizedQuery,
    p_limit: limit,
    p_offset: offset,
  }));
  const expectedPageLength = parsed.success ? Math.max(0, Math.min(limit, parsed.data.total - offset)) : -1;
  const uniqueProductIds = parsed.success ? new Set(parsed.data.products.map(product => product.id)).size : -1;
  if (!parsed.success || parsed.data.offset !== offset || parsed.data.products.length !== expectedPageLength
    || uniqueProductIds !== parsed.data.products.length
    || parsed.data.hasMore !== (offset + limit < parsed.data.total)) {
    throw new AppError('INTERNAL_ERROR', 'Could not search catalog.');
  }
  return parsed.data;
}

export async function getCatalogWithStock(): Promise<ProductStock[]> {
  if (!isDbConfigured()) {
    return products.map((product) => ({
      product,
      onlineQty: product.id === 'denim-wide-01' ? 0 : 12,
      storeQty: product.id === 'denim-wide-01' ? 3 : 5,
    }));
  }
  const db = getDb();
  const [productResult, inventoryResult] = await Promise.all([
    db.from('products').select('*').eq('org_id', ORG_ID),
    db.from('inventory').select('product_id,location_id,qty').eq('org_id', ORG_ID),
  ]);
  if (productResult.error || inventoryResult.error) queryFailure('Could not load catalog inventory.');
  const inventory = new Map<string, { onlineQty: number; storeQty: number }>();
  for (const row of inventoryResult.data ?? []) {
    const productId = String(row.product_id);
    const stock = inventory.get(productId) ?? { onlineQty: 0, storeQty: 0 };
    if (row.location_id === 'ONLINE') stock.onlineQty = Number(row.qty);
    if (row.location_id === 'SF-STORE') stock.storeQty = Number(row.qty);
    inventory.set(productId, stock);
  }
  return (productResult.data ?? []).map((row) => ({
    product: mapProduct(row as Record<string, unknown>),
    ...(inventory.get(String(row.id)) ?? { onlineQty: 0, storeQty: 0 }),
  }));
}

export async function getCatalogWithStockByIds(productIds: string[]): Promise<ProductStock[]> {
  const parsedIds = catalogProductIdsSchema.safeParse(productIds);
  if (!parsedIds.success) throw new AppError('INVALID_INPUT', 'Catalog product IDs are invalid.');
  const ids = parsedIds.data;
  if (!ids.length) return [];
  const requested = new Set(ids);
  if (!isDbConfigured()) {
    return ids.flatMap((productId) => {
      const product = products.find((item) => item.id === productId);
      return product ? [{ product, onlineQty: product.id === 'denim-wide-01' ? 0 : 12, storeQty: product.id === 'denim-wide-01' ? 3 : 5 }] : [];
    });
  }

  const db = getDb();
  const [productResult, inventoryResult] = await Promise.all([
    db.from('products').select('*').eq('org_id', ORG_ID).in('id', ids).limit(5),
    db.from('inventory').select('product_id,location_id,qty').eq('org_id', ORG_ID).in('product_id', ids).in('location_id', ['ONLINE', 'SF-STORE']).limit(10),
  ]);
  if (productResult.error || inventoryResult.error) queryFailure('Could not load catalog inventory.');
  const productRows = (productResult.data ?? []) as Record<string, unknown>[];
  const inventoryRows = (inventoryResult.data ?? []) as Record<string, unknown>[];
  const inventoryLocations = new Set(['ONLINE', 'SF-STORE']);
  const inventoryKeys = inventoryRows.map((row) => `${String(row.product_id)}\u0000${String(row.location_id)}`);
  if (productRows.length > ids.length
    || new Set(productRows.map((row) => row.id)).size !== productRows.length
    || productRows.some((row) => typeof row.id !== 'string' || !requested.has(row.id))
    || inventoryRows.length > ids.length * 2
    || new Set(inventoryKeys).size !== inventoryRows.length
    || inventoryRows.some((row) => typeof row.product_id !== 'string' || !requested.has(row.product_id)
      || typeof row.location_id !== 'string' || !inventoryLocations.has(row.location_id)
      || !Number.isSafeInteger(row.qty) || (row.qty as number) < 0)) {
    queryFailure('Could not load catalog inventory.');
  }
  const inventory = new Map<string, { onlineQty: number; storeQty: number }>();
  for (const row of inventoryRows) {
    const stock = inventory.get(row.product_id as string) ?? { onlineQty: 0, storeQty: 0 };
    if (row.location_id === 'ONLINE') stock.onlineQty = Number(row.qty);
    if (row.location_id === 'SF-STORE') stock.storeQty = Number(row.qty);
    inventory.set(row.product_id as string, stock);
  }
  const productsById = new Map(productRows.map((row) => [row.id as string, row]));
  return ids.flatMap((productId) => {
    const row = productsById.get(productId);
    if (!row) return [];
    return [{ product: mapProduct(row), ...(inventory.get(productId) ?? { onlineQty: 0, storeQty: 0 }) }];
  });
}

export async function getCases(): Promise<HumanCase[]> {
  if (!isDbConfigured()) return sampleCases;
  const { data, error } = await getDb().from('human_cases').select('*').eq('org_id', ORG_ID).order('created_at', { ascending: false });
  if (error) queryFailure('Could not load cases.');
  return (data ?? []).map((row) => mapCase(row as Record<string, unknown>));
}

export async function getPlaybooks(): Promise<Playbook[]> {
  if (!isDbConfigured()) return samplePlaybooks;
  const { data, error } = await getDb().from('playbooks').select('*').eq('org_id', ORG_ID).order('created_at', { ascending: false });
  if (error) queryFailure('Could not load playbooks.');
  return (data ?? []).map((row) => mapPlaybook(row as Record<string, unknown>));
}

export async function getRun(id: string): Promise<AgentRun | null> {
  if (!isDbConfigured()) return null;
  const db = getDb();
  const { data: run, error: runError } = await db.from('agent_runs').select('*').eq('org_id', ORG_ID).eq('id', id).maybeSingle();
  if (runError) queryFailure('Could not load run.');
  if (!run) return null;
  const { data: events, error: eventError } = await db.from('agent_events').select('*').eq('org_id', ORG_ID).eq('run_id', id).order('created_at').order('id');
  if (eventError) queryFailure('Could not load run events.');
  return mapRun(run as Record<string, unknown>, (events ?? []) as Record<string, unknown>[]);
}

export async function getDashboardMetrics(): Promise<DashboardMetrics> {
  if (!isDbConfigured()) return seededMetrics;
  return rpc<DashboardMetrics>('ambassadors_dashboard_metrics', { p_org: ORG_ID });
}

export async function saveRecommendationSet(set: RecommendationSet, provenance: unknown, actorId: string): Promise<string> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Campaign previews require the demo database.');
  const result = await rpc<{ generatedAt: string }>('ambassadors_save_recommendation_set', {
    p_org: ORG_ID,
    p_actor: actorId,
    p_campaign_id: set.campaignId,
    p_customer_id: set.customerId,
    p_generated_at: set.generatedAt,
    p_provenance: provenance,
  });
  return new Date(result.generatedAt).toISOString();
}

export async function campaignExists(id: string): Promise<boolean> {
  if (!isDbConfigured()) return false;
  const { data, error } = await getDb().from('campaigns').select('id').eq('org_id', ORG_ID).eq('id', id).maybeSingle();
  if (error) queryFailure('Could not load campaign.');
  return Boolean(data);
}
