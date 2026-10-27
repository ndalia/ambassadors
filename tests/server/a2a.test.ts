import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role, TaskState, type Message, type SendMessageRequest } from '@a2a-js/sdk';
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory } from '@a2a-js/sdk/client';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  rpc: vi.fn(),
  getCustomer: vi.fn(),
  getCatalogWithStock: vi.fn(),
  taskSnapshots: new Map<string, unknown>(),
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: mocks.isDbConfigured,
  rpc: mocks.rpc,
  ORG_ID: 'northline',
}));

vi.mock('../../src/server/repositories/reads', () => ({
  getCustomer: mocks.getCustomer,
  getCatalogWithStock: mocks.getCatalogWithStock,
}));

import { GET as getAgentCard } from '../../src/app/api/a2a/agent-card/route';
import { POST as postA2A } from '../../src/app/api/a2a/route';

const origin = 'http://localhost:3000';
const bearerToken = 'a2a-test-bearer-token-with-at-least-32-characters';
const customer = {
  id: 'maya',
  name: 'Maya Chen',
  segment: 'loyal' as const,
  preferredStyles: ['minimal', 'wide-leg'],
  preferredColors: ['cream', 'navy'],
  size: 'M',
  budgetCents: 15000,
  consented: true,
};
const inventory = [
  {
    product: { id: 'denim-wide-01', name: 'Wide Leg Denim', category: 'Denim', color: 'navy', tags: ['wide-leg', 'classic'], priceCents: 8900, isSale: true, imageHint: 'navy Denim' },
    onlineQty: 2,
    storeQty: 1,
  },
  {
    product: { id: 'cardigan-cream-01', name: 'Soft Knit Cardigan', category: 'Knitwear', color: 'cream', tags: ['minimal'], priceCents: 6800, isSale: true, imageHint: 'cream Knitwear' },
    onlineQty: 1,
    storeQty: 0,
  },
];

const originalEnvironment = {
  token: process.env.AMBASSADORS_AGENT_TOKEN,
  customerId: process.env.AMBASSADORS_AGENT_CUSTOMER_ID,
  expiresAt: process.env.AMBASSADORS_AGENT_EXPIRES_AT,
  allowPurchases: process.env.AMBASSADORS_AGENT_ALLOW_PURCHASES,
};

function routeFetch(token?: string, observedContentTypes?: string[]): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const request = new Request(input, { ...init, headers });
    const url = new URL(request.url);
    const response = url.pathname === '/api/a2a/agent-card' && request.method === 'GET'
      ? getAgentCard(request)
      : url.pathname === '/api/a2a' && request.method === 'POST'
        ? postA2A(request)
        : Promise.resolve(new Response('Not found', { status: 404 }));
    const resolved = await response;
    if (url.pathname === '/api/a2a') observedContentTypes?.push(resolved.headers.get('content-type') ?? '');
    return resolved;
  };
}

async function makeClient(token?: string, observedContentTypes?: string[]) {
  const fetchImpl = routeFetch(token, observedContentTypes);
  const resolver = new DefaultAgentCardResolver({ fetchImpl });
  const factory = new ClientFactory({
    cardResolver: resolver,
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
  });
  return factory.createFromUrl(origin, '/api/a2a/agent-card');
}

function sendRequest(overrides: Partial<SendMessageRequest['message']> = {}, data: Record<string, unknown> = {}) : SendMessageRequest {
  const message: Message = {
    messageId: crypto.randomUUID(),
    contextId: '',
    taskId: '',
    role: Role.ROLE_USER,
    parts: [{ content: { $case: 'data', value: data }, mediaType: 'application/json', filename: '', metadata: undefined }],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
    ...overrides,
  };
  return { tenant: 'northline', message, configuration: undefined, metadata: undefined };
}

function recommendationRequest(overrides: Record<string, unknown> = {}) {
  return {
    customerId: 'maya',
    budgetCents: 15000,
    preferredStyles: ['wide-leg'],
    intent: 'recommend_and_prepare_cart',
    customerApprovalRequired: true,
    ...overrides,
  };
}

