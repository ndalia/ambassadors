import { createHash } from 'node:crypto';

/**
 * Provider-free Phase 1 HTTP capacity workload.
 *
 * The caller owns the disposable database, app, PostgREST/proxy processes and
 * cleanup. This module only seeds rows identified by CAPACITY_MARKER and
 * measures bounded staff reads; the parent drops the exact owned database.
 */

export const CAPACITY_MARKER = 'capacity-http-v1';
export const FULL_ACCEPTANCE_DURATION_MS = 30 * 60 * 1000;
export const CAPACITY_DEFAULTS = Object.freeze({
  durationMs: FULL_ACCEPTANCE_DURATION_MS,
  requestTimeoutMs: 5_000,
  maxRawSamples: 200,
});
export const STEADY_STAFF_SESSIONS = 50;
export const BURST_ADDITIONAL_SESSIONS = 50;
export const BURST_ROUNDS = 2;
export const FULL_BURST_WINDOW_MS = 60_000;
const ownedDatabasePattern = /^ambassadors_roadmap_http_\d+_\d+_[0-9a-f]{6}$/;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PROMOTION_PREVIEW_PATH = '/api/v1/demo/skincare/promotion-overview';
const PROMOTION_CUSTOMER_LIMIT = 3;
const PROMOTION_RECOMMENDATION_LIMIT = 3;
const PROMOTION_CAMPAIGN = Object.freeze({ id: 'dew-drop', title: 'The Dew Drop', productId: 'dew-lip-drop' });

const liveSecretNames = [
  'OPENAI_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN', 'RESEND_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function preflightMarkerSql() {
  const caseIds = sqlUuid(`'${CAPACITY_MARKER}:case:'||i`);
  return `select (
    (select count(*) from public.customers where org_id='northline' and id like '${CAPACITY_MARKER}-customer-%')
    + (select count(*) from public.agent_runs where org_id='northline' and customer_id like '${CAPACITY_MARKER}-customer-%')
    + (select count(*) from public.orders where org_id='northline' and customer_id like '${CAPACITY_MARKER}-customer-%')
    + (select count(*) from public.human_cases where org_id='northline' and customer_id like '${CAPACITY_MARKER}-customer-%')
    + (select count(*) from public.agent_events where org_id='northline' and summary='Synthetic capacity event ${CAPACITY_MARKER}')
    + (select count(*) from public.action_receipts where org_id='northline' and dto->>'productId'='capacity-http-v1-product')
    + (select count(*) from public.products where org_id='northline' and id='capacity-http-v1-product')
    + (select count(*) from public.inventory where org_id='northline' and id='capacity-http-v1-stock')
    + (select count(*) from ambassadors_case_work.work where org_id='northline' and case_id in (select ${caseIds} from generate_series(4,10000,4) as g(i)))
    + (select count(*) from ambassadors_case_work.audit where org_id='northline' and case_id in (select ${caseIds} from generate_series(4,10000,4) as g(i)))
  ) = 0;`;
}

function isLoopbackHostname(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function assertLoopbackOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('The capacity HTTP origin must be a valid loopback URL.'); }
  assert(isLoopbackHostname(url.hostname), 'The capacity HTTP harness refuses public origins.');
  assert(url.protocol === 'http:' || url.protocol === 'https:', 'The capacity HTTP origin must use HTTP(S).');
  assert(!url.username && !url.password && !url.pathname.replace(/\/$/, '') && !url.search && !url.hash, 'The capacity HTTP origin must not contain credentials or a path.');
  return url.origin;
}

function assertProviderFreeEnvironment() {
  const configured = liveSecretNames.filter(name => process.env[name]?.trim());
  assert(configured.length === 0, `Provider credentials must be absent from the capacity harness: ${configured.join(', ')}.`);
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  if (supabaseUrl) {
    let url;
    try { url = new URL(supabaseUrl); } catch { throw new Error('Inherited SUPABASE_URL is invalid.'); }
    assert(isLoopbackHostname(url.hostname), 'The capacity harness refuses an inherited hosted SUPABASE_URL.');
  }
  const publicSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (publicSupabaseUrl) {
    let url;
    try { url = new URL(publicSupabaseUrl); } catch { throw new Error('Inherited NEXT_PUBLIC_SUPABASE_URL is invalid.'); }
    assert(isLoopbackHostname(url.hostname), 'The capacity harness refuses an inherited hosted NEXT_PUBLIC_SUPABASE_URL.');
  }
}

function sqlUuid(seed) {
  return `(substr(md5(${seed}),1,8)||'-'||substr(md5(${seed}),9,4)||'-4'||substr(md5(${seed}),14,3)||'-8'||substr(md5(${seed}),18,3)||'-'||substr(md5(${seed}),21,12))::uuid`;
}

