/**
 * Provider-free HTTP proof for the bounded Dew Edit promotion overview.
 *
 * This helper exercises only GETs against the additive promotion-preparation
 * route. The caller owns the fictional database, application process, and
 * session headers; this module does not create commerce, campaign, or provider
 * state.
 */
export async function verifyPromotionOverviewHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const endpoint = path => origin + '/api/v1' + path;
  const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

  check(typeof origin === 'string' && origin.length > 0, 'The promotion overview HTTP proof requires an origin.');
  check(typeof jsonRequest === 'function' && typeof dataOf === 'function', 'The promotion overview HTTP proof requires the shared JSON helpers.');
  check(typeof sql === 'function', 'The promotion overview HTTP proof requires the owned SQL helper.');
  check(staffHeaders && managerHeaders && customerHeaders, 'The promotion overview HTTP proof requires staff and customer sessions.');

  const read = async (query, headers, label) => {
    const result = await jsonRequest(endpoint(`/demo/skincare/promotion-overview${query}`), { headers });
    check(result.response.status === 200, `${label} returned HTTP ${result.response.status}.`);
    return dataOf(result, label);
  };

  const expectInvalid = async (query, label) => {
    const result = await jsonRequest(endpoint(`/demo/skincare/promotion-overview${query}`), { headers: staffHeaders });
    check(result.response.status === 400, `${label} returned HTTP ${result.response.status}, expected 400.`);
    check(result.body?.ok === false && result.body?.error?.code === 'INVALID_INPUT', `${label} did not return INVALID_INPUT.`);
    return result;
  };

  const assertBounded = (overview, label) => {
    check(overview && typeof overview === 'object', `${label} did not return an overview object.`);
    check(overview.audience?.total === 12, `${label} did not return the exact seeded audience count of twelve.`);
    check(overview.comparison?.limit === 3 && overview.comparison?.total === 12, `${label} did not return the bounded comparison metadata.`);
    check(Array.isArray(overview.customers) && overview.customers.length <= 3, `${label} exceeded the three-customer preview bound.`);
    check(overview.customers.every(item => Array.isArray(item.recommendations) && item.recommendations.length <= 3), `${label} exceeded the three-recommendation preview bound.`);
    check(!has(overview, 'outcomes') && !has(overview, 'scenarioStartedAt') && !has(overview, 'receipts'), `${label} included recorded outcome or receipt history.`);
  };

  // Keep the fingerprint independent of timestamps and request order. It
  // covers every persisted source family consulted by the bounded projection.
  const stateSql = `select jsonb_build_object(
    'customers',md5(coalesce((select string_agg(id::text||':'||coalesce(name,'')||':'||coalesce(beauty::text,''),'|' order by id::text) from public.customers where org_id='northline'),'')),
    'products',md5(coalesce((select string_agg(id::text||':'||coalesce(beauty::text,''),'|' order by id::text) from public.products where org_id='northline'),'')),
    'orders',md5(coalesce((select string_agg(id::text||':'||customer_id::text||':'||status||':'||quantity::text||':'||total_cents::text,'|' order by id::text) from public.orders where org_id='northline'),'')),
    'consents',md5(coalesce((select string_agg(id::text||':'||customer_id::text||':'||product_id||':'||max_price_cents::text,'|' order by id::text) from public.demo_consents where org_id='northline'),'')),
    'runs',md5(coalesce((select string_agg(id::text||':'||customer_id::text||':'||state||':'||coalesce(receipt_id::text,''),'|' order by id::text) from public.agent_runs where org_id='northline'),'')),
    'receipts',md5(coalesce((select string_agg(id::text||':'||run_id::text||':'||order_id::text||':'||created_at::text||':'||coalesce(dto::text,''),'|' order by id::text) from public.action_receipts where org_id='northline'),'')),
    'events',md5(coalesce((select string_agg(id::text||':'||run_id::text||':'||created_at::text||':'||summary,'|' order by id::text) from public.agent_events where org_id='northline'),'')),
    'inventory',md5(coalesce((select string_agg(id::text||':'||product_id||':'||location_id||':'||qty::text,'|' order by id::text) from public.inventory where org_id='northline'),''))
  );`;
  const beforeReads = sql(stateSql);

  const defaultOverview = await read('', staffHeaders, 'operator promotion overview');
  assertBounded(defaultOverview, 'operator promotion overview');
  check(defaultOverview.customers.length <= 3 && defaultOverview.customers.every(item => item.recommendations.length <= 3), 'The default promotion overview exceeded its preview bounds.');

  const managerOverview = await read('', managerHeaders, 'manager promotion overview');
  assertBounded(managerOverview, 'manager promotion overview');
  check(managerOverview.comparison.limit === 3, 'The manager promotion overview was not staff-readable with the fixed comparison limit.');

  const selectedMaya = await read('?customerId=maya', staffHeaders, 'selected Maya promotion overview');
  assertBounded(selectedMaya, 'selected Maya promotion overview');
  check(selectedMaya.customers.length === 1 && selectedMaya.customers[0]?.customer?.id === 'maya', 'The customerId filter did not return exactly Maya.');

  const withoutPreviews = await read('?includePreviews=false', staffHeaders, 'promotion overview without previews');
  assertBounded(withoutPreviews, 'promotion overview without previews');
  check(withoutPreviews.customers.length === 0, 'includePreviews=false returned customer previews.');

  const customerDenied = await jsonRequest(endpoint('/demo/skincare/promotion-overview'), { headers: customerHeaders });
  check(customerDenied.response.status === 403, `Customer promotion overview returned HTTP ${customerDenied.response.status}, expected 403.`);

  const invalidResults = await Promise.all([
    expectInvalid('?customerId=maya&customerId=jordan&customerId=priya&customerId=noor', 'four customer IDs'),
    expectInvalid('?customerId=maya&customerId=maya', 'duplicate customer IDs'),
    expectInvalid('?unknown=1', 'unknown promotion overview parameter'),
    expectInvalid('?includePreviews=maybe', 'invalid includePreviews value'),
  ]);

  const afterReads = sql(stateSql);
  check(beforeReads === afterReads, 'Promotion overview GET requests changed persisted database state.');

  return {
    status: 'PASS_BOUNDED_PROMOTION_OVERVIEW_HTTP',
    boundedPreviews: true,
    noOutcomeHistory: true,
    readsDoNotMutate: true,
    ownership: { customerStatus: customerDenied.response.status },
    diagnostics: {
      operatorStatus: 200,
      managerStatus: 200,
      customerStatus: customerDenied.response.status,
      audienceTotal: defaultOverview.audience.total,
      defaultCustomers: defaultOverview.customers.length,
      maxRecommendations: Math.max(0, ...defaultOverview.customers.map(item => item.recommendations.length)),
      selectedCustomerCount: selectedMaya.customers.length,
      includePreviewsFalseCount: withoutPreviews.customers.length,
      invalidQueryStatuses: invalidResults.map(result => result.response.status),
    },
  };
}