beforeEach(() => {
  process.env.AMBASSADORS_AGENT_TOKEN = bearerToken;
  process.env.AMBASSADORS_AGENT_CUSTOMER_ID = 'maya';
  process.env.AMBASSADORS_AGENT_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
  delete process.env.AMBASSADORS_AGENT_ALLOW_PURCHASES;
  mocks.isDbConfigured.mockReturnValue(true);
  mocks.taskSnapshots.clear();
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_record_a2a') return 'persisted-message-id';
    if (name === 'ambassadors_a2a_task_save') {
      const task = args.p_task as { id: string };
      mocks.taskSnapshots.set(`${args.p_org}:${args.p_customer}:${task.id}`, structuredClone(task));
      return null;
    }
    if (name === 'ambassadors_a2a_task_load') {
      return mocks.taskSnapshots.get(`${args.p_org}:${args.p_customer}:${args.p_task_id}`);
    }
    if (name === 'ambassadors_a2a_task_list') {
      const prefix = `${args.p_org}:${args.p_customer}:`;
      const tasks = [...mocks.taskSnapshots.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, task]) => task);
      return { tasks, totalSize: tasks.length };
    }
    return null;
  });
  mocks.getCustomer.mockImplementation(async (id: string) => ({ ...customer, id }));
  mocks.getCatalogWithStock.mockResolvedValue(inventory);
});