/** The generated SQL is deterministic and contains no customer/operator data. */
export function buildCapacityFixtureSql() {
  const customer = `('${CAPACITY_MARKER}-customer-'||lpad(i::text,5,'0'))`;
  const runId = sqlUuid(`'${CAPACITY_MARKER}:run:'||i`);
  const orderId = sqlUuid(`'${CAPACITY_MARKER}:order:'||i`);
  const caseId = sqlUuid(`'${CAPACITY_MARKER}:case:'||i`);
  const eventId = sqlUuid(`'${CAPACITY_MARKER}:event:'||i||':'||e`);
  return `
create function pg_temp.capacity_http_uuid(seed text) returns uuid
language sql immutable as $$
  select (substr(md5(seed),1,8)||'-'||substr(md5(seed),9,4)||'-4'||substr(md5(seed),14,3)||'-8'||substr(md5(seed),18,3)||'-'||substr(md5(seed),21,12))::uuid;
$$;
insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented,created_at)
select ${customer}, 'northline',
  case when i % 10 = 0 then 'Capacity Maya ' when i % 10 = 1 then 'Capacity Jordan ' else 'Capacity Priya ' end || lpad(i::text,5,'0'),
  case when i % 3 = 0 then 'high_value' when i % 3 = 1 then 'loyal' else 'new' end,
  array['capacity'], array[case when i % 2 = 0 then 'navy' else 'cream' end],
  case when i % 3 = 0 then 'M' else 'L' end, 15000 + (i % 5) * 1000, true,
  timestamptz '2026-11-01T00:00:00Z' - (i % 90 || ' days')::interval
from generate_series(1,10000) as g(i);
insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at,updated_at)
select ${runId}, 'northline', ${customer}, 'Synthetic capacity task', 'brand_agent',
  case when i % 4 = 0 then 'needs_human' else 'completed' end,
  timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval,
  timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval
from generate_series(1,10000) as g(i);
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
values ('capacity-http-v1-product','northline','Synthetic capacity product','tops','navy',array['capacity'],8900,false);
insert into public.inventory(id,org_id,product_id,location_id,qty)
values ('capacity-http-v1-stock','northline','capacity-http-v1-product','SF-STORE',100000);
insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,fulfillment_location,status,simulated,idempotency_key,created_at)
select ${orderId}, 'northline', ${customer}, 'capacity-http-v1-product', ${runId}, 1, 8900, 8900,
  case when i % 4 = 0 then 'SF-STORE' else 'ONLINE' end,
  case when i % 4 = 0 then 'needs_human' else 'simulated_completed' end, true,
  '${CAPACITY_MARKER}:order-key-'||lpad(i::text,5,'0'),
  timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval
from generate_series(1,10000) as g(i);
insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at)
select ${sqlUuid(`'${CAPACITY_MARKER}:receipt:'||i`)}, 'northline', ${runId}, ${orderId}, 'simulated_order',
  jsonb_build_object(
    'id', ${sqlUuid(`'${CAPACITY_MARKER}:receipt:'||i`)}::text,
    'runId', ${runId}::text,
    'kind', 'simulated_order',
    'completedAt', timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval,
    'simulated', true,
    'totalCents', 8900,
    'status', 'completed',
    'productId', 'capacity-http-v1-product'
  ), timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval
from generate_series(1,10000) as g(i)
where i % 4 <> 0;
update public.agent_runs r
set receipt_id = x.receipt_id
from (
  select ${runId} as run_id, ${sqlUuid(`'${CAPACITY_MARKER}:receipt:'||i`)} as receipt_id
  from generate_series(1,10000) as g(i)
  where i % 4 <> 0
) x
where r.id = x.run_id and r.org_id = 'northline';
insert into public.human_cases(id,org_id,run_id,customer_id,product_id,failure_code,state,summary,location_suggestion,created_at)
select ${caseId}, 'northline', ${runId}, ${customer}, 'capacity-http-v1-product',
  case when i % 8 = 0 then 'STORE_FULFILLMENT_RULE_MISSING' else 'STOCK_EXHAUSTED' end,
  case when i % 8 = 0 then 'pending' else 'in_progress' end,
  'Synthetic capacity exception for '||${customer}, 'SF-STORE',
  timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval
from generate_series(4,10000,4) as g(i);
insert into ambassadors_case_work.work(org_id,case_id,severity,due_at,assignee_id,revision)
select 'northline', ${caseId}, case when i % 3 = 0 then 'high' when i % 3 = 1 then 'normal' else 'urgent' end,
  case when i % 8 = 0 then statement_timestamp() + interval '1 day' else statement_timestamp() - interval '1 day' end,
  case when i % 5 = 0 then 'manager_demo' when i % 5 = 1 then 'operator_demo' else null end, i % 5
from generate_series(4,10000,4) as g(i);
insert into public.agent_events(id,org_id,run_id,event_type,actor_type,status,summary,created_at)
select ${eventId}, 'northline', ${runId}, 'tool_called', 'brand_agent', 'ok', 'Synthetic capacity event ${CAPACITY_MARKER}',
  timestamptz '2026-11-02T00:00:00Z' - (i % 90 || ' minutes')::interval + (e || ' seconds')::interval
from generate_series(1,10000) as g(i) cross join generate_series(1,5) as events(e);
analyze public.customers;
analyze public.agent_runs;
analyze public.orders;
analyze public.human_cases;
analyze public.agent_events;
analyze public.products;
analyze public.inventory;
`;
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

const latencyBounds = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 600, 750, 1_000, 1_250, 1_500, 1_750, 2_000, 2_500, 3_000, 4_000, 5_000, 7_500, 10_000, 15_000, 30_000, 60_000, Number.POSITIVE_INFINITY];
const payloadBounds = [0, 128, 256, 512, 1_024, 2_048, 4_096, 8_192, 16_384, 32_768, 65_536, 131_072, 262_144, 524_288, 1_048_576, Number.POSITIVE_INFINITY];

function histogram(bounds) {
  return { bounds, counts: Array.from({ length: bounds.length }, () => 0), count: 0, max: null };
}

