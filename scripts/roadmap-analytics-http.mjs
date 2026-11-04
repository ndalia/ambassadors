import { randomUUID } from 'node:crypto';

/**
 * Provider-free HTTP proof for the bounded Dew Edit analytics projection.
 *
 * The caller owns the isolated database and transport. This helper creates
 * three ordinary, governed simulated checkouts for Maya, then exercises only
 * the additive analytics read route. The timestamp update is limited to
 * those newly-created fictional receipts so the page proof covers a
 * microsecond timestamp tie without inserting a non-canonical receipt.
 */
export async function verifyAnalyticsHttp({ origin, jsonRequest, dataOf, staffHeaders, managerHeaders, customerHeaders, sql, quoteLiteral }) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const endpoint = path => origin + '/api/v1' + path;

  check(typeof origin === 'string' && origin.length > 0, 'The analytics HTTP proof requires an origin.');
  check(typeof jsonRequest === 'function' && typeof dataOf === 'function', 'The analytics HTTP proof requires the shared JSON helpers.');
  check(typeof sql === 'function' && typeof quoteLiteral === 'function', 'The analytics HTTP proof requires the owned SQL helpers.');
  check(staffHeaders && managerHeaders && customerHeaders, 'The analytics HTTP proof requires operator, manager, and customer sessions.');

  const read = async (query, headers, label) => {
    const result = await jsonRequest(endpoint(`/demo/skincare/analytics${query}`), { headers });
    check(result.response.status === 200, `${label} returned HTTP ${result.response.status}.`);
    return dataOf(result, label);
  };

  const expectError = async (query, headers, status, label) => {
    const result = await jsonRequest(endpoint(`/demo/skincare/analytics${query}`), { headers });
    check(result.response.status === status, `${label} returned HTTP ${result.response.status}, expected ${status}.`);
    check(result.body?.ok === false && result.body?.error?.code, `${label} did not return the structured API error envelope.`);
    return result;
  };

  const product = JSON.parse(sql(`select coalesce((select jsonb_build_object(
    'id',p.id,'priceCents',p.price_cents
  ) from public.products p where p.org_id='northline' and p.id='dew-cleanser'),'null'::jsonb);`));
  check(product?.id === 'dew-cleanser' && Number.isSafeInteger(product.priceCents) && product.priceCents > 0,
    'The analytics proof could not resolve the seeded Dew cleanser price.');

  const receiptIds = [];
  const purchaseKeys = [];
  for (let index = 0; index < 3; index += 1) {
    const marker = `roadmap-analytics-http-${randomUUID()}`;
    const consentKey = `${marker}-consent`;
    const orderKey = `${marker}-order`;
    purchaseKeys.push(orderKey);
    const mutationHeaders = { ...customerHeaders, origin };
    const consentResult = await jsonRequest(endpoint('/consents'), {
      method: 'POST', headers: mutationHeaders,
      json: { customerId: 'maya', productId: product.id, maxPriceCents: product.priceCents, idempotencyKey: consentKey },
    });
    check(consentResult.response.status === 200, `Governed analytics consent ${index + 1} returned HTTP ${consentResult.response.status}.`);
    const consent = dataOf(consentResult, `governed analytics consent ${index + 1}`);
    check(typeof consent.authorizationToken === 'string' && consent.authorizationToken.length >= 32,
      `Governed analytics consent ${index + 1} did not return an authorization token.`);

    const orderResult = await jsonRequest(endpoint('/orders'), {
      method: 'POST', headers: mutationHeaders,
      json: { customerId: 'maya', productId: product.id, qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: orderKey },
    });
    check(orderResult.response.status === 200, `Governed analytics order ${index + 1} returned HTTP ${orderResult.response.status}; expected a completed simulated order.`);
    const order = dataOf(orderResult, `governed analytics order ${index + 1}`);
    check(order.run?.state === 'completed' && order.orderId && order.receipt?.id
      && order.receipt.status === 'completed' && order.receipt.simulated === true
      && order.receipt.productId === product.id && order.receipt.totalCents === product.priceCents,
    `Governed analytics order ${index + 1} did not return a canonical completed receipt.`);
    receiptIds.push(order.receipt.id);
  }

  check(new Set(receiptIds).size === 3, 'The analytics fixture did not create three distinct canonical receipt IDs.');
  // Nonzero microseconds survive PostgreSQL's trailing-zero timestamp formatting.
  const tieAt = JSON.parse(sql(`select to_jsonb(to_char((date_trunc('milliseconds',clock_timestamp()) - interval '1 millisecond' + interval '123 microseconds') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') || '+00:00');`));
  check(typeof tieAt === 'string' && /\.\d{6}(?:Z|[+-]\d\d:\d\d)$/.test(tieAt), 'The analytics fixture timestamp did not retain microsecond precision.');
  const receiptList = receiptIds.map(id => `${quoteLiteral(id)}::uuid`).join(',');
  const updatedReceiptCount = sql(`update public.action_receipts
    set created_at=${quoteLiteral(tieAt)}::timestamptz,
        dto=jsonb_set(dto,'{completedAt}',to_jsonb(${quoteLiteral(tieAt)}::timestamptz))
   where org_id='northline' and id in (${receiptList});
   select count(*) from public.action_receipts where org_id='northline' and id in (${receiptList}) and created_at=${quoteLiteral(tieAt)}::timestamptz;`);
  check(updatedReceiptCount === '3', 'The analytics fixture did not bind all three canonical receipts to the microsecond tie.');

  const stateSql = `select jsonb_build_object(
    'orders',md5(coalesce((select string_agg(id::text||':'||status||':'||quantity::text||':'||total_cents::text,'|' order by id) from public.orders where org_id='northline'),'')),
    'receipts',md5(coalesce((select string_agg(id::text||':'||run_id::text||':'||order_id::text||':'||created_at::text,'|' order by id) from public.action_receipts where org_id='northline'),'')),
    'consents',md5(coalesce((select string_agg(id::text||':'||customer_id||':'||product_id||':'||max_price_cents::text,'|' order by id) from public.demo_consents where org_id='northline'),'')),
    'runs',md5(coalesce((select string_agg(id::text||':'||state||':'||coalesce(receipt_id::text,''),'|' order by id) from public.agent_runs where org_id='northline'),'')),
    'inventory',md5(coalesce((select string_agg(id||':'||qty::text,'|' order by id) from public.inventory where org_id='northline'),''))
  );`;
  const beforeReads = sql(stateSql);

  const operatorDefault = await read('', staffHeaders, 'operator analytics default page');
  check(operatorDefault.receipts?.limit === 6 && operatorDefault.receipts.items.length <= 6,
    'The analytics default page did not advertise the bounded limit of six.');
  check(operatorDefault.receipts.total === operatorDefault.totals.completedOrders
    && operatorDefault.receipts.total >= 3, 'The analytics default page did not expose its exact completed-order count.');
  check(operatorDefault.days?.length === 7, 'The analytics default page did not return seven UTC day buckets.');

  const operatorLimitOne = await read('?limit=1', staffHeaders, 'operator analytics limit-one page');
  const managerLimitTwenty = await read('?limit=20', managerHeaders, 'manager analytics maximum page');
  check(operatorLimitOne.receipts.limit === 1 && operatorLimitOne.receipts.items.length === 1,
    'The analytics limit-one page was not bounded to one receipt.');
  check(managerLimitTwenty.receipts.limit === 20 && managerLimitTwenty.receipts.items.length === 3 && managerLimitTwenty.receipts.nextCursor === null,
    'The analytics maximum page did not return all three bounded fixture receipts.');
  check(JSON.stringify(operatorLimitOne.totals) === JSON.stringify(operatorDefault.totals)
    && JSON.stringify(managerLimitTwenty.totals) === JSON.stringify(operatorDefault.totals)
    && JSON.stringify(operatorLimitOne.audience) === JSON.stringify(operatorDefault.audience)
    && JSON.stringify(managerLimitTwenty.days) === JSON.stringify(operatorDefault.days),
  'Analytics aggregates or UTC buckets changed with page size or staff role.');

  const traversed = [];
  let cursor = null;
  let firstPaged;
  for (let pageNumber = 0; pageNumber < 6; pageNumber += 1) {
    const query = cursor ? `?limit=1&cursor=${encodeURIComponent(cursor)}` : '?limit=1';
    const page = await read(query, staffHeaders, `analytics receipt page ${pageNumber + 1}`);
    firstPaged ??= page;
    check(page.receipts.limit === 1 && page.receipts.items.length <= 1 && page.receipts.total === firstPaged.receipts.total,
      'Analytics receipt pages changed their bound or exact total.');
    check(JSON.stringify(page.totals) === JSON.stringify(firstPaged.totals)
      && JSON.stringify(page.days) === JSON.stringify(firstPaged.days), 'Analytics cursor pages changed their anchored aggregate snapshot.');
    traversed.push(...page.receipts.items);
    cursor = page.receipts.nextCursor;
    if (!cursor) break;
    check(pageNumber < 5, 'The analytics receipt cursor did not terminate within the bounded fixture.');
  }
  check(firstPaged && traversed.length === firstPaged.receipts.total && traversed.length === 3
    && new Set(traversed.map(item => item.id)).size === traversed.length,
  'Analytics receipt traversal lost, repeated, or miscounted canonical receipts.');
  check(new Set(traversed.map(item => item.completedAt)).size === 1 && /\.\d{6}/.test(traversed[0].completedAt),
    'Analytics receipt traversal did not preserve the exact microsecond timestamp tie.');
  const expectedIds = [...receiptIds].sort((left, right) => right < left ? -1 : right > left ? 1 : 0);
  check(JSON.stringify(traversed.map(item => item.id)) === JSON.stringify(expectedIds),
    'Analytics receipt traversal did not apply the descending timestamp/id order.');
  const firstCursor = operatorLimitOne.receipts.nextCursor;
  check(firstCursor, 'The analytics limit-one page did not return a cursor for the second receipt.');
  const decodedCursor = JSON.parse(Buffer.from(firstCursor, 'base64url').toString('utf8'));
  check(decodedCursor.after?.createdAt === operatorLimitOne.receipts.items[0]?.completedAt
    && /\.\d{6}/.test(decodedCursor.after.createdAt), 'The analytics cursor lost the source receipt microseconds.');

  const denied = await expectError('?limit=1', customerHeaders, 403, 'customer analytics access');
  check(denied.body.error.code === 'UNAUTHORIZED', 'Customer analytics denial used an unexpected error code.');
  for (const query of ['?limit=0', '?limit=21', '?limit=01', '?limit=1&limit=2', '?offset=1', '?cursor=bad']) {
    const invalid = await expectError(query, staffHeaders, 400, `invalid analytics query ${query}`);
    check(invalid.body.error.code === 'INVALID_INPUT', `Invalid analytics query ${query} used an unexpected error code.`);
  }

  const serialized = JSON.stringify({ operatorDefault, operatorLimitOne, managerLimitTwenty, traversed });
  for (const privateField of ['customerId', 'contactId', 'contactDigest', 'providerPayload', 'authorizationToken', 'chat_hash', 'bot_digest']) {
    check(!serialized.includes(privateField), `The analytics projection leaked private field ${privateField}.`);
  }
  check(!serialized.includes('maya'), 'The analytics projection leaked a private customer identifier.');

  const afterReads = sql(stateSql);
  check(beforeReads === afterReads, 'Analytics GET requests changed persisted commerce, consent, receipt, run, or inventory state.');
  return {
    status: 'PASS_SKINCARE_ANALYTICS_HTTP',
    simulatedPurchases: 3,
    purchaseKeys,
    realMoney: false,
    providerSend: false,
    totalsIndependentOfPage: true,
    sevenUtcDays: true,
    receiptTraversal: true,
    privacyRedacted: true,
    readsDoNotMutate: true,
    ownership: { customerStatus: denied.response.status },
    exactAggregatesIndependentOfLimit: true,
    pagedReceipts: traversed.length,
    exactMicrosecondTies: true,
    roles: { operator: 200, manager: 200, customer: denied.response.status, invalidQuery: 400 },
  };
}
