import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client, ResourceNotFoundError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  createMcpHandler,
  ResourceNotFoundError as ServerResourceNotFoundError,
  ResourceTemplate,
} from '@modelcontextprotocol/server';
import type { ExternalAgentPrincipal } from '../../src/server/policies/external-agent';
import { createMcpServer } from '../../src/server/protocols/mcp/server';
import {
  createCustomerAgentReadFixtureResolver,
  CUSTOMER_AGENT_MEMORY_EXPORT_TEMPLATE,
  CUSTOMER_AGENT_RESOURCE_UNAVAILABLE_MESSAGE,
  CUSTOMER_AGENT_TASK_STATUS_TEMPLATE,
  type CustomerAgentReadFixtureEvidence,
} from '../../src/server/protocols/mcp/customer-agent-read-fixture';

const ids = {
  agent: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  delegation: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  capability: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  capabilityReceipt: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  task: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  export: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
  unboundTask: '55555555-5555-4555-8555-555555555555',
  unboundExport: '66666666-6666-4666-8666-666666666666',
  unboundExportReceipt: '77777777-7777-4777-8777-777777777777',
  consent: '11111111-1111-4111-8111-111111111111',
  exportReceipt: '22222222-2222-4222-8222-222222222222',
  memory: '33333333-3333-4333-8333-333333333333',
  memoryReceipt: '44444444-4444-4444-8444-444444444444',
};

const endpoint = new URL('http://localhost:3099/api/mcp-fixture');
const principal: ExternalAgentPrincipal = {
  actorId: 'personal_agent_demo',
  customerId: 'maya',
  orgId: 'northline',
  allowPurchases: false,
  delegationId: ids.delegation,
};

type ActiveClient = { client: Client; transport: StreamableHTTPClientTransport };
const activeClients: ActiveClient[] = [];

function fixtureEvidence(overrides: Partial<CustomerAgentReadFixtureEvidence> = {}): CustomerAgentReadFixtureEvidence {
  const now = Date.now();
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const future = (ms: number) => new Date(now + ms).toISOString();
  return {
    verifiedPrincipal: { actorId: 'personal_agent_demo', orgId: 'northline', customerId: 'maya', delegationId: ids.delegation },
    delegation: {
      id: ids.delegation, orgId: 'northline', customerId: 'maya', customerAgentId: ids.agent,
      status: 'active', profileConsented: true, createdAt: ago(60_000), expiresAt: future(60 * 60_000), revokedAt: null,
    },
    customerAgent: { id: ids.agent, orgId: 'northline', customerId: 'maya', status: 'active' },
    capability: {
      id: ids.capability, orgId: 'northline', customerId: 'maya', delegationId: ids.delegation,
      scopes: ['customer_agent.tasks.read', 'customer_agent.memory_exports.read'],
      taskBindings: {
        'customer_agent.tasks.read': [ids.task],
        'customer_agent.tasks.resume': [],
        'customer_agent.tasks.cancel': [],
      },
      exportIds: [ids.export], approvalReceiptId: ids.capabilityReceipt,
      status: 'active', createdAt: ago(30_000), expiresAt: future(5 * 60_000), revokedAt: null,
    },
    capabilityApprovalReceipt: {
      id: ids.capabilityReceipt, orgId: 'northline', customerId: 'maya', approverCustomerId: 'maya',
      delegationId: ids.delegation, capabilityId: ids.capability,
      kind: 'customer_confirmation', action: 'customer_agent_capability_approved', status: 'persisted', createdAt: ago(30_000),
    },
    tasks: [{
      id: ids.task, orgId: 'northline', customerId: 'maya', customerAgentId: ids.agent,
      kind: 'prepare_recommendations', state: 'input_required', version: 2, stale: false,
      checkpoint: { step: 'proposals_ready', proposals: [{ productId: 'private-product', rationale: 'private proposal text' }] },
      brainRevision: 91, memoryConsentId: ids.consent, receipt: { token: 'private-token' },
      events: [{ summary: 'private event' }], createdAt: ago(20_000), updatedAt: ago(1_000),
    }],
    memoryExportApprovals: [{
      id: ids.export, orgId: 'northline', customerId: 'maya', customerAgentId: ids.agent,
      delegationId: ids.delegation, memoryConsentId: ids.consent, approvalReceiptId: ids.exportReceipt,
      selectedMemories: [{ memoryId: ids.memory, key: 'preferred_colors', revision: 3 }],
      status: 'active', approvedAt: ago(5_000), expiresAt: future(10 * 60_000), revokedAt: null,
    }],
    memoryExportApprovalReceipts: [{
      id: ids.exportReceipt, orgId: 'northline', customerId: 'maya', approverCustomerId: 'maya',
      customerAgentId: ids.agent, delegationId: ids.delegation, exportId: ids.export,
      memoryConsentId: ids.consent, kind: 'customer_confirmation',
      action: 'customer_agent_memory_export_approved', status: 'persisted', createdAt: ago(5_000),
    }],
    activeMemoryConsent: {
      id: ids.consent, orgId: 'northline', customerId: 'maya', customerAgentId: ids.agent,
      purpose: 'recommendations', status: 'active', createdAt: ago(60_000), expiresAt: future(20 * 60_000), revokedAt: null,
    },
    memories: [{
      id: ids.memory, orgId: 'northline', customerId: 'maya', customerAgentId: ids.agent,
      memoryConsentId: ids.consent, key: 'preferred_colors', value: ['navy'], revision: 3,
      status: 'active', sourceReceiptId: ids.memoryReceipt,
    }],
    memoryConfirmationReceipts: [{
      id: ids.memoryReceipt, orgId: 'northline', customerId: 'maya', customerAgentId: ids.agent,
      memoryConsentId: ids.consent, kind: 'customer_confirmation', action: 'memory_saved',
      status: 'persisted', createdAt: ago(120_000),
    }],
    catalog: { styles: ['minimal', 'wide-leg'], colors: ['navy', 'cream'] },
    ...overrides,
  };
}

