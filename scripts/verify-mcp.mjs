import { randomUUID } from 'node:crypto';
import { Client, ProtocolError, ProtocolErrorCode, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const purchaseMode = process.argv.slice(2);
const rawBaseUrl = process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3008';
const agentToken = process.env.AMBASSADORS_AGENT_TOKEN;
const sensitiveValues = [agentToken].filter(Boolean);

function fail(message) {
  throw new Error(message);
}

function ensure(condition, message) {
  if (!condition) fail(message);
}

function structured(result, label) {
  const value = result?.structuredContent;
  if (!value || typeof value !== 'object') fail(`${label} returned no structured MCP result.`);
  return value;
}

function toolData(result, label) {
  const value = structured(result, label);
  if (result.isError === true || value.ok !== true) {
    const code = typeof value.error?.code === 'string' ? ` (${value.error.code})` : '';
    fail(`${label} failed${code}.`);
  }
  return value.data;
}

function toolDenied(result) {
  const value = result?.structuredContent;
  return result?.isError === true || (value && typeof value === 'object' && value.ok === false);
}

function parseBaseUrl() {
  let value;
  try {
    value = new URL(rawBaseUrl);
  } catch {
    fail('AMBASSADORS_DEMO_URL must be a valid HTTP or HTTPS URL.');
  }
  ensure(['http:', 'https:'].includes(value.protocol) && !value.username && !value.password && !value.search && !value.hash,
    'AMBASSADORS_DEMO_URL must contain only the demo server origin.');
  return value;
}

function isLocalHost(host) {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host.toLowerCase());
}

