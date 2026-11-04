import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, ProtocolError, ResourceNotFoundError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { POST } from '../../src/app/api/mcp/route';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  rpc: vi.fn(),
  getCatalog: vi.fn(),
  searchCatalogPage: vi.fn(),
  getCustomer: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  getDb: mocks.getDb,
  rpc: mocks.rpc,
  ORG_ID: 'northline',
}));

vi.mock('../../src/server/repositories/reads', () => ({
  getCatalog: mocks.getCatalog,
  searchCatalogPage: mocks.searchCatalogPage,
  getCustomer: mocks.getCustomer,
}));

const endpoint = new URL('http://localhost:3007/api/mcp');
const agentToken = 'external-demo-token-only-at-least-32-characters';
const legacyDelegationToken = `amb_${'a'.repeat(64)}`;
const consentToken = 'scoped-customer-consent-token-at-least-32-characters';
const unapprovedJordanTaskId = '11111111-1111-4111-8111-111111111111';
const guessedExportId = '22222222-2222-4222-8222-222222222222';
const product = {
  id: 'denim-wide-01',
  name: 'Wide Leg Denim',
  category: 'Denim',
  color: 'navy',
  tags: ['wide-leg', 'classic'],
  priceCents: 8900,
  isSale: true,
  imageHint: 'navy Denim',
};
const completedAttempt = {
  run: { id: 'run-mcp-1', customerId: 'maya', state: 'completed', task: 'Create a simulated order', events: [] },
  orderId: 'order-mcp-1',
  receipt: {
    id: 'receipt-mcp-1',
    runId: 'run-mcp-1',
    kind: 'simulated_order',
    completedAt: '2026-10-26T12:00:00.000Z',
    simulated: true,
    totalCents: 8900,
    status: 'completed',
    productId: product.id,
  },
};

type ActiveClient = { client: Client; transport: StreamableHTTPClientTransport };
const activeClients: ActiveClient[] = [];
const routeStatuses: number[] = [];

function clientFor(bearer?: string, legacy = false): ActiveClient {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    ...(bearer ? { requestInit: { headers: { authorization: `Bearer ${bearer}` } } } : {}),
    fetch: async (input, init) => {
      const response = await POST(new Request(input, init));
      routeStatuses.push(response.status);
      return response;
    },
  });
  const client = new Client({ name: 'ambassadors-mcp-interoperability-test', version: '1.0.0' }, { versionNegotiation: { mode: legacy ? 'legacy' : { pin: '2026-07-28' } } });
  const active = { client, transport };
  activeClients.push(active);
  return active;
}

function rpcCalls(name: string): Array<[string, Record<string, unknown>]> {
  return (mocks.rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>).filter(([called]) => called === name);
}

async function expectResourceNotFound(client: Client, uri: string): Promise<void> {
  const error = await client.readResource({ uri }).then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ResourceNotFoundError);
  expect(error).toMatchObject({ code: -32602, data: { uri } });
}

async function expectToolUnavailable(client: Client, name: string, args: Record<string, unknown>): Promise<void> {
  const error = await client.callTool({ name, arguments: args }).then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ProtocolError);
  expect(error).toMatchObject({
    code: -32602,
    message: `Tool ${name} not found`,
  });
}

beforeEach(() => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
  vi.stubEnv('AMBASSADORS_AGENT_TOKEN', agentToken);
  vi.stubEnv('AMBASSADORS_AGENT_CUSTOMER_ID', 'maya');
  vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', new Date(Date.now() + 60 * 60 * 1000).toISOString());
  vi.stubEnv('AMBASSADORS_AGENT_ALLOW_PURCHASES', 'false');

  const inventoryQuery = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn().mockResolvedValue({
      data: [{ location_id: 'ONLINE', qty: 0 }, { location_id: 'SF-STORE', qty: 3 }],
      error: null,
    }),
  };
  inventoryQuery.select.mockReturnValue(inventoryQuery);
  inventoryQuery.eq.mockReturnValue(inventoryQuery);
  mocks.getDb.mockReturnValue({ from: vi.fn(() => inventoryQuery) });
  mocks.getCatalog.mockResolvedValue([product]);
  mocks.searchCatalogPage.mockResolvedValue({ products: [product], total: 1, offset: 0, hasMore: false, simulated: true });
  mocks.getCustomer.mockResolvedValue({
    id: 'maya', name: 'Maya Chen', preferredStyles: ['minimal', 'wide-leg'],
    preferredColors: ['cream', 'navy'], size: 'M', budgetCents: 15000, consented: true,
  });
  mocks.rpc.mockImplementation(async (name: string) => name === 'ambassadors_agent_order' ? completedAttempt : 'event-mcp-id');
  routeStatuses.length = 0;
});

