import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function redactedToolData(result, label) {
  const value = result?.structuredContent;
  check(value && typeof value === 'object', `${label} returned no structured MCP result.`);
  if (result.isError === true || value.ok !== true) {
    const code = value.error && typeof value.error === 'object' && typeof value.error.code === 'string' ? ` (${value.error.code})` : '';
    throw new Error(`${label} failed${code}.`);
  }
  check(value.data && typeof value.data === 'object', `${label} returned no data.`);
  return value.data;
}

function parseJson(value, label) {
  try {
    return JSON.parse(String(value));
  } catch {
    throw new Error(`${label} did not return JSON.`);
  }
}

function createConnection(endpoint, token, requestOrigin) {
  const statuses = [];
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (requestOrigin) headers.origin = requestOrigin;
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers },
    fetch: async (input, init) => {
      const timeout = AbortSignal.timeout(15_000);
      const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
      const response = await fetch(input, { ...init, signal });
      statuses.push(response.status);
      return response;
    },
  });
  const client = new Client(
    { name: 'ambassadors-roadmap-catalog-search-proof', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  return { client, transport, statuses };
}

async function closeConnection(connection) {
  try { await connection.client.close(); } catch { /* failed authorization has no open client session */ }
  try { await connection.transport.close(); } catch { /* transport cleanup is best effort */ }
}

function validateOrigin(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('The catalog HTTP proof requires a valid origin.'); }
  check(['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
    && !parsed.pathname.replace(/\/$/, '') && !parsed.search && !parsed.hash,
  'The catalog HTTP proof origin must be a bare HTTP(S) origin.');
  return parsed.origin;
}

function validateCatalogPage(page, label) {
  check(page.simulated === true, `${label} was not marked simulated.`);
  check(Number.isInteger(page.total) && page.total >= 0, `${label} returned an invalid total.`);
  check(Number.isInteger(page.offset) && page.offset >= 0, `${label} returned an invalid offset.`);
  check(Array.isArray(page.products), `${label} returned an invalid product page.`);
  check(page.products.every(product => product && typeof product.id === 'string' && typeof product.name === 'string'), `${label} returned an invalid product identity.`);
  check(new Set(page.products.map(product => product.id)).size === page.products.length, `${label} repeated a product identity.`);
  return page;
}

function commerceSnapshot(sql) {
  return parseJson(sql(`select jsonb_build_object(
    'orders',(select count(*) from public.orders),
    'actionReceipts',(select count(*) from public.action_receipts),
    'mutationReceipts',(select count(*) from public.mutation_receipts),
    'inventoryFingerprint',md5(coalesce((select string_agg(id||':'||qty::text,'|' order by id) from public.inventory),''))
  );`), 'commerce snapshot');
}

/**
 * Verifies the bounded catalog_search MCP read against the caller's already
 * prepared disposable HTTP fixture. The caller owns the database lifecycle;
 * this helper only removes the product IDs it inserts.
 */
export async function verifyCatalogSearchHttp({ origin, agentToken, sql, quoteLiteral }) {
  check(typeof origin === 'string' && typeof agentToken === 'string' && agentToken.length >= 32
    && typeof sql === 'function' && typeof quoteLiteral === 'function', 'Catalog HTTP proof inputs are incomplete.');
  const baseOrigin = validateOrigin(origin);
  const endpoint = new URL('/api/mcp', baseOrigin);
  const marker = `catalog-http-${randomUUID().replaceAll('-', '')}`;
  const fixtureProducts = [
    { id: `${marker}-percent`, name: `Catalog probe ${marker}%`, tag: `tag-${marker}%` },
    { id: `${marker}-underscore`, name: `Catalog probe ${marker}_`, tag: `tag-${marker}_` },
    { id: `${marker}-tie`, name: `Catalog probe ${marker} tie`, tag: `tag-${marker}` },
  ];
  const fixtureIds = fixtureProducts.map(product => product.id);
  const fixtureIdList = fixtureIds.map(id => quoteLiteral(id)).join(',');
  const baselineCommerce = commerceSnapshot(sql);
  const baselineTelemetry = Number(sql("select count(*) from public.agent_events where org_id='northline' and event_type='tool_called' and tool_name='catalog_search';"));
  check(Number.isInteger(baselineTelemetry) && baselineTelemetry >= 0, 'The catalog telemetry baseline was invalid.');

  try {
    const values = fixtureProducts.map(product => `(${quoteLiteral(product.id)},'northline',${quoteLiteral(product.name)},'Catalog','black',array[${quoteLiteral(product.tag)}]::text[],1200,false)`).join(',');
    sql(`insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values ${values};`);

    const expectedTotal = Number(sql("select count(*) from public.products where org_id='northline';"));
    const expectedFirstTwo = parseJson(sql(`select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id),'[]'::jsonb)
      from (select id,name from public.products where org_id='northline' order by name,id limit 2) page;`), 'catalog ordering query');
    check(Number.isInteger(expectedTotal) && expectedTotal >= fixtureProducts.length, 'The catalog SQL total was invalid.');
    check(Array.isArray(expectedFirstTwo) && expectedFirstTwo.length === 2, 'The catalog SQL ordering page was invalid.');

    const unauthenticated = createConnection(endpoint, undefined, baseOrigin);
    try {
      await unauthenticated.client.connect(unauthenticated.transport).then(
        () => { throw new Error('The MCP catalog route accepted a request without authority.'); },
        () => undefined,
      );
      check(unauthenticated.statuses.includes(401), 'The MCP catalog route did not reject missing authority with HTTP 401.');
    } finally {
      await closeConnection(unauthenticated);
    }

    const crossOrigin = createConnection(endpoint, agentToken, 'https://catalog-cross-origin.invalid');
    try {
      await crossOrigin.client.connect(crossOrigin.transport).then(
        () => { throw new Error('The MCP catalog route accepted a cross-origin request.'); },
        () => undefined,
      );
      check(crossOrigin.statuses.includes(401), 'The MCP catalog route did not reject cross-origin authority with HTTP 401.');
    } finally {
      await closeConnection(crossOrigin);
    }

    const authorized = createConnection(endpoint, agentToken, baseOrigin);
    try {
      await authorized.client.connect(authorized.transport).catch(() => {
        throw new Error('The MCP catalog client could not negotiate with the authorized HTTP route.');
      });
      const discovery = await authorized.client.listTools();
      check(discovery.tools.some(tool => tool.name === 'catalog_search'), 'MCP discovery did not expose catalog_search.');

      const empty = validateCatalogPage(redactedToolData(await authorized.client.callTool({
        name: 'catalog_search', arguments: { query: '', limit: 2, offset: 0 },
      }), 'Empty catalog search'), 'Empty catalog search');
      check(empty.total === expectedTotal && empty.offset === 0 && empty.products.length === 2
        && empty.hasMore === (expectedTotal > 2)
        && JSON.stringify(empty.products.map(product => ({ id: product.id, name: product.name }))) === JSON.stringify(expectedFirstTwo),
      'The empty catalog page did not preserve the exact SQL count or name/id ordering.');

      const percent = validateCatalogPage(redactedToolData(await authorized.client.callTool({
        name: 'catalog_search', arguments: { query: `${marker}%`, limit: 30, offset: 0 },
      }), 'Literal percent catalog search'), 'Literal percent catalog search');
      check(percent.total === 1 && percent.products.length === 1 && percent.products[0].id === fixtureProducts[0].id,
        'The catalog search treated literal percent input as a wildcard or lost its fixture row.');

      const underscore = validateCatalogPage(redactedToolData(await authorized.client.callTool({
        name: 'catalog_search', arguments: { query: `${marker}_`, limit: 30, offset: 0 },
      }), 'Literal underscore catalog search'), 'Literal underscore catalog search');
      check(underscore.total === 1 && underscore.products.length === 1 && underscore.products[0].id === fixtureProducts[1].id,
        'The catalog search treated literal underscore input as a wildcard or lost its fixture row.');

      const whitespace = validateCatalogPage(redactedToolData(await authorized.client.callTool({
        name: 'catalog_search', arguments: { query: `\t${marker.toUpperCase()}\n`, limit: 30, offset: 0 },
      }), 'Whitespace catalog search'), 'Whitespace catalog search');
      check(whitespace.total === fixtureProducts.length && whitespace.products.length === fixtureProducts.length,
        'The catalog search did not preserve JavaScript whitespace normalization.');

      const afterTelemetry = Number(sql("select count(*) from public.agent_events where org_id='northline' and event_type='tool_called' and tool_name='catalog_search';"));
      check(afterTelemetry === baselineTelemetry + 4, 'Catalog search read telemetry was not recorded exactly once per authorized read.');
    } finally {
      await closeConnection(authorized);
    }

    const afterCommerce = commerceSnapshot(sql);
    check(JSON.stringify(afterCommerce) === JSON.stringify(baselineCommerce), 'Catalog search changed orders, receipts, or inventory.');
    return {
      status: 'PASS_CATALOG_SEARCH_HTTP',
      protocolVersion: '2026-07-28',
      emptyQueryExactTotal: true,
      stableNameIdOrdering: true,
      literalPercent: true,
      literalUnderscore: true,
      javascriptWhitespaceNormalization: true,
      unauthorizedRequestRejected: true,
      crossOriginRejected: true,
      readTelemetryRecorded: true,
      commerceUnchanged: true,
      syntheticProductCount: fixtureProducts.length,
      fixtureCleanup: 'caller-owned-database-or-explicit-fixture-ids',
    };
  } finally {
    sql(`delete from public.products where org_id='northline' and id in (${fixtureIdList});`);
  }
}