function addHistogram(target, value) {
  if (!Number.isFinite(value) || value < 0) return;
  const index = target.bounds.findIndex(bound => value <= bound);
  target.count += 1;
  target.max = target.max === null ? value : Math.max(target.max, value);
  target.counts[index === -1 ? target.counts.length - 1 : index] += 1;
}

function histogramQuantile(target, quantile) {
  if (!target.count) return null;
  const rank = Math.max(1, Math.ceil(target.count * quantile));
  let seen = 0;
  for (let index = 0; index < target.counts.length; index += 1) {
    seen += target.counts[index];
    if (seen >= rank) return Number.isFinite(target.bounds[index]) ? target.bounds[index] : null;
  }
  return null;
}

function histogramSummary(target) {
  return {
    count: target.count,
    p50: histogramQuantile(target, .5),
    p95: histogramQuantile(target, .95),
    p99: histogramQuantile(target, .99),
    max: target.max === null ? null : Number(target.max.toFixed(3)),
    overflow: target.counts.at(-1),
  };
}

function histogramBuckets(target) {
  return target.bounds.map((upper, index) => ({ upper: Number.isFinite(upper) ? upper : null, count: target.counts[index] }));
}

function metricSet() {
  return { total: 0, successful: 0, errors: 0, cancelled: 0, latency: histogram(latencyBounds), payload: histogram(payloadBounds), samples: [] };
}

function delay(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(true); }, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(false); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function validateOptions(options) {
  assert(options && typeof options === 'object', 'Capacity HTTP options are required.');
  const origin = assertLoopbackOrigin(options.origin);
  assert(typeof options.sql === 'function', 'Capacity HTTP requires the harness SQL callback.');
  assert(typeof options.ownedDatabase === 'string' && ownedDatabasePattern.test(options.ownedDatabase), 'Capacity HTTP requires the exact random owned roadmap database name.');
  assert(Array.isArray(options.staffSessions) && options.staffSessions.length === STEADY_STAFF_SESSIONS + BURST_ADDITIONAL_SESSIONS, 'Capacity HTTP requires exactly 100 distinct staff cookie sessions.');
  const cookies = new Set();
  const actors = new Set();
  for (const session of options.staffSessions) {
    assert(session && (session.actor === 'operator_demo' || session.actor === 'manager_demo') && typeof session.cookie === 'string' && session.cookie.length > 0, 'Each capacity staff session must identify one fictional staff actor and a signed cookie.');
    assert(!cookies.has(session.cookie), 'Capacity HTTP requires 100 distinct signed staff cookies.');
    cookies.add(session.cookie);
    actors.add(session.actor);
  }
  assert(actors.size === 2 && actors.has('operator_demo') && actors.has('manager_demo'), 'Capacity HTTP requires both fictional staff identities.');
  assert(options.fixtureProvenance && typeof options.fixtureProvenance === 'object' && typeof options.fixtureProvenance.sourceHash === 'string' && options.fixtureProvenance.sourceHash.length > 0, 'Capacity HTTP requires fixture provenance with a sourceHash.');
  const durationMs = options.durationMs ?? CAPACITY_DEFAULTS.durationMs;
  const requestTimeoutMs = options.requestTimeoutMs ?? CAPACITY_DEFAULTS.requestTimeoutMs;
  const maxRawSamples = options.maxRawSamples ?? CAPACITY_DEFAULTS.maxRawSamples;
  assert(Number.isInteger(durationMs) && durationMs > 0 && durationMs <= FULL_ACCEPTANCE_DURATION_MS, 'Capacity duration must be 1..1,800,000 milliseconds.');
  assert(Number.isInteger(requestTimeoutMs) && requestTimeoutMs > 0 && requestTimeoutMs <= 60_000, 'Capacity request timeout must be 1..60,000 milliseconds.');
  assert(Number.isInteger(maxRawSamples) && maxRawSamples > 0 && maxRawSamples <= 1_000, 'Capacity raw sample bound must be 1..1,000.');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  assert(typeof fetchImpl === 'function', 'Capacity HTTP requires fetch or an injected fetch implementation.');
  return { ...options, origin, durationMs, requestTimeoutMs, maxRawSamples, fetchImpl };
}

function operationFor(client, iteration, round = 0) {
  const operations = ['customer_search', 'customer_detail', 'case_triage', 'run_summary', 'run_events', 'approval_read', 'promotion_preview'];
  return operations[(client + iteration + round) % operations.length];
}

function padded(value) { return String((value % 10_000) + 1).padStart(5, '0'); }