afterEach(async () => {
  await Promise.all(activeClients.splice(0).map(async ({ client, transport }) => {
    try { await client.close(); } catch { /* failed authentication has no open session */ }
    try { await transport.close(); } catch { /* close is best-effort after failed connect */ }
  }));
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('official MCP Streamable HTTP interoperability', () => {
  it('retains stateless compatibility with a 2025-era SDK handshake', async () => {
    const { client, transport } = clientFor(agentToken, true);
    await client.connect(transport);
    expect(client.getNegotiatedProtocolVersion()).toBe('2025-11-25');
    expect((await client.listTools()).tools).toHaveLength(3);
  });
  it('negotiates, discovers all tools, and calls catalog and inventory through the real route', async () => {
    const { client, transport } = clientFor(agentToken);
    await client.connect(transport);

    const discovery = await client.listTools();
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
    expect(discovery.tools.map(tool => tool.name).sort()).toEqual([
      'catalog_search',
      'create_simulated_order',
      'inventory_check',
    ]);

    const catalogResult = await client.callTool({
      name: 'catalog_search',
      arguments: { query: 'wide', limit: 5, offset: 0 },
    });
    expect(catalogResult.isError).not.toBe(true);
    expect(catalogResult.structuredContent).toMatchObject({
      ok: true,
      data: { products: [product], total: 1, simulated: true },
    });

    const inventoryResult = await client.callTool({
      name: 'inventory_check',
      arguments: { productId: product.id },
    });
    expect(inventoryResult.structuredContent).toMatchObject({
      ok: true,
      data: {
        productId: product.id,
        locations: [{ locationId: 'ONLINE', qty: 0 }, { locationId: 'SF-STORE', qty: 3 }],
        simulated: true,
      },
    });
    expect(rpcCalls('ambassadors_emit_event').map(([, args]) => args.p_tool_name).sort()).toEqual([
      'catalog_search',
      'inventory_check',
    ]);
  });

  it('discovers the fixed private customer profile resource without adding tools', async () => {
    const { client, transport } = clientFor(agentToken);
    await client.connect(transport);

    const [resources, tools] = await Promise.all([client.listResources(), client.listTools()]);
    expect(resources.resources.map(resource => resource.uri)).toEqual(['ambassadors://customer/profile']);
    expect(tools.tools.map(tool => tool.name).sort()).toEqual([
      'catalog_search', 'create_simulated_order', 'inventory_check',
    ]);

    const result = await client.readResource({ uri: 'ambassadors://customer/profile' });
    expect(result.contents).toHaveLength(1);
    expect(result.contents[0]).toMatchObject({ uri: 'ambassadors://customer/profile', mimeType: 'application/json' });
    const profile = JSON.parse((result.contents[0] as { text: string }).text);
    expect(profile).toEqual({
      customerId: 'maya',
      preferredStyles: ['minimal', 'wide-leg'],
      preferredColors: ['cream', 'navy'],
      size: 'M',
      budgetCents: 15000,
    });
    expect(JSON.stringify(profile)).not.toContain('Maya Chen');
    expect(mocks.getCustomer).toHaveBeenCalledWith('maya');
  });

  it('rechecks consent when reading the profile and rejects URI customer overrides', async () => {
    const { client, transport } = clientFor(agentToken);
    await client.connect(transport);

    const consented = { id: 'maya', preferredStyles: ['minimal'], preferredColors: ['cream'], size: 'M', budgetCents: 15000, consented: true };
    mocks.getCustomer.mockResolvedValueOnce(consented).mockResolvedValueOnce({ ...consented, consented: false });
    await expect(client.readResource({ uri: 'ambassadors://customer/profile' })).rejects.toThrow();

    await expect(client.readResource({ uri: 'ambassadors://customer/profile?customerId=jordan' })).rejects.toThrow();
  });

  it('does not expose the proposed private memory or task capabilities to existing delegations', async () => {
    const { client, transport } = clientFor(agentToken);
    await client.connect(transport);

    const [resources, templates, tools] = await Promise.all([
      client.listResources(),
      client.listResourceTemplates(),
      client.listTools(),
    ]);
    expect(resources.resources.map(resource => resource.uri)).toEqual(['ambassadors://customer/profile']);
    expect(templates.resourceTemplates).toEqual([]);
    expect(tools.tools.map(tool => tool.name).sort()).toEqual([
      'catalog_search', 'create_simulated_order', 'inventory_check',
    ]);

    const rpcCount = mocks.rpc.mock.calls.length;
    await expectResourceNotFound(client, 'ambassadors://customer/brain');
    await expectResourceNotFound(client, `ambassadors://customer/tasks/${unapprovedJordanTaskId}`);
    await expectResourceNotFound(client, `ambassadors://customer/memory-exports/${guessedExportId}`);

    await expectToolUnavailable(client, 'customer_agent_task_replay', {
      taskId: unapprovedJordanTaskId, operation: 'resume', idempotencyKey: 'mcp-proposed-replay-001',
    });
    await expectToolUnavailable(client, 'customer_agent_task_resume', {
      taskId: unapprovedJordanTaskId, expectedVersion: 0, idempotencyKey: 'mcp-proposed-resume-001',
    });
    await expectToolUnavailable(client, 'customer_agent_task_cancel', {
      taskId: unapprovedJordanTaskId, expectedVersion: 0, idempotencyKey: 'mcp-proposed-cancel-001',
    });

    expect(mocks.rpc).toHaveBeenCalledTimes(rpcCount);
    expect(rpcCalls('ambassadors_get_customer_agent_brain')).toHaveLength(0);
    expect(rpcCalls('ambassadors_get_agent_task')).toHaveLength(0);
  });

  it('prevents a Maya delegation from reading an unapproved Jordan task UUID or memory export', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', endpoint.origin);
    const delegation = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      customer_id: 'maya',
      org_id: 'northline',
      allow_purchases: false,
    };
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'ambassadors_resolve_agent_delegation') return [delegation];
      if (name === 'ambassadors_agent_order') return completedAttempt;
      return 'event-mcp-id';
    });

    const { client, transport } = clientFor(legacyDelegationToken);
    await client.connect(transport);
    const [resources, templates, tools] = await Promise.all([
      client.listResources(),
      client.listResourceTemplates(),
      client.listTools(),
    ]);
    expect(resources.resources.map(resource => resource.uri)).toEqual(['ambassadors://customer/profile']);
    expect(templates.resourceTemplates).toEqual([]);
    expect(tools.tools.map(tool => tool.name).sort()).toEqual([
      'catalog_search', 'create_simulated_order', 'inventory_check',
    ]);

    const privateRpcCount = mocks.rpc.mock.calls.filter(([name]) => name !== 'ambassadors_resolve_agent_delegation').length;
    await expectResourceNotFound(client, `ambassadors://customer/tasks/${unapprovedJordanTaskId}`);
    await expectResourceNotFound(client, `ambassadors://customer/memory-exports/${guessedExportId}`);
    await expectToolUnavailable(client, 'customer_agent_task_replay', {
      taskId: unapprovedJordanTaskId, operation: 'cancel', idempotencyKey: 'hosted-mcp-proposed-replay-001',
    });
    await expectToolUnavailable(client, 'customer_agent_task_resume', {
      taskId: unapprovedJordanTaskId, expectedVersion: 0, idempotencyKey: 'hosted-mcp-proposed-resume-001',
    });
    await expectToolUnavailable(client, 'customer_agent_task_cancel', {
      taskId: unapprovedJordanTaskId, expectedVersion: 0, idempotencyKey: 'hosted-mcp-proposed-cancel-001',
    });

    expect(mocks.getCustomer).toHaveBeenCalledWith('maya');
    expect(mocks.rpc.mock.calls.filter(([name]) => name !== 'ambassadors_resolve_agent_delegation')).toHaveLength(privateRpcCount);
    expect(rpcCalls('ambassadors_agent_order')).toHaveLength(0);
    expect(rpcCalls('ambassadors_get_customer_agent_brain')).toHaveLength(0);
    expect(rpcCalls('ambassadors_get_agent_task')).toHaveLength(0);
    expect(rpcCalls('ambassadors_export_customer_memory')).toHaveLength(0);
  });

  it('rejects a hosted delegation resolved for the wrong organization', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', endpoint.origin);
    mocks.rpc.mockImplementation(async (name: string) => name === 'ambassadors_resolve_agent_delegation'
      ? [{
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        customer_id: 'maya',
        org_id: 'other-organization',
        allow_purchases: false,
      }]
      : 'event-mcp-id');

    const { client, transport } = clientFor(legacyDelegationToken);
    await expect(client.connect(transport)).rejects.toThrow();
    expect(routeStatuses.at(-1)).toBe(401);
    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc.mock.calls[0][0]).toBe('ambassadors_resolve_agent_delegation');
  });

  it('refuses a purchase when the delegated agent has read-only scope', async () => {
    const { client, transport } = clientFor(agentToken);
    await client.connect(transport);

    const result = await client.callTool({
      name: 'create_simulated_order',
      arguments: {
        productId: product.id,
        qty: 1,
        authorizationToken: consentToken,
        idempotencyKey: 'mcp-readonly-order-001',
      },
      _meta: {
        customerId: 'jordan',
        orgId: 'other-organization',
        actorId: 'manager_demo',
        role: 'manager',
        allowPurchases: true,
        delegationId: 'forged-purchase-delegation',
      },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    expect(rpcCalls('ambassadors_agent_order')).toHaveLength(0);

    const forgedScopeInBody = await client.callTool({
      name: 'create_simulated_order',
      arguments: {
        productId: product.id,
        qty: 1,
        authorizationToken: consentToken,
        idempotencyKey: 'mcp-readonly-forged-body-001',
        customerId: 'jordan',
        orgId: 'other-organization',
        actorId: 'manager_demo',
        role: 'manager',
        allowPurchases: true,
        delegationId: 'forged-purchase-delegation',
      },
    });
    expect(forgedScopeInBody.isError).toBe(true);
    expect(rpcCalls('ambassadors_agent_order')).toHaveLength(0);
  });

  it('rejects forged identity and price arguments, then passes scoped consent to the canonical order RPC', async () => {
    vi.stubEnv('AMBASSADORS_AGENT_ALLOW_PURCHASES', 'true');
    const { client, transport } = clientFor(agentToken);
    await client.connect(transport);

    let forgedRequestRejected = false;
    try {
      const forged = await client.callTool({
        name: 'create_simulated_order',
        arguments: {
          productId: product.id,
          qty: 1,
          authorizationToken: consentToken,
          idempotencyKey: 'mcp-forged-order-001',
          customerId: 'jordan',
          orgId: 'other-organization',
          agentId: 'manager_demo',
          priceCents: 1,
        },
      });
      forgedRequestRejected = forged.isError === true
        || (forged.structuredContent as { ok?: boolean } | undefined)?.ok === false;
    } catch {
      forgedRequestRejected = true;
    }
    expect(forgedRequestRejected).toBe(true);
    expect(rpcCalls('ambassadors_agent_order')).toHaveLength(0);

    const accepted = await client.callTool({
      name: 'create_simulated_order',
      arguments: {
        productId: product.id,
        qty: 1,
        authorizationToken: consentToken,
        idempotencyKey: 'mcp-consented-order-001',
      },
    });
    expect(accepted.isError).not.toBe(true);
    expect(accepted.structuredContent).toMatchObject({
      ok: true,
      data: { receipt: { totalCents: 8900, status: 'completed', simulated: true } },
    });

    const orderCall = rpcCalls('ambassadors_agent_order');
    expect(orderCall).toHaveLength(1);
    expect(orderCall[0][1]).toEqual({
      p_org: 'northline',
      p_customer: 'maya',
      p_principal: 'personal_agent_demo',
      p_payload: {
        customerId: 'maya',
        productId: product.id,
        qty: 1,
        authorizationToken: consentToken,
        idempotencyKey: 'mcp-consented-order-001',
      },
      p_retry: false,
    });
  });

  it('rejects missing or expired bearer authorization during official client initialization', async () => {
    const missing = clientFor();
    await expect(missing.client.connect(missing.transport)).rejects.toThrow();
    expect(routeStatuses[0]).toBe(401);

    vi.stubEnv('AMBASSADORS_AGENT_EXPIRES_AT', new Date(Date.now() - 1).toISOString());
    const expired = clientFor(agentToken);
    await expect(expired.client.connect(expired.transport)).rejects.toThrow();
    expect(routeStatuses.at(-1)).toBe(401);
  });
});