function addFixtureResources(
  server: ReturnType<typeof createMcpServer>,
  resolver: ReturnType<typeof createCustomerAgentReadFixtureResolver>,
  afterDiscovery?: () => void,
) {
  return resolver.discover().then(({ taskStatus, memoryExports }) => {
    afterDiscovery?.();
    if (taskStatus) {
      server.registerResource('customer-agent-task-status', new ResourceTemplate(CUSTOMER_AGENT_TASK_STATUS_TEMPLATE, { list: undefined }), {
        title: 'Customer agent task status',
        description: 'Read a sanitized status projection for an explicitly approved task.',
        mimeType: 'application/json',
        cacheHint: { ttlMs: 0, cacheScope: 'private' },
      }, async (uri, variables) => {
        const view = await resolver.readTask(String(variables.taskId));
        if (!view) throw new ServerResourceNotFoundError(uri.href, CUSTOMER_AGENT_RESOURCE_UNAVAILABLE_MESSAGE);
        return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(view) }] };
      });
    }
    if (memoryExports) {
      server.registerResource('customer-agent-memory-export', new ResourceTemplate(CUSTOMER_AGENT_MEMORY_EXPORT_TEMPLATE, { list: undefined }), {
        title: 'Customer agent approved memory export',
        description: 'Read only a customer-approved, current memory export.',
        mimeType: 'application/json',
        cacheHint: { ttlMs: 0, cacheScope: 'private' },
      }, async (uri, variables) => {
        const view = await resolver.readMemoryExport(String(variables.exportId));
        if (!view) throw new ServerResourceNotFoundError(uri.href, CUSTOMER_AGENT_RESOURCE_UNAVAILABLE_MESSAGE);
        return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(view) }] };
      });
    }
    return server;
  });
}

function clientFor(resolver: ReturnType<typeof createCustomerAgentReadFixtureResolver>, afterDiscovery?: () => void): ActiveClient {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (input, init) => {
      const handler = createMcpHandler(
        () => addFixtureResources(createMcpServer(principal), resolver, afterDiscovery),
        { legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: 16_384 },
      );
      try {
        return await handler.fetch(new Request(input, init));
      } finally {
        await handler.close();
      }
    },
  });
  const client = new Client({ name: 'customer-agent-read-fixture-test', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  const active = { client, transport };
  activeClients.push(active);
  return active;
}

function jsonContent(result: { contents: unknown[] }): unknown {
  const text = (result.contents[0] as { text?: string } | undefined)?.text;
  return JSON.parse(text ?? 'null');
}

async function expectUniformUnavailable(client: Client, uri: string): Promise<void> {
  const error = await client.readResource({ uri }).then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ResourceNotFoundError);
  expect(error).toHaveProperty('code', -32602);
  expect((error as Error).message).toBe(CUSTOMER_AGENT_RESOURCE_UNAVAILABLE_MESSAGE);
}