afterEach(() => {
  for (const [key, value] of Object.entries({
    AMBASSADORS_AGENT_TOKEN: originalEnvironment.token,
    AMBASSADORS_AGENT_CUSTOMER_ID: originalEnvironment.customerId,
    AMBASSADORS_AGENT_EXPIRES_AT: originalEnvironment.expiresAt,
    AMBASSADORS_AGENT_ALLOW_PURCHASES: originalEnvironment.allowPurchases,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.clearAllMocks();
});

describe('A2A JSON-RPC adapter', () => {
  it('publishes an SDK-serialized card and serves recommendation proposals through the official SDK client', async () => {
    const response = await getAgentCard(new Request(`${origin}/api/a2a/agent-card`, { headers: { host: '127.0.0.1:3008' } }));
    const wireCard = await response.json();
    expect(wireCard.supportedInterfaces[0]).toMatchObject({ url: 'http://127.0.0.1:3008/api/a2a', protocolBinding: 'JSONRPC', tenant: 'northline', protocolVersion: '1.0' });
    expect(wireCard.securitySchemes.demoBearer.httpAuthSecurityScheme.scheme).toBe('Bearer');
    expect(JSON.stringify(wireCard)).not.toContain('"$case"');
    expect(wireCard.skills.map((skill: { id: string }) => skill.id)).toEqual(['recommend_and_prepare_cart']);
    expect(wireCard.description).toContain('Completed A2A task snapshots are persisted');
    expect(wireCard.description).toContain('Active execution streams cannot resume');

    const client = await makeClient(bearerToken);
    const task = await client.sendMessage({
      tenant: 'northline',
      message: sendRequest({ metadata: { privatePrompt: 'do not save this history' } }, recommendationRequest()).message,
      configuration: undefined,
      metadata: undefined,
    });

    expect('status' in task).toBe(true);
    if (!('status' in task)) throw new Error('Expected an A2A task result.');
    expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(task.metadata).toMatchObject({ simulated: true, transportTaskDurability: 'durable_task_snapshot' });
    const artifact = task.artifacts.find((item) => item.artifactId === 'recommendation-proposals');
    expect(artifact?.parts[0].content).toMatchObject({
      $case: 'data',
      value: { requiresCustomerApproval: true, simulated: true },
    });
    const proposals = artifact?.parts[0].content?.$case === 'data'
      ? artifact.parts[0].content.value.proposals as { productId: string; priceCents: number }[]
      : [];
    expect(proposals).toHaveLength(2);
    expect(proposals.every((proposal) => proposal.priceCents <= 15000)).toBe(true);
    const persistedTask = await client.getTask({ tenant: 'northline', id: task.id });
    expect(persistedTask.history).toEqual([]);
    expect(JSON.stringify(persistedTask)).not.toContain('privatePrompt');
    expect(JSON.stringify(persistedTask)).not.toContain('do not save this history');
    await expect(client.cancelTask({ tenant: 'northline', id: task.id, metadata: undefined })).rejects.toThrow(/task not cancelable/i);
    const telemetryCall = mocks.rpc.mock.calls.find(([name]) => name === 'ambassadors_record_a2a');
    expect(telemetryCall).toBeDefined();
    expect(telemetryCall).toEqual(['ambassadors_record_a2a', expect.objectContaining({
      p_org: 'northline',
      p_customer: 'maya',
      p_principal: 'personal_agent_demo',
      p_task: task.id,
      p_request: { intent: 'recommend_and_prepare_cart', budgetCents: 15000, preferredStyles: ['wide-leg'] },
    })]);
    expect(JSON.stringify(telemetryCall)).not.toContain(bearerToken);
    expect(JSON.stringify(telemetryCall)).not.toContain('private prompt');
  });

  it('fails unauthorized, spoofed-customer, and over-budget requests without persisting telemetry', async () => {
    const unauthenticated = await makeClient();
    await expect(unauthenticated.sendMessage(sendRequest({}, recommendationRequest()))).rejects.toThrow();

    const client = await makeClient(bearerToken);
    const spoofed = await client.sendMessage(sendRequest({}, recommendationRequest({ customerId: 'jordan' })));
    const overBudget = await client.sendMessage(sendRequest({}, recommendationRequest({ budgetCents: 15001 })));
    await expect(client.transport.sendMessage(sendRequest({ parts: [
      { content: { $case: 'data', value: recommendationRequest() }, mediaType: 'application/json', filename: '', metadata: undefined },
      { content: { $case: 'text', value: 'private prompt must not be retained' }, mediaType: 'text/plain', filename: '', metadata: undefined },
    ] }))).rejects.toThrow(/text\/plain/);
    expect('status' in spoofed && spoofed.status?.state).toBe(TaskState.TASK_STATE_FAILED);
    expect('status' in overBudget && overBudget.status?.state).toBe(TaskState.TASK_STATE_FAILED);
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'ambassadors_record_a2a')).toBe(false);
    expect([...mocks.taskSnapshots.values()].map((task) => (task as { status?: { state?: number } }).status?.state))
      .toEqual([TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_FAILED]);
  });

  it('scopes SDK task retrieval to the authenticated customer', async () => {
    const client = await makeClient(bearerToken);
    const task = await client.sendMessage(sendRequest({}, recommendationRequest()));
    if (!('status' in task)) throw new Error('Expected an A2A task result.');
    await expect(client.getTask({ tenant: 'northline', id: task.id })).resolves.toMatchObject({ id: task.id });

    process.env.AMBASSADORS_AGENT_CUSTOMER_ID = 'jordan';
    const otherCustomer = await makeClient(bearerToken);
    await expect(otherCustomer.getTask({ tenant: 'northline', id: task.id })).rejects.toThrow(/not found/i);
    expect(mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_record_a2a')).toHaveLength(1);
  });

  it('blocks retrieval of existing task history after customer consent is withdrawn', async () => {
    const client = await makeClient(bearerToken);
    const task = await client.sendMessage(sendRequest({}, recommendationRequest()));
    if (!('status' in task)) throw new Error('Expected an A2A task result.');
    const telemetryCallCount = mocks.rpc.mock.calls.length;

    mocks.getCustomer.mockResolvedValueOnce({ ...customer, consented: false });
    await expect(client.getTask({ tenant: 'northline', id: task.id })).rejects.toThrow();
    expect(mocks.rpc).toHaveBeenCalledTimes(telemetryCallCount);
  });

  it('returns an SDK-formatted event stream when the card advertises streaming', async () => {
    const observedContentTypes: string[] = [];
    const client = await makeClient(bearerToken, observedContentTypes);
    const events = [];
    for await (const event of client.sendMessageStream(sendRequest({}, recommendationRequest()))) events.push(event);
    expect(events.length).toBeGreaterThan(0);
    expect(observedContentTypes).toContain('text/event-stream');
    expect(mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_record_a2a')).toHaveLength(1);
  });

  it('bounds declared and streamed request bodies before JSON-RPC parsing', async () => {
    const headers = { authorization: `Bearer ${bearerToken}`, 'content-type': 'application/json' };
    const declared = await postA2A(new Request(`${origin}/api/a2a`, {
      method: 'POST',
      headers: { ...headers, 'content-length': String(64 * 1024 + 1) },
      body: '{}',
    }));
    expect(declared.status).toBe(413);

    const oversizedChunk = new Uint8Array(64 * 1024 + 1);
    const chunked = await postA2A(new Request(`${origin}/api/a2a`, {
      method: 'POST',
      headers,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(oversizedChunk);
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }));
    expect(chunked.status).toBe(413);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