function createClient(endpoint, token) {
  const statuses = [];
  const transport = new StreamableHTTPClientTransport(endpoint, {
    ...(token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : {}),
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      statuses.push(response.status);
      return response;
    },
  });
  const client = new Client({ name: 'ambassadors-mcp-smoke', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  return { client, transport, statuses };
}

async function closeClient(connection) {
  try { await connection.client.close(); } catch { /* no open session after a failed handshake */ }
  try { await connection.transport.close(); } catch { /* the transport may already be closed */ }
}

async function postJson(base, path, body, cookie) {
  let response;
  try {
    response = await fetch(new URL(path, base.origin), {
      method: 'POST',
      headers: {
        origin: base.origin,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    fail(`${path} could not reach the local demo server.`);
  }
  let result;
  try {
    result = await response.json();
  } catch {
    fail(`${path} returned an invalid JSON response.`);
  }
  if (!response.ok || result?.ok !== true) {
    const code = typeof result?.error?.code === 'string' ? ` (${result.error.code})` : '';
    fail(`${path} failed${code}.`);
  }
  return { data: result.data, response };
}

async function verifyNoAuthorization(endpoint) {
  const connection = createClient(endpoint);
  try {
    try {
      await connection.client.connect(connection.transport);
    } catch { /* the expected 401 is reported by the MCP HTTP route */ }
    ensure(connection.statuses.includes(401), 'The MCP route did not reject a request without bearer authorization.');
  } finally {
    await closeClient(connection);
  }
}

async function verifyForgedInputs(client) {
  let rejected = false;
  try {
    const result = await client.callTool({
      name: 'create_simulated_order',
      arguments: {
        productId: 'tee-black-01',
        qty: 1,
        authorizationToken: 'unusable-consent-placeholder-token-0000',
        idempotencyKey: `verify-forged-${randomUUID()}`,
        customerId: 'jordan',
        priceCents: 1,
        agentId: 'manager_demo',
      },
    });
    const value = result?.structuredContent;
    const validationText = result?.content?.some(item => item.type === 'text'
      && /input validation error/i.test(item.text)
      && /unrecognized keys:/i.test(item.text));
    rejected = (result.isError === true && value?.ok === false && value.error?.code === 'INVALID_INPUT')
      || (result.isError === true && validationText === true);
  } catch (error) {
    rejected = error instanceof ProtocolError && error.code === ProtocolErrorCode.InvalidParams;
  }
  ensure(rejected, 'The MCP tool accepted forged customer or price fields.');
}

async function verifyPurchase(base, client, product, inventory) {
  ensure(base.protocol === 'http:' && isLocalHost(base.hostname), 'Purchase mode is restricted to the local HTTP demo server.');
  ensure(product.priceCents === 3200, 'The seeded tee-black-01 price is not 3200 cents.');
  ensure(inventory.locations.some(location => Number(location.qty) > 0), 'tee-black-01 has no available inventory for the purchase smoke.');

  const session = await postJson(base, '/api/v1/demo/session', { persona: 'maya' });
  const setCookie = session.response.headers.get('set-cookie');
  const cookie = setCookie?.split(';', 1)[0];
  ensure(typeof cookie === 'string' && cookie.startsWith('ambassadors_demo_session='), 'The Maya demo session did not return its local cookie.');

  const consent = await postJson(base, '/api/v1/consents', {
    customerId: 'maya',
    productId: product.id,
    maxPriceCents: 3200,
    idempotencyKey: `verify-mcp-consent-${randomUUID()}`,
  }, cookie);
  const authorizationToken = consent.data?.authorizationToken;
  ensure(typeof authorizationToken === 'string' && authorizationToken.length >= 32, 'The local consent endpoint did not issue a scoped approval token.');
  sensitiveValues.push(authorizationToken);

  const purchaseInput = {
    productId: product.id,
    qty: 1,
    authorizationToken,
    idempotencyKey: `verify-mcp-order-${randomUUID()}`,
  };
  const result = await client.callTool({ name: 'create_simulated_order', arguments: purchaseInput });
  const data = toolData(result, 'The consented simulated order');
  const receipt = data?.receipt;
  ensure(receipt?.simulated === true && receipt.status === 'completed'
    && receipt.totalCents === 3200 && receipt.productId === product.id,
  'The MCP order did not return a completed simulated receipt for 3200 cents.');

  const replay = await client.callTool({ name: 'create_simulated_order', arguments: purchaseInput });
  const replayData = toolData(replay, 'The idempotent order replay');
  ensure(replayData.receipt?.id === receipt.id && replayData.orderId === data.orderId
    && replayData.run?.id === data.run?.id,
  'Reusing the purchase idempotency key did not replay the same receipt.');

  const secondUse = await client.callTool({
    name: 'create_simulated_order',
    arguments: { ...purchaseInput, idempotencyKey: `verify-mcp-second-use-${randomUUID()}` },
  });
  const secondUseResult = secondUse.structuredContent;
  ensure(toolDenied(secondUse) && secondUseResult?.error?.code === 'CONSENT_REQUIRED',
    'The one-time consent was accepted again with a new idempotency key.');

  return {
    simulated: true,
    totalCents: receipt.totalCents,
    receiptId: receipt.id,
    replayedSameReceipt: true,
    secondConsentUseDenied: true,
  };
}

async function main() {
  ensure(purchaseMode.length <= 1 && (purchaseMode.length === 0 || purchaseMode[0] === '--purchase'),
    'Usage: node scripts/verify-mcp.mjs [--purchase]');
  ensure(typeof agentToken === 'string' && agentToken.length >= 32, 'Set AMBASSADORS_AGENT_TOKEN to the server-configured delegation token.');

  const base = parseBaseUrl();
  const endpoint = new URL('/api/mcp', base.origin);
  await verifyNoAuthorization(endpoint);

  const connection = createClient(endpoint, agentToken);
  try {
    try {
      await connection.client.connect(connection.transport);
    } catch {
      fail('The MCP client could not negotiate with the server using the configured delegation.');
    }

    const discovery = await connection.client.listTools();
    ensure(connection.client.getNegotiatedProtocolVersion() === '2026-07-28',
      'The MCP client did not negotiate protocol revision 2026-07-28.');
    const tools = discovery.tools.map(tool => tool.name).sort();
    ensure(JSON.stringify(tools) === JSON.stringify(['catalog_search', 'create_simulated_order', 'inventory_check']),
      'MCP discovery did not return the three expected tools.');

    const catalogResult = await connection.client.callTool({
      name: 'catalog_search',
      arguments: { query: 'Essential Rib Tee', limit: 5, offset: 0 },
    });
    const catalog = toolData(catalogResult, 'Catalog search');
    const product = catalog.products?.find(item => item.id === 'tee-black-01');
    ensure(product && Number.isInteger(product.priceCents) && product.priceCents > 0,
      'Catalog search did not return the current tee-black-01 server price.');

    const inventoryResult = await connection.client.callTool({
      name: 'inventory_check',
      arguments: { productId: product.id },
    });
    const inventory = toolData(inventoryResult, 'Inventory check');
    ensure(inventory.productId === product.id && Array.isArray(inventory.locations)
      && inventory.locations.some(location => location.locationId === 'ONLINE')
      && inventory.locations.some(location => location.locationId === 'SF-STORE'),
    'Inventory check did not return both configured locations.');

    await verifyForgedInputs(connection.client);
    const summary = {
      status: 'PASSED',
      mode: purchaseMode.length ? 'purchase' : 'read_only',
      protocolVersion: connection.client.getNegotiatedProtocolVersion(),
      tools,
      catalog: { productId: product.id, serverPriceCents: product.priceCents },
      inventoryLocations: inventory.locations.map(location => ({ locationId: location.locationId, qty: location.qty })),
      unauthorizedRequestRejected: true,
      forgedIdentityAndPriceRejected: true,
    };
    if (purchaseMode.length) summary.purchase = await verifyPurchase(base, connection.client, product, inventory);
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } finally {
    await closeClient(connection);
  }
}

try {
  await main();
} catch (error) {
  let message = error instanceof Error ? error.message : 'MCP verification failed.';
  for (const value of sensitiveValues) message = message.replaceAll(value, '[redacted]');
  message = message.slice(0, 300);
  process.stderr.write(`${JSON.stringify({ status: 'FAILED', error: message })}\n`);
  process.exitCode = 1;
}