function deterministicUuid(seed) {
  // Keep this byte-for-byte aligned with sqlUuid(): SQL md5, version 4, RFC variant.
  const value = createHash('md5').update(seed).digest('hex');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-8${value.slice(17, 20)}-${value.slice(20, 32)}`;
}

function requestFor(operation, client, iteration, round) {
  const number = padded(client * 997 + iteration * 31 + round * 17);
  const customerId = `${CAPACITY_MARKER}-customer-${number}`;
  const runId = deterministicUuid(`${CAPACITY_MARKER}:run:${Number(number)}`);
  const caseNumber = Math.min(10_000, Math.max(4, Math.ceil(Number(number) / 4) * 4));
  const caseId = deterministicUuid(`${CAPACITY_MARKER}:case:${caseNumber}`);
  const caseCustomerId = `${CAPACITY_MARKER}-customer-${String(caseNumber).padStart(5, '0')}`;
  if (operation === 'customer_search') return { path: '/api/v1/customers/page?q=Capacity&limit=20', expected: { kind: operation } };
  if (operation === 'customer_detail') return { path: `/api/v1/customers/${encodeURIComponent(customerId)}`, expected: { kind: operation, customerId } };
  if (operation === 'case_triage') return { path: '/api/v1/cases/triage/page?status=open&limit=20', expected: { kind: operation } };
  if (operation === 'run_summary') return { path: `/api/v1/runs/${runId}/summary`, expected: { kind: operation, customerId, runId } };
  if (operation === 'run_events') return { path: `/api/v1/runs/${runId}/events/page?limit=20`, expected: { kind: operation, runId } };
  if (operation === 'promotion_preview') return { path: PROMOTION_PREVIEW_PATH, expected: { kind: operation } };
  return { path: `/api/v1/cases/${caseId}/purchase-approval`, expected: { kind: operation, caseId, customerId: caseCustomerId } };
}

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function boundedWorkerCounts(value) {
  if (!isRecord(value)) return null;
  const fields = ['admitted', 'accepted', 'queued', 'running', 'attention'];
  if (!fields.every(field => Number.isSafeInteger(value[field]) && value[field] >= 0)) return null;
  const distinctReceipts = value.distinctReceipts;
  if (!Number.isSafeInteger(distinctReceipts) || distinctReceipts < 0) return null;
  return { admitted: value.admitted, accepted: value.accepted, queued: value.queued, running: value.running, attention: value.attention, distinctReceipts };
}

function sanitizeWorkerFailure(value) {
  if (!isRecord(value)) return null;
  const phases = new Set(['checkpoint_worker', 'drain_worker']);
  const phase = phases.has(value.phase) ? value.phase : null;
  const target = Number.isSafeInteger(value.target) && value.target >= 1 && value.target <= 10_000 ? value.target : null;
  if (!phase || target === null) return null;
  const latestWorkerProgress = Number.isSafeInteger(value.latestWorkerProgress)
    && value.latestWorkerProgress >= 0 && value.latestWorkerProgress <= 10_000 ? value.latestWorkerProgress : null;
  return { phase, target, latestWorkerProgress, counts: boundedWorkerCounts(value.counts) };
}

function boundedPage(data, itemCheck) {
  return isRecord(data) && Array.isArray(data.items) && Number.isInteger(data.total) && data.total >= data.items.length
    && Number.isInteger(data.limit) && data.limit >= 1 && data.limit <= 50 && data.items.length <= data.limit
    && (data.nextCursor === null || typeof data.nextCursor === 'string') && data.items.every(itemCheck);
}

function validTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validPromotionCustomer(customer) {
  return isRecord(customer)
    && typeof customer.id === 'string'
    && customer.id.length > 0
    && customer.id.length <= 128
    // The capacity fixture is not a skincare audience. Rejecting its IDs keeps
    // this preview from silently measuring the unbounded synthetic customer set.
    && !customer.id.startsWith(`${CAPACITY_MARKER}-customer-`)
    && typeof customer.name === 'string';
}

function validPromotionPreview(data) {
  if (!isRecord(data) || !validTimestamp(data.asOf)
    || data.brand?.name !== 'Dew Edit' || data.brand?.fictional !== true) return false;
  const campaign = data.campaign;
  if (!isRecord(campaign)
    || campaign.id !== PROMOTION_CAMPAIGN.id
    || campaign.title !== PROMOTION_CAMPAIGN.title
    || campaign.productId !== PROMOTION_CAMPAIGN.productId
    || !validTimestamp(campaign.earlyAccessAt)
    || !validTimestamp(campaign.publicReleaseAt)) return false;
  const audience = data.audience;
  const audienceFields = ['total', 'vip', 'returning', 'new', 'eligible'];
  if (!isRecord(audience) || !audienceFields.every(field => Number.isSafeInteger(audience[field]) && audience[field] >= 0)
    || audienceFields.slice(1).some(field => audience[field] > audience.total)) return false;
  if (!Array.isArray(data.customers) || data.customers.length > PROMOTION_CUSTOMER_LIMIT) return false;
  const customerIds = new Set();
  for (const preview of data.customers) {
    if (!isRecord(preview) || !validPromotionCustomer(preview.customer) || customerIds.has(preview.customer.id)) return false;
    customerIds.add(preview.customer.id);
    const access = preview.access;
    if (!isRecord(access)
      || access.campaignId !== campaign.id
      || access.productId !== campaign.productId
      || !validTimestamp(access.opensAt)
      || !validTimestamp(access.publicReleaseAt)
      || !validTimestamp(access.checkedAt)
      || typeof access.vipEligible !== 'boolean'
      || typeof access.eligible !== 'boolean'
      || !new Set(['VIP_EARLY_ACCESS', 'PUBLIC_RELEASE', 'NOT_RELEASED', 'WINDOW_NOT_OPEN']).has(access.reason)) return false;
    if (!Array.isArray(preview.recommendations) || preview.recommendations.length > PROMOTION_RECOMMENDATION_LIMIT
      || !preview.recommendations.every(recommendation => isRecord(recommendation)
        && isRecord(recommendation.product)
        && typeof recommendation.product.id === 'string'
        && typeof recommendation.product.name === 'string'
        && Number.isFinite(recommendation.score)
        && typeof recommendation.reason === 'string')) return false;
  }
  const comparison = data.comparison;
  if (!isRecord(comparison)
    || comparison.limit !== PROMOTION_CUSTOMER_LIMIT
    || comparison.total !== audience.total
    || typeof comparison.hasMore !== 'boolean'
    || comparison.hasMore !== (audience.total > data.customers.length)) return false;
  return !Object.prototype.hasOwnProperty.call(data, 'outcomes')
    && !Object.prototype.hasOwnProperty.call(data, 'scenarioStartedAt');
}

function validateResult(text, expected) {
  let envelope;
  try { envelope = JSON.parse(text); } catch { return 'INVALID_JSON'; }
  if (!isRecord(envelope) || envelope.ok !== true || !Object.prototype.hasOwnProperty.call(envelope, 'data')) return 'INVALID_RESULT_ENVELOPE';
  const data = envelope.data;
  if (expected.kind === 'customer_search') {
    return boundedPage(data, item => isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string') ? null : 'INVALID_CUSTOMER_PAGE';
  }
  if (expected.kind === 'customer_detail') {
    return isRecord(data) && data.id === expected.customerId && typeof data.name === 'string' ? null : 'INVALID_CUSTOMER_DETAIL';
  }
  if (expected.kind === 'case_triage') {
    return boundedPage(data, item => isRecord(item) && isRecord(item.case) && typeof item.case.id === 'string' && Number.isInteger(item.revision) && typeof item.severity === 'string') ? null : 'INVALID_CASE_TRIAGE_PAGE';
  }
  if (expected.kind === 'run_summary') {
    return isRecord(data) && data.id === expected.runId && data.customerId === expected.customerId && !Object.prototype.hasOwnProperty.call(data, 'events') ? null : 'INVALID_RUN_SUMMARY';
  }
  if (expected.kind === 'run_events') {
    return boundedPage(data, item => isRecord(item) && item.runId === expected.runId && typeof item.id === 'string') ? null : 'INVALID_RUN_EVENTS_PAGE';
  }
  if (expected.kind === 'promotion_preview') {
    return validPromotionPreview(data) ? null : 'INVALID_PROMOTION_PREVIEW';
  }
  return isRecord(data) && data.caseId === expected.caseId && data.customerId === expected.customerId && typeof data.orderId === 'string' ? null : 'INVALID_APPROVAL_READ';
}

function verifyAdjoinResult(result) {
  const purchase = result?.simulatedPurchaseRace;
  const competingStock = result?.competingStock;
  const campaign = result?.syntheticCampaign;
  const restart = result?.databaseRestart;
  const valid = isRecord(purchase) && purchase.attempts === 10 && purchase.distinctOrders === 1 && purchase.distinctRuns === 1 && purchase.distinctCases === 1 && purchase.realMoney === false
    && isRecord(competingStock) && competingStock.attempts === 2 && competingStock.completed === 1 && competingStock.stockRemaining === 0 && competingStock.noOversell === true
    && isRecord(campaign) && campaign.recipients === 10_000 && campaign.acceptedFakeReceipts === 10_000 && campaign.distinctRecipientReceipts === 10_000
    && campaign.queued === 0 && campaign.running === 0 && campaign.attention === 0 && campaign.liveDelivery === false
    && isRecord(restart) && restart.safeCheckpointWorkerRestart === true && restart.apiRecovered === true
    && restart.persistedCountsPreserved === true && restart.realMoney === false && restart.liveDelivery === false;
  if (valid) return { status: 'MEASURED', restartStatus: 'MEASURED', result };
  return {
    status: 'FAILED_CONTRACT',
    restartStatus: 'FAILED_CONTRACT',
    result,
    detail: 'The runAdjoin callback did not prove the exact purchase-race, 10k-campaign drain, and checkpoint-restart contract.',
  };
}

async function runRoadmapCapacityHttp(input) {
  const options = validateOptions(input);
  assertProviderFreeEnvironment();
  const startedAt = new Date().toISOString();
  const fixtureSql = buildCapacityFixtureSql();
  const fixtureSourceHash = hash(`${JSON.stringify(options.fixtureProvenance ?? {})}:${fixtureSql}`);
  const allMetrics = metricSet();
  const errorCounts = new Map();
  const errorSamples = [];
  const errorWindows = new Map();
  const operationMetrics = new Map();
  const searchDetailMetrics = metricSet();
  const retain = (items, value, seen) => {
    if (items.length < options.maxRawSamples) items.push(value);
    else items[seen % options.maxRawSamples] = value;
  };
  const metricsFor = operation => {
    let metrics = operationMetrics.get(operation);
    if (!metrics) {
      metrics = metricSet();
      operationMetrics.set(operation, metrics);
    }
    return metrics;
  };
  const recordSample = sample => {
    if (sample.outcome === 'error') {
      const code = sample.errorCode ?? 'ERROR';
      errorCounts.set(code, (errorCounts.get(code) ?? 0) + 1);
      const second = `${sample.startedAt.slice(0, 19)}Z`;
      const window = errorWindows.get(second) ?? { startedAt: second, errors: 0, codes: {} };
      window.errors += 1;
      window.codes[code] = (window.codes[code] ?? 0) + 1;
      errorWindows.set(second, window);
      errorSamples.push(sample);
      if (errorSamples.length > 20) errorSamples.shift();
    }
    const operation = metricsFor(sample.operation);
    for (const metrics of [allMetrics, operation]) {
      const seen = metrics.total;
      metrics.total += 1;
      if (sample.outcome === 'ok') metrics.successful += 1;
      else if (sample.outcome === 'cancelled') metrics.cancelled += 1;
      else metrics.errors += 1;
      addHistogram(metrics.latency, sample.durationMs);
      addHistogram(metrics.payload, sample.payloadBytes);
      retain(metrics.samples, sample, seen);
    }
    if (sample.operation === 'customer_search' || sample.operation === 'customer_detail') {
      searchDetailMetrics.total += 1;
      addHistogram(searchDetailMetrics.latency, sample.durationMs);
      addHistogram(searchDetailMetrics.payload, sample.payloadBytes);
    }
  };
  const connectionObservations = [];
  let connectionObservationCount = 0;
  let connectionObserverErrors = 0;
  let peakConnections = null;
  let seeded = false;
  let failure = null;
  let failureEvidence = null;
  let cancelled = Boolean(options.signal?.aborted);
  let activeClients = 0;
  let peakActiveClients = 0;
  let burstRoundsCompleted = 0;
  let observerStop = false;
  const runController = new AbortController();
  const signal = runController.signal;
  const abort = () => { cancelled = true; runController.abort(); };
  options.signal?.addEventListener('abort', abort, { once: true });

  let observe = Promise.resolve();
  const startObserver = () => {
    if (!options.observeConnections) return;
    observe = (async () => {
      while (!observerStop && !signal.aborted) {
        try {
          const result = await options.observeConnections({ signal });
          if (result && typeof result === 'object' && Number.isSafeInteger(result.connections) && result.connections >= 0) {
            connectionObservationCount += 1;
            if (Number.isFinite(result.connections)) peakConnections = peakConnections === null ? result.connections : Math.max(peakConnections, result.connections);
            if (connectionObservations.length < options.maxRawSamples) connectionObservations.push({ ...result, observedAt: result.observedAt ?? new Date().toISOString() });
          } else connectionObserverErrors += 1;
        } catch (error) {
          if (!signal.aborted) {
            connectionObserverErrors += 1;
            if (connectionObservations.length < options.maxRawSamples) connectionObservations.push({ error: error instanceof Error ? error.message : 'observer failed', observedAt: new Date().toISOString() });
          }
        }
        if (!await delay(1_000, signal)) break;
      }
    })();
  };

  const execute = async (operation, session, client, iteration, round) => {
    if (signal.aborted) return;
    const started = performance.now();
    const requestStartedAt = new Date().toISOString();
    const controller = new AbortController();
    let timedOut = false;
    const forwardAbort = () => controller.abort();
    signal.addEventListener('abort', forwardAbort, { once: true });
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, options.requestTimeoutMs);
    let status = 0;
    let payloadBytes = 0;
    let outcome = 'error';
    let errorCode = null;
    try {
      const request = requestFor(operation, client, iteration, round);
      const response = await options.fetchImpl(`${options.origin}${request.path}`, {
        method: 'GET',
        headers: { accept: 'application/json', cookie: session.cookie },
        signal: controller.signal,
      });
      status = response.status;
      const payload = await response.arrayBuffer();
      payloadBytes = payload.byteLength;
      if (payloadBytes > MAX_RESPONSE_BYTES) {
        errorCode = 'PAYLOAD_TOO_LARGE';
      } else if (status !== 200) {
        errorCode = `HTTP_${status}`;
      } else {
        const validationError = validateResult(Buffer.from(payload).toString('utf8'), request.expected);
        if (!validationError) outcome = 'ok';
        else errorCode = validationError;
      }
    } catch (error) {
      if (signal.aborted) { outcome = 'cancelled'; errorCode = 'CANCELLED'; }
      else if (timedOut) errorCode = 'TIMEOUT';
      else {
        const code = error?.cause?.code ?? error?.cause?.errors?.[0]?.code;
        errorCode = typeof code === 'string' && /^[A-Z0-9_]{1,60}$/.test(code) ? code : error instanceof Error ? error.name || 'FETCH_ERROR' : 'FETCH_ERROR';
      }
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', forwardAbort);
    }
    recordSample({ operation, client, round, status, startedAt: requestStartedAt, completedAt: new Date().toISOString(), durationMs: Number((performance.now() - started).toFixed(3)), payloadBytes, outcome, ...(errorCode ? { errorCode } : {}) });
  };

  const runClients = async (sessions, deadline, round) => {
    await Promise.all(sessions.map(async (session, index) => {
      activeClients += 1;
      peakActiveClients = Math.max(peakActiveClients, activeClients);
      try {
        let iteration = 0;
        while (!signal.aborted && performance.now() < deadline) {
          await execute(operationFor(index, iteration, round), session, index, iteration, round);
          iteration += 1;
          if (iteration % 8 === 0 && !await delay(0, signal)) break;
        }
      } finally {
        activeClients -= 1;
      }
    }));
  };

  let steadyStartedPerf = performance.now();
  let steadyFinishedPerf = steadyStartedPerf;
  let steadyDeadlinePerf = null;
  let preflightVerified = false;
  let adjoinPromise = Promise.resolve();
  let adjoinFinishedPerf = null;
  const burstWindowMs = options.durationMs === FULL_ACCEPTANCE_DURATION_MS
    ? FULL_BURST_WINDOW_MS
    : Math.max(1, Math.floor(options.durationMs / 6));
  const burstWindows = [];
  const restart = { status: 'UNMEASURED', detail: 'Restart proof is supplied by the optional runAdjoin callback.' };
  const adjoin = { status: 'UNMEASURED', detail: 'No existing operations callback was supplied.' };
  try {
    if (!cancelled) {
      assert(String(options.sql(`select current_database() = ${sqlLiteral(options.ownedDatabase)};`)).trim() === 't', 'Capacity HTTP SQL callback is not connected to the owned roadmap database.');
      assert(String(options.sql(preflightMarkerSql())).trim() === 't', 'Capacity HTTP marker rows already exist; refusing to delete or overwrite preexisting data.');
      preflightVerified = true;
      options.sql(`begin;${fixtureSql}commit;`);
      seeded = true;
      // The fixture callback is synchronous. Give keep-alive close callbacks a
      // turn before the first fetch reuses a connection that expired while SQL
      // blocked this event loop.
      await new Promise(resolve => setTimeout(resolve, 0));
      startObserver();
      // The observer and optional owned callbacks run in parallel with the HTTP load.
      steadyStartedPerf = performance.now();
      steadyDeadlinePerf = steadyStartedPerf + options.durationMs;
      const steadyPromise = runClients(options.staffSessions.slice(0, STEADY_STAFF_SESSIONS), steadyDeadlinePerf, 0);
      if (options.runAdjoin) {
        adjoinPromise = (async () => {
          try {
            const checked = verifyAdjoinResult(await options.runAdjoin({ signal }));
            adjoin.status = checked.status;
            adjoin.result = checked.result;
            restart.status = checked.restartStatus;
            if (checked.status === 'MEASURED') adjoin.detail = 'Governed simulated purchases and the 10,000-recipient fake campaign were verified.';
            if (checked.restartStatus === 'MEASURED') restart.detail = 'The owned worker checkpoint and database restart preserved admitted work.';
            if (isRecord(checked.result?.databaseRestart)) restart.proof = checked.result.databaseRestart;
            if (checked.detail) adjoin.detail = checked.detail;
            if (checked.status !== 'MEASURED') { failure = checked.detail; runController.abort(); }
          }
          catch (error) {
            adjoin.status = 'FAILED';
            restart.status = 'FAILED';
            failureEvidence = sanitizeWorkerFailure(error?.capacityFailure);
            if (failureEvidence) adjoin.failureEvidence = failureEvidence;
            adjoin.detail = 'The capacity operations callback failed before its campaign target.';
            failure = adjoin.detail;
            runController.abort();
          }
          finally { adjoinFinishedPerf = performance.now(); }
        })();
      }
      const burstPromise = (async () => {
        const leadIn = Math.min(5_000, Math.floor(options.durationMs / 3));
        if (!await delay(leadIn, signal)) return;
        for (let round = 0; round < BURST_ROUNDS && !signal.aborted; round += 1) {
          const windowStartedPerf = performance.now();
          if (steadyDeadlinePerf === null || windowStartedPerf >= steadyDeadlinePerf) break;
          const fullWindow = windowStartedPerf + burstWindowMs <= steadyDeadlinePerf;
          const windowDeadlinePerf = Math.min(steadyDeadlinePerf, windowStartedPerf + burstWindowMs);
          await runClients(options.staffSessions.slice(STEADY_STAFF_SESSIONS), windowDeadlinePerf, round + 1);
          const observedMs = Math.max(0, performance.now() - windowStartedPerf);
          const completed = !signal.aborted && fullWindow && performance.now() >= windowDeadlinePerf;
          burstWindows.push({ round: round + 1, requestedMs: burstWindowMs, observedMs: Number(observedMs.toFixed(3)), completed });
          if (completed) burstRoundsCompleted += 1;
          if (round + 1 < BURST_ROUNDS && !await delay(Math.min(5_000, Math.floor(options.durationMs / 6)), signal)) break;
        }
      })();
      await steadyPromise;
      steadyFinishedPerf = performance.now();
      await burstPromise;
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Capacity workload failed.';
    if (options.signal?.aborted) cancelled = true;
  } finally {
    observerStop = true;
    runController.abort();
    await observe;
    // Owned restart/adjoin callbacks receive the same signal and must settle
    // cooperatively before the parent can drop the owned database.
    await adjoinPromise;
    if (options.durationMs === FULL_ACCEPTANCE_DURATION_MS && steadyDeadlinePerf !== null && adjoinFinishedPerf !== null && adjoinFinishedPerf > steadyDeadlinePerf) {
      adjoin.status = 'FAILED_WINDOW';
      restart.status = 'FAILED_WINDOW';
      adjoin.detail = 'The runAdjoin callback did not settle during the full steady-load window.';
    }
    options.signal?.removeEventListener('abort', abort);
  }

  const usableTotal = allMetrics.total - allMetrics.cancelled;
  const errorRate = usableTotal ? allMetrics.errors / usableTotal : 0;
  const searchDetailLatency = histogramSummary(searchDetailMetrics.latency);
  const p95 = searchDetailLatency.p95;
  const p99 = searchDetailLatency.p99;
  const payloadSummary = histogramSummary(allMetrics.payload);
  const shortSmoke = options.durationMs < FULL_ACCEPTANCE_DURATION_MS;
  const targetLatency = p95 !== null && p95 <= 500 && p99 !== null && p99 <= 1_500;
  const targetErrors = usableTotal > 0 && errorRate < 0.001;
  const status = cancelled ? 'CANCELLED' : failure ? 'FAILED_RUN' : shortSmoke ? 'SHORT_SMOKE_ONLY' : 'MEASURED_WITH_GAPS';
  const report = {
    status,
    claim: 'NOT_PRODUCTION_CAPACITY',
    startedAt,
    finishedAt: new Date().toISOString(),
    duration: { requestedMs: options.durationMs, observedMs: Math.max(0, steadyFinishedPerf - steadyStartedPerf), shortSmoke, fullAcceptanceDurationMs: FULL_ACCEPTANCE_DURATION_MS },
    workload: { customers: 10_000, representativeOrders: 10_000, representativeRuns: 10_000, representativeCases: 2_500, representativeEvents: 50_000, mixedReadOperations: ['customer_search', 'customer_detail', 'case_triage', 'run_summary', 'run_events', 'approval_read', 'promotion_preview'], concurrentStaffSessions: STEADY_STAFF_SESSIONS, burstConcurrentSessions: STEADY_STAFF_SESSIONS + BURST_ADDITIONAL_SESSIONS, burstAdditionalSessions: BURST_ADDITIONAL_SESSIONS, burstRounds: BURST_ROUNDS, staffSessionsProvided: options.staffSessions.length, staffIdentities: [...new Set(options.staffSessions.map(session => session.actor))] },
    fixture: { marker: CAPACITY_MARKER, sourceHash: fixtureSourceHash, provenance: options.fixtureProvenance ?? null },
    requests: { total: allMetrics.total, successful: allMetrics.successful, errors: allMetrics.errors, cancelled: allMetrics.cancelled, errorRate, byOperation: Object.fromEntries([...operationMetrics.entries()].map(([operation, metrics]) => [operation, { requests: metrics.total, errors: metrics.errors, cancelled: metrics.cancelled, latencyMs: histogramSummary(metrics.latency), payloadBytes: histogramSummary(metrics.payload), latencyHistogram: histogramBuckets(metrics.latency), payloadHistogram: histogramBuckets(metrics.payload) }])) },
    latency: { searchDetailMs: searchDetailLatency, searchDetailHistogram: histogramBuckets(searchDetailMetrics.latency), targetP95Ms: 500, targetP99Ms: 1_500 },
    payloadBytes: { ...payloadSummary, histogram: histogramBuckets(allMetrics.payload) },
    activeClients: { peak: peakActiveClients, targetSteady: STEADY_STAFF_SESSIONS, targetBurst: STEADY_STAFF_SESSIONS + BURST_ADDITIONAL_SESSIONS },
    burst: { requestedWindowMs: burstWindowMs, roundsRequested: BURST_ROUNDS, roundsCompleted: burstRoundsCompleted, windows: burstWindows },
    errorCodes: Object.fromEntries(errorCounts),
    errorWindows: [...errorWindows.values()].sort((left, right) => left.startedAt.localeCompare(right.startedAt)),
    errorSamples,
    rawSamples: allMetrics.samples,
    rawSamplesTruncated: allMetrics.total > options.maxRawSamples,
    databaseConnections: connectionObservationCount ? { status: 'MEASURED', observationCount: connectionObservationCount, observerErrors: connectionObserverErrors, peakConnections, samples: connectionObservations } : { status: 'UNMEASURED', observerErrors: connectionObserverErrors, reason: options.observeConnections ? 'The owned SQL observer produced no usable observations.' : 'No asynchronous owned SQL observer was supplied.' },
    osResourceProfile: options.resourceProfile ?? { status: 'UNMEASURED', reason: 'No OS resource observer was supplied; CPU/RAM/cost are not inferred.' },
    restart,
    adjoin,
    gates: {
      syntheticFixture: preflightVerified && seeded ? 'ROWS_DECLARED_BY_FIXTURE' : 'UNMEASURED_PREFLIGHT_FAILED',
      searchDetailLatency: targetLatency ? 'PASS' : 'FAIL_OR_UNMEASURED',
      unexpectedErrorRate: targetErrors ? 'PASS' : 'FAIL',
      steadyThirtyMinutes: shortSmoke ? 'UNMEASURED_SHORT_SMOKE' : Math.max(0, steadyFinishedPerf - steadyStartedPerf) >= FULL_ACCEPTANCE_DURATION_MS ? 'MEASURED_DURATION_ONLY' : 'FAILED_OR_UNMEASURED',
      twoByHundredBurst: burstRoundsCompleted === BURST_ROUNDS ? 'MEASURED_SUSTAINED_WINDOWS' : 'UNMEASURED_TARGET_CONFIGURATION',
      browserUsablePage: 'UNMEASURED_CUA_REQUIRED',
      databaseConnections: connectionObservationCount ? 'MEASURED' : 'UNMEASURED_OWNED_SQL_OBSERVER_REQUIRED',
      osResourceProfile: options.resourceProfile?.status === 'MEASURED_LINUX_PROC_SAMPLES' && options.resourceProfile.samples > 0 ? 'MEASURED_LINUX_PROC_SAMPLES' : 'UNMEASURED_OS_PROFILE_REQUIRED',
      workerDatabaseRestart: restart.status,
      purchaseAndCampaignAdjoin: adjoin.status,
    },
    failure,
    failureEvidence,
    cleanupOwner: 'parent-http-harness',
    cleanup: { owner: 'parent-http-harness', seeded },
  };
  return report;
}

export { runRoadmapCapacityHttp };