async function expectUnknownResource(client: Client, uri: string): Promise<void> {
  const error = await client.readResource({ uri }).then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(ResourceNotFoundError);
  expect(error).toHaveProperty('code', -32602);
  expect((error as Error).message).toBe(`Resource not found: ${uri}`);
  expect(error).toHaveProperty('data.uri', uri);
}

afterEach(async () => {
  await Promise.all(activeClients.splice(0).map(async ({ client, transport }) => {
    try { await client.close(); } catch { /* failed fixture requests may not have an open session */ }
    try { await transport.close(); } catch { /* close is best-effort after failed requests */ }
  }));
  vi.unstubAllEnvs();
});

describe('customer-agent MCP read projection fixture', () => {
  it('keeps simulated authority default-off and production-disabled despite scoped fixture evidence', async () => {
    const readEvidence = vi.fn(() => fixtureEvidence());
    const disabled = createCustomerAgentReadFixtureResolver({ readEvidence });
    const { client, transport } = clientFor(disabled);
    await client.connect(transport);
    const [templates, tools] = await Promise.all([client.listResourceTemplates(), client.listTools()]);
    expect(templates.resourceTemplates).toEqual([]);
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual(['catalog_search', 'create_simulated_order', 'inventory_check']);
    await expectUnknownResource(client, `ambassadors://customer/tasks/${ids.task}`);
    await expectUnknownResource(client, `ambassadors://customer/memory-exports/${ids.export}`);
    expect(readEvidence).not.toHaveBeenCalled();

    vi.stubEnv('NODE_ENV', 'production');
    const production = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence });
    expect(await production.discover()).toEqual({ taskStatus: false, memoryExports: false });
    expect(await production.readTask(ids.task)).toBeUndefined();
    expect(readEvidence).not.toHaveBeenCalled();
  });

  it('exposes only the approved task template and returns a strict status projection through the official SDK', async () => {
    const base = fixtureEvidence();
    const source: CustomerAgentReadFixtureEvidence = {
      ...base,
      capability: {
        ...base.capability,
        scopes: ['customer_agent.tasks.read'],
        taskBindings: {
          'customer_agent.tasks.read': [ids.task],
          'customer_agent.tasks.resume': [],
          'customer_agent.tasks.cancel': [],
        },
        exportIds: [],
      },
    };
    const before = structuredClone(source);
    const readEvidence = vi.fn(() => source);
    const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence });
    const { client, transport } = clientFor(resolver);
    await client.connect(transport);

    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates.map((template) => template.uriTemplate)).toEqual([CUSTOMER_AGENT_TASK_STATUS_TEMPLATE]);
    expect((await client.listResources()).resources.map((resource) => resource.uri)).toEqual(['ambassadors://customer/profile']);
    const task = jsonContent(await client.readResource({ uri: `ambassadors://customer/tasks/${ids.task}` }));
    expect(task).toEqual({
      taskId: ids.task,
      kind: 'prepare_recommendations',
      state: 'input_required',
      version: 2,
      checkpoint: { step: 'proposals_ready' },
      createdAt: source.tasks[0].createdAt,
      updatedAt: source.tasks[0].updatedAt,
    });
    const serializedTask = JSON.stringify(task);
    expect(serializedTask).not.toContain('private-product');
    expect(serializedTask).not.toContain('private proposal text');
    expect(serializedTask).not.toContain('private-token');
    expect(serializedTask).not.toContain('private event');
    await expectUnknownResource(client, `ambassadors://customer/memory-exports/${ids.export}`);
    expect(source).toEqual(before);
  });

  it('exposes only a separately approved export and emits selected current values with receipt provenance', async () => {
    const source = fixtureEvidence();
    const before = structuredClone(source);
    const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => source });
    const { client, transport } = clientFor(resolver);
    await client.connect(transport);

    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates.map((template) => template.uriTemplate)).toEqual([CUSTOMER_AGENT_TASK_STATUS_TEMPLATE, CUSTOMER_AGENT_MEMORY_EXPORT_TEMPLATE]);
    const exported = jsonContent(await client.readResource({ uri: `ambassadors://customer/memory-exports/${ids.export}` }));
    expect(exported).toEqual({
      exportId: ids.export,
      purpose: 'recommendations',
      expiresAt: source.capability.expiresAt,
      memories: [{
        key: 'preferred_colors', value: ['navy'], revision: 3,
        confirmedAt: source.memoryConfirmationReceipts[0].createdAt,
        provenance: { kind: 'customer_confirmation', receiptId: ids.memoryReceipt },
      }],
    });
    expect(source).toEqual(before);
  });

  it('allows only exact bound task and export IDs while keeping each read scope independent', async () => {
    const source = fixtureEvidence();
    source.tasks.push({ ...source.tasks[0], id: ids.unboundTask, version: 3 });
    source.memoryExportApprovals.push({
      ...source.memoryExportApprovals[0],
      id: ids.unboundExport,
      approvalReceiptId: ids.unboundExportReceipt,
    });
    source.memoryExportApprovalReceipts.push({
      ...source.memoryExportApprovalReceipts[0],
      id: ids.unboundExportReceipt,
      exportId: ids.unboundExport,
    });
    const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => source });
    const { client, transport } = clientFor(resolver);
    await client.connect(transport);
    expect((await resolver.discover())).toEqual({ taskStatus: true, memoryExports: true });
    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates.map((template) => template.uriTemplate)).toEqual([
      CUSTOMER_AGENT_TASK_STATUS_TEMPLATE,
      CUSTOMER_AGENT_MEMORY_EXPORT_TEMPLATE,
    ]);
    await expectUniformUnavailable(client, `ambassadors://customer/tasks/${ids.unboundTask}`);
    await expectUniformUnavailable(client, `ambassadors://customer/memory-exports/${ids.unboundExport}`);

    const noTaskRead: CustomerAgentReadFixtureEvidence = {
      ...source,
      capability: {
        ...source.capability,
        scopes: ['customer_agent.memory_exports.read'],
        taskBindings: {
          'customer_agent.tasks.read': [ids.task],
          'customer_agent.tasks.resume': [],
          'customer_agent.tasks.cancel': [],
        },
      },
    };
    const taskReadResolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => noTaskRead });
    expect(await taskReadResolver.discover()).toEqual({ taskStatus: false, memoryExports: true });
    expect(await taskReadResolver.readTask(ids.task)).toBeUndefined();

    const noExportRead: CustomerAgentReadFixtureEvidence = {
      ...source,
      capability: {
        ...source.capability,
        scopes: ['customer_agent.tasks.read'],
        exportIds: [ids.export],
      },
    };
    const exportReadResolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => noExportRead });
    expect(await exportReadResolver.discover()).toEqual({ taskStatus: true, memoryExports: false });
    expect(await exportReadResolver.readMemoryExport(ids.export)).toBeUndefined();
  });

  it('denies both projections when capability or its approval receipt crosses tenant, customer, or delegation bindings', async () => {
    const valid = fixtureEvidence();
    const cases: Array<[string, (source: CustomerAgentReadFixtureEvidence) => CustomerAgentReadFixtureEvidence]> = [
      ['capability organization mismatch', (source) => ({ ...source, capability: { ...source.capability, orgId: 'other-org' } })],
      ['capability customer mismatch', (source) => ({ ...source, capability: { ...source.capability, customerId: 'jordan' } })],
      ['capability delegation mismatch', (source) => ({ ...source, capability: { ...source.capability, delegationId: ids.agent } })],
      ['approval receipt organization mismatch', (source) => ({
        ...source,
        capabilityApprovalReceipt: { ...source.capabilityApprovalReceipt, orgId: 'other-org' },
      })],
      ['approval receipt customer mismatch', (source) => ({
        ...source,
        capabilityApprovalReceipt: { ...source.capabilityApprovalReceipt, customerId: 'jordan' },
      })],
      ['approval receipt delegation mismatch', (source) => ({
        ...source,
        capabilityApprovalReceipt: { ...source.capabilityApprovalReceipt, delegationId: ids.agent },
      })],
      ['approval receipt capability mismatch', (source) => ({
        ...source,
        capabilityApprovalReceipt: { ...source.capabilityApprovalReceipt, capabilityId: ids.agent },
      })],
    ];
    for (const [label, alter] of cases) {
      const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => alter(structuredClone(valid)) });
      expect(await resolver.discover(), label).toEqual({ taskStatus: false, memoryExports: false });
      expect(await resolver.readTask(ids.task), label).toBeUndefined();
      expect(await resolver.readMemoryExport(ids.export), label).toBeUndefined();
    }
  });

  it('re-reads injected evidence on every request and denies uniformly when the agent is disabled', async () => {
    let current = fixtureEvidence();
    const readEvidence = vi.fn(() => current);
    const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence });
    expect(await resolver.readTask(ids.task)).toMatchObject({ taskId: ids.task, version: 2 });
    current = { ...current, customerAgent: { ...current.customerAgent, status: 'disabled' } };
    expect(await resolver.readTask(ids.task)).toBeUndefined();
    expect(readEvidence).toHaveBeenCalledTimes(2);
  });

  it('uses the SDK ResourceNotFoundError and constant message when authority changes during a read', async () => {
    let current = fixtureEvidence();
    let changeAfterDiscovery = false;
    const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => current });
    const { client, transport } = clientFor(resolver, () => {
      if (changeAfterDiscovery) current = { ...current, customerAgent: { ...current.customerAgent, status: 'disabled' } };
    });
    await client.connect(transport);
    changeAfterDiscovery = true;

    await expectUniformUnavailable(client, `ambassadors://customer/tasks/${ids.task}`);
  });

  it('advertises only bound resources that are currently readable', async () => {
    const base = fixtureEvidence();
    const variations: Array<[string, CustomerAgentReadFixtureEvidence, { taskStatus: boolean; memoryExports: boolean }]> = [
      ['expired consent', {
        ...base,
        activeMemoryConsent: { ...base.activeMemoryConsent, expiresAt: new Date(Date.now() - 1000).toISOString() },
      }, { taskStatus: true, memoryExports: false }],
      ['revoked export', {
        ...base,
        memoryExportApprovals: [{ ...base.memoryExportApprovals[0], revokedAt: new Date().toISOString() }],
      }, { taskStatus: true, memoryExports: false }],
      ['foreign export owner', {
        ...base,
        memoryExportApprovals: [{ ...base.memoryExportApprovals[0], customerId: 'jordan' }],
      }, { taskStatus: true, memoryExports: false }],
    ];
    for (const [label, source, expected] of variations) {
      const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => source });
      expect(await resolver.discover(), label).toEqual(expected);
    }
  });

  it('denies stale pins, missing source receipts, foreign ownership, expiry and revocation without changing evidence', async () => {
    const valid = fixtureEvidence();
    const taskUri = `ambassadors://customer/tasks/${ids.task}`;
    const exportUri = `ambassadors://customer/memory-exports/${ids.export}`;
    const cases: Array<[string, (source: CustomerAgentReadFixtureEvidence) => CustomerAgentReadFixtureEvidence, string]> = [
      ['foreign task customer', (source) => ({ ...source, tasks: [{ ...source.tasks[0], customerId: 'jordan' }] }), taskUri],
      ['foreign task organization', (source) => ({ ...source, tasks: [{ ...source.tasks[0], orgId: 'other-org' }] }), taskUri],
      ['missing persisted delegation identity', (source) => ({ ...source, verifiedPrincipal: { ...source.verifiedPrincipal, delegationId: undefined } }), taskUri],
      ['foreign verified customer', (source) => ({ ...source, verifiedPrincipal: { ...source.verifiedPrincipal, customerId: 'jordan' } }), taskUri],
      ['task version outside contract range', (source) => ({ ...source, tasks: [{ ...source.tasks[0], version: 2_147_483_648 }] }), taskUri],
      ['expired delegation', (source) => ({ ...source, delegation: { ...source.delegation, expiresAt: new Date(Date.now() - 1000).toISOString() } }), taskUri],
      ['withdrawn profile consent', (source) => ({ ...source, delegation: { ...source.delegation, profileConsented: false } }), taskUri],
      ['revoked capability', (source) => ({ ...source, capability: { ...source.capability, revokedAt: new Date().toISOString() } }), taskUri],
      ['disabled customer agent', (source) => ({ ...source, customerAgent: { ...source.customerAgent, status: 'disabled' } }), taskUri],
      ['agent customer mismatch', (source) => ({ ...source, customerAgent: { ...source.customerAgent, customerId: 'jordan' } }), taskUri],
      ['task agent mismatch', (source) => ({ ...source, tasks: [{ ...source.tasks[0], customerAgentId: ids.unboundTask }] }), taskUri],
      ['corrected pinned revision', (source) => ({ ...source, memories: [{ ...source.memories[0], revision: 4 }] }), exportUri],
      ['missing confirmation receipt', (source) => ({ ...source, memoryConfirmationReceipts: [] }), exportUri],
      ['memory confirmation after export approval', (source) => ({
        ...source,
        memoryConfirmationReceipts: [{ ...source.memoryConfirmationReceipts[0], createdAt: new Date(Date.parse(source.memoryExportApprovals[0].approvedAt) + 1000).toISOString() }],
      }), exportUri],
      ['foreign export owner', (source) => ({ ...source, memoryExportApprovals: [{ ...source.memoryExportApprovals[0], customerId: 'jordan' }] }), exportUri],
      ['export customer-agent mismatch', (source) => ({
        ...source,
        memoryExportApprovals: [{ ...source.memoryExportApprovals[0], customerAgentId: ids.unboundTask }],
      }), exportUri],
      ['selected memory customer-agent mismatch', (source) => ({
        ...source,
        memories: [{ ...source.memories[0], customerAgentId: ids.unboundTask }],
      }), exportUri],
      ['expired retention consent', (source) => ({ ...source, activeMemoryConsent: { ...source.activeMemoryConsent, expiresAt: new Date(Date.now() - 1000).toISOString() } }), exportUri],
      ['revoked retention consent', (source) => ({
        ...source,
        activeMemoryConsent: { ...source.activeMemoryConsent, revokedAt: new Date().toISOString() },
      }), exportUri],
      ['revoked export approval', (source) => ({ ...source, memoryExportApprovals: [{ ...source.memoryExportApprovals[0], revokedAt: new Date().toISOString() }] }), exportUri],
      ['expired capability', (source) => ({
        ...source,
        capability: { ...source.capability, expiresAt: new Date(Date.now() - 1000).toISOString() },
      }), taskUri],
      ['capability outlives export approval', (source) => ({
        ...source,
        capability: { ...source.capability, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() },
      }), exportUri],
      ['capability outlives retention consent', (source) => ({
        ...source,
        capability: { ...source.capability, expiresAt: new Date(Date.now() + 25 * 60_000).toISOString() },
      }), exportUri],
      ['capability lifetime below one minute', (source) => ({
        ...source,
        capability: { ...source.capability, expiresAt: new Date(Date.now() + 20_000).toISOString() },
      }), taskUri],
      ['export approval lifetime below one minute', (source) => ({
        ...source,
        memoryExportApprovals: [{ ...source.memoryExportApprovals[0], expiresAt: new Date(Date.now() + 30_000).toISOString() }],
      }), exportUri],
      ['export approval lifetime above one hour', (source) => ({
        ...source,
        delegation: { ...source.delegation, expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString() },
        capability: { ...source.capability, expiresAt: new Date(Date.now() + 50 * 60_000).toISOString() },
        activeMemoryConsent: { ...source.activeMemoryConsent, expiresAt: new Date(Date.now() + 90 * 60_000).toISOString() },
        memoryExportApprovals: [{ ...source.memoryExportApprovals[0], expiresAt: new Date(Date.now() + 70 * 60_000).toISOString() }],
      }), exportUri],
    ];
    const preserved = structuredClone(valid);
    for (const [label, alter, uri] of cases) {
      const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => alter(structuredClone(valid)) });
      const result = uri === taskUri ? await resolver.readTask(ids.task) : await resolver.readMemoryExport(ids.export);
      expect(result, label).toBeUndefined();
    }
    expect(valid).toEqual(preserved);
  });

  it('keeps resume and cancel authority independent from task and memory reads', async () => {
    const source = fixtureEvidence({
      capability: {
        ...fixtureEvidence().capability,
        scopes: ['customer_agent.tasks.resume', 'customer_agent.tasks.cancel'],
        taskBindings: {
          'customer_agent.tasks.read': [],
          'customer_agent.tasks.resume': [ids.task],
          'customer_agent.tasks.cancel': [ids.task],
        },
        exportIds: [],
      },
    });
    const resolver = createCustomerAgentReadFixtureResolver({ enabled: true, readEvidence: () => source });
    expect(await resolver.discover()).toEqual({ taskStatus: false, memoryExports: false });
    expect(await resolver.readTask(ids.task)).toBeUndefined();
    expect(await resolver.readMemoryExport(ids.export)).toBeUndefined();
  });
});
