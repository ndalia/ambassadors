import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role, TaskState, type Message, type SendMessageRequest } from '@a2a-js/sdk';
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory, ServiceParameters, withA2AExtensions } from '@a2a-js/sdk/client';
import type { Task } from '@a2a-js/sdk';
import { AppError } from '../../src/server/errors';
import { CHECKPOINT_EXTENSION_URI } from '../../src/server/protocols/a2a/checkpoint-context';

const mocks = vi.hoisted(() => ({
  feedback: vi.fn(),
  isDbConfigured: vi.fn(),
  rpc: vi.fn(),
  getCustomer: vi.fn(),
  getCatalogWithStock: vi.fn(),
  taskSnapshots: new Map<string, unknown>(),
  checkpointJobs: new Map<string, any>(),
  checkpointMessages: new Map<string, any>(),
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
  mode: process.env.AMBASSADORS_AUTH_MODE,
  demo: process.env.AMBASSADORS_LOCAL_DEMO,
  token: process.env.AMBASSADORS_AGENT_TOKEN,
  customerId: process.env.AMBASSADORS_AGENT_CUSTOMER_ID,
  expiresAt: process.env.AMBASSADORS_AGENT_EXPIRES_AT,
  allowPurchases: process.env.AMBASSADORS_AGENT_ALLOW_PURCHASES,
};

function routeFetch(token?: string, observedContentTypes?: string[], observedExtensionHeaders?: string[]): typeof fetch {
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
    if (url.pathname === '/api/a2a') {
      observedContentTypes?.push(resolved.headers.get('content-type') ?? '');
      observedExtensionHeaders?.push(resolved.headers.get('A2A-Extensions') ?? '');
    }
    return resolved;
  };
}

async function makeClient(token?: string, observedContentTypes?: string[], observedExtensionHeaders?: string[]) {
  const fetchImpl = routeFetch(token, observedContentTypes, observedExtensionHeaders);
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

function checkpointRequest(options: {
  messageId?: string;
  taskId?: string;
  contextId?: string;
  expectedVersion?: number;
  input?: Record<string, unknown>;
} = {}): SendMessageRequest {
  const control = {
    executionMode: 'checkpointed',
    ...(options.expectedVersion === undefined ? {} : { expectedVersion: options.expectedVersion }),
  };
  const message = sendRequest({
    messageId: options.messageId ?? crypto.randomUUID(),
    taskId: options.taskId ?? '',
    contextId: options.contextId ?? '',
    extensions: [CHECKPOINT_EXTENSION_URI],
    metadata: { [CHECKPOINT_EXTENSION_URI]: control },
  }, recommendationRequest(options.input)).message;
  return { tenant: 'northline', message, configuration: undefined, metadata: undefined };
}

const checkpointOptions = {
  serviceParameters: ServiceParameters.create(withA2AExtensions(CHECKPOINT_EXTENSION_URI)),
};

function errorInfoMetadata(error: any): Record<string, string> | undefined {
  return error?.data?.find((entry: any) => entry?.['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo')?.metadata;
}

function checkpointTaskMetadata(mode: string, version: number, step?: string): Record<string, unknown> {
  const metadata: Record<string, unknown> = { simulated: true, transportTaskDurability: 'durable_task_snapshot' };
  if (mode === 'checkpointed') {
    metadata[CHECKPOINT_EXTENSION_URI] = {
      ...(step === 'profile_loaded' ? { checkpoint: 'profile_validation' } : {}),
      ...(step === 'proposals_ready' ? { checkpoint: 'proposals' } : {}),
      checkpointVersion: version,
    };
  }
  return metadata;
}

function checkpointTask(job: any): Task {
  return structuredClone(job.task) as Task;
}

function checkpointEnvelope(job: any, claimState: 'claimed' | 'busy' | 'replay' | 'terminal', messageIdHash: string, messageComplete = false) {
  return {
    task: checkpointTask(job),
    version: job.version,
    checkpointStep: job.step,
    mode: job.mode,
    claimState,
    messageComplete,
    leaseToken: job.leaseToken,
    leaseFence: job.leaseFence,
    leaseExpiresAt: job.leaseToken ? new Date(Date.now() + 30_000).toISOString() : null,
    messageIdHash,
  };
}

beforeEach(() => {
  process.env.AMBASSADORS_AUTH_MODE = 'local';
  process.env.AMBASSADORS_LOCAL_DEMO = 'true';
  process.env.AMBASSADORS_AGENT_TOKEN = bearerToken;
  process.env.AMBASSADORS_AGENT_CUSTOMER_ID = 'maya';
  process.env.AMBASSADORS_AGENT_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
  delete process.env.AMBASSADORS_AGENT_ALLOW_PURCHASES;
  mocks.feedback.mockResolvedValue({ customerId: 'maya', revision: 0, feedback: [] });
  mocks.isDbConfigured.mockReturnValue(true);
  mocks.taskSnapshots.clear();
  mocks.checkpointJobs.clear();
  mocks.checkpointMessages.clear();
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_local_a2a_feedback_get') return mocks.feedback(args);
    const taskKey = `${args.p_org}:${args.p_customer}:${args.p_task_id}`;
    if (name === 'ambassadors_a2a_checkpoint_claim') {
      const orgId = String(args.p_org);
      const customerId = String(args.p_customer);
      const messageIdHash = String(args.p_message_id_hash);
      const messageKey = `${orgId}:${customerId}:${messageIdHash}`;
      const fingerprint = JSON.stringify([
        args.p_mode,
        args.p_input,
        args.p_request_task_id,
        args.p_request_context_id,
        args.p_expected_version,
      ]);
      const priorMessage = mocks.checkpointMessages.get(messageKey);
      if (priorMessage) {
        if (priorMessage.fingerprint !== fingerprint) throw new AppError('CONFLICT', 'Fingerprint mismatch.');
        const job = mocks.checkpointJobs.get(priorMessage.taskKey);
        if (!job) throw new AppError('NOT_FOUND', 'Task not found.');
        const terminal = [TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_CANCELED]
          .includes(job.task.status.state);
        return checkpointEnvelope(job, priorMessage.complete || terminal ? 'replay' : 'busy', messageIdHash, priorMessage.complete);
      }

      let job = args.p_request_task_id
        ? mocks.checkpointJobs.get(`${orgId}:${customerId}:${args.p_request_task_id}`)
        : undefined;
      if (args.p_request_task_id && !job) throw new AppError('NOT_FOUND', 'Task not found.');
      if (job) {
        if ([TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_CANCELED].includes(job.task.status.state)) {
          return checkpointEnvelope(job, 'terminal', messageIdHash);
        }
        if (args.p_request_context_id && args.p_request_context_id !== job.task.contextId) throw new AppError('CONFLICT', 'Context mismatch.');
        if (args.p_expected_version !== job.version) throw new AppError('CONFLICT', 'Checkpoint version mismatch.');
        if (job.input.budgetCents !== (args.p_input as any).budgetCents
          || JSON.stringify(job.input.preferredStyles) !== JSON.stringify((args.p_input as any).preferredStyles)) {
          throw new AppError('CONFLICT', 'Input mismatch.');
        }
        if (job.leaseToken) throw new AppError('CONFLICT', 'Another message owns the active lease.');
        job.leaseToken = `lease-${crypto.randomUUID()}`;
        job.leaseFence += 1;
        job.messageIdHash = messageIdHash;
        job.task.status = { state: TaskState.TASK_STATE_WORKING, timestamp: new Date().toISOString(), message: undefined };
        job.task.metadata = checkpointTaskMetadata(job.mode, job.version, job.step);
      } else {
        const id = crypto.randomUUID();
        const contextId = String(args.p_request_context_id || crypto.randomUUID());
        const mode = String(args.p_mode);
        job = {
          orgId,
          customerId,
          mode,
          input: {
            budgetCents: (args.p_input as any).budgetCents,
            preferredStyles: structuredClone((args.p_input as any).preferredStyles),
          },
          task: {
            id,
            contextId,
            status: { state: TaskState.TASK_STATE_WORKING, timestamp: new Date().toISOString(), message: undefined },
            artifacts: [],
            history: [],
            metadata: checkpointTaskMetadata(mode, 0),
          },
          version: 0,
          step: 'queued',
          leaseToken: `lease-${crypto.randomUUID()}`,
          leaseFence: 1,
          messageIdHash,
        };
        mocks.checkpointJobs.set(`${orgId}:${customerId}:${id}`, job);
      }

      const resolvedTaskKey = `${orgId}:${customerId}:${job.task.id}`;
      mocks.checkpointMessages.set(messageKey, { fingerprint, taskKey: resolvedTaskKey, complete: false });
      return checkpointEnvelope(job, 'claimed', messageIdHash);
    }
    if (name === 'ambassadors_a2a_checkpoint_advance') {
      const job = mocks.checkpointJobs.get(taskKey);
      if (!job) throw new AppError('NOT_FOUND', 'Task not found.');
      if (args.p_expected_version !== job.version || args.p_lease_token !== job.leaseToken
        || args.p_lease_fence !== job.leaseFence || args.p_message_id_hash !== job.messageIdHash) {
        throw new AppError('CONFLICT', 'Stale execution lease.');
      }
      if (args.p_step === 'profile_loaded') {
        job.step = 'profile_loaded';
        job.version += 1;
        if (job.mode === 'checkpointed') {
          job.task.status = { state: TaskState.TASK_STATE_INPUT_REQUIRED, timestamp: new Date().toISOString(), message: undefined };
          job.task.metadata = checkpointTaskMetadata(job.mode, job.version, 'profile_loaded');
          job.leaseToken = null;
          mocks.checkpointMessages.get(`${job.orgId}:${job.customerId}:${job.messageIdHash}`).complete = true;
        } else {
          job.task.status = { state: TaskState.TASK_STATE_WORKING, timestamp: new Date().toISOString(), message: undefined };
          job.task.metadata = checkpointTaskMetadata(job.mode, job.version);
        }
      } else if (args.p_step === 'proposals_ready') {
        job.step = 'proposals_ready';
        job.version += 1;
        job.task.status = { state: TaskState.TASK_STATE_COMPLETED, timestamp: new Date().toISOString(), message: undefined };
        job.task.metadata = checkpointTaskMetadata(job.mode, job.version, 'proposals_ready');
        job.task.artifacts = [{
          artifactId: 'recommendation-proposals',
          name: 'Personalized product proposals',
          description: 'Simulated recommendations that require separate customer approval.',
          parts: [{ content: { $case: 'data', value: structuredClone(args.p_response) }, mediaType: 'application/json', filename: '', metadata: undefined }],
          metadata: { simulated: true, requiresCustomerApproval: true },
          extensions: [],
        }];
        job.leaseToken = null;
        mocks.checkpointMessages.get(`${job.orgId}:${job.customerId}:${job.messageIdHash}`).complete = true;
      } else if (args.p_step === 'failed') {
        job.step = 'failed';
        job.task.status = { state: TaskState.TASK_STATE_FAILED, timestamp: new Date().toISOString(), message: undefined };
        job.task.artifacts = [];
        job.task.metadata = checkpointTaskMetadata(job.mode, job.version);
        job.leaseToken = null;
        mocks.checkpointMessages.get(`${job.orgId}:${job.customerId}:${job.messageIdHash}`).complete = true;
      } else {
        throw new AppError('INVALID_INPUT', 'Unknown checkpoint step.');
      }
      return checkpointEnvelope(job, 'claimed', String(args.p_message_id_hash), false);
    }
    if (name === 'ambassadors_a2a_checkpoint_cancel') {
      const job = mocks.checkpointJobs.get(taskKey);
      if (!job) throw new AppError('NOT_FOUND', 'Task not found.');
      if (job.task.status.state === TaskState.TASK_STATE_CANCELED) return checkpointTask(job);
      if ([TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_REJECTED].includes(job.task.status.state)) {
        throw new AppError('CONFLICT', 'Terminal task.');
      }
      job.task.status = { state: TaskState.TASK_STATE_CANCELED, timestamp: new Date().toISOString(), message: undefined };
      job.task.artifacts = [];
      job.task.metadata = checkpointTaskMetadata(job.mode, job.version);
      job.leaseFence += 1;
      job.leaseToken = null;
      for (const [key, message] of mocks.checkpointMessages) {
        if (message.taskKey === taskKey) message.complete = true;
      }
      return checkpointTask(job);
    }
    if (name === 'ambassadors_record_a2a') return 'persisted-message-id';
    if (name === 'ambassadors_a2a_task_save') {
      const task = args.p_task as { id: string };
      mocks.taskSnapshots.set(`${args.p_org}:${args.p_customer}:${task.id}`, structuredClone(task));
      return null;
    }
    if (name === 'ambassadors_a2a_task_load') {
      return mocks.checkpointJobs.get(taskKey)?.task ?? mocks.taskSnapshots.get(taskKey);
    }
    if (name === 'ambassadors_a2a_task_list') {
      const prefix = `${args.p_org}:${args.p_customer}:`;
      const tasks = [...mocks.taskSnapshots.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, task]) => task);
      tasks.push(...[...mocks.checkpointJobs.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, job]) => job.task));
      return { tasks, totalSize: tasks.length };
    }
    return null;
  });
  mocks.getCustomer.mockImplementation(async (id: string) => ({ ...customer, id }));
  mocks.getCatalogWithStock.mockResolvedValue(inventory);
});

afterEach(() => {
  for (const [key, value] of Object.entries({
    AMBASSADORS_AUTH_MODE: originalEnvironment.mode,
    AMBASSADORS_LOCAL_DEMO: originalEnvironment.demo,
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
    expect(wireCard.description).toContain('task snapshots and explicitly committed checkpoints are persisted');
    expect(wireCard.description).toContain('Active synchronous execution streams cannot resume');
    expect(wireCard.capabilities.extensions).toContainEqual(expect.objectContaining({ uri: CHECKPOINT_EXTENSION_URI, params: {} }));
    expect(wireCard.capabilities.extensions[0].required ?? false).toBe(false);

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
    const completionCall = mocks.rpc.mock.calls.find(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready');
    expect(completionCall).toBeDefined();
    expect(completionCall?.[1]).toEqual(expect.objectContaining({
      p_org: 'northline',
      p_customer: 'maya',
      p_principal: 'personal_agent_demo',
      p_task_id: task.id,
      p_response: expect.objectContaining({ requiresCustomerApproval: true, simulated: true }),
    }));
    expect(JSON.stringify(completionCall)).not.toContain(bearerToken);
    expect(JSON.stringify(completionCall)).not.toContain('private prompt');
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'ambassadors_record_a2a')).toBe(false);
  });

  it('keeps a header-only checkpoint extension request on the synchronous path', async () => {
    const client = await makeClient(bearerToken);
    const result = await client.sendMessage(
      sendRequest({ messageId: 'header-only-checkpoint-extension' }, recommendationRequest()),
      checkpointOptions,
    );

    expect('status' in result && result.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect('status' in result && result.metadata?.[CHECKPOINT_EXTENSION_URI]).toBeUndefined();
    const claim = mocks.rpc.mock.calls.find(([name]) => name === 'ambassadors_a2a_checkpoint_claim');
    expect(claim?.[1].p_mode).toBe('sync');
  });

  it('keeps unrelated message extensions on the sync path and omits raw message history', async () => {
    const client = await makeClient(bearerToken);
    const task = await client.sendMessage(sendRequest({
      messageId: 'unknown-message-extension',
      extensions: ['urn:vendor:example'],
      metadata: { privatePrompt: 'do not retain arbitrary message metadata' },
    }, recommendationRequest()));

    expect('status' in task && task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect('status' in task && task.metadata?.[CHECKPOINT_EXTENSION_URI]).toBeUndefined();
    expect('status' in task && task.history).toEqual([]);
    expect(JSON.stringify(task)).not.toContain('privatePrompt');
    expect(JSON.stringify(task)).not.toContain('do not retain arbitrary message metadata');
    const claim = mocks.rpc.mock.calls.find(([name]) => name === 'ambassadors_a2a_checkpoint_claim');
    expect(claim?.[1].p_mode).toBe('sync');
  });

  it('runs checkpointed recommendation steps only after negotiated, versioned SDK calls', async () => {
    const extensionHeaders: string[] = [];
    const client = await makeClient(bearerToken, undefined, extensionHeaders);
    const firstRequest = checkpointRequest({ messageId: 'checkpoint-initial' });
    const first = await client.sendMessage(firstRequest, checkpointOptions);
    expect('status' in first && first.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    if (!('status' in first)) throw new Error('Expected a checkpointed task.');
    expect(first.metadata?.[CHECKPOINT_EXTENSION_URI]).toEqual({ checkpoint: 'profile_validation', checkpointVersion: 1 });
    expect(first.history).toEqual([]);
    expect(extensionHeaders.at(-1)).toContain(CHECKPOINT_EXTENSION_URI);

    const initialReplay = await client.sendMessage(firstRequest, checkpointOptions);
    expect('status' in initialReplay && initialReplay.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'profile_loaded')).toHaveLength(1);

    const resumeRequest = checkpointRequest({
      messageId: 'checkpoint-resume',
      taskId: first.id,
      contextId: first.contextId,
      expectedVersion: 1,
    });
    const completed = await client.sendMessage(resumeRequest, checkpointOptions);
    expect('status' in completed && completed.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    if (!('status' in completed)) throw new Error('Expected a completed checkpointed task.');
    expect(completed.metadata?.[CHECKPOINT_EXTENSION_URI]).toEqual({ checkpoint: 'proposals', checkpointVersion: 2 });
    const artifact = completed.artifacts.find((item) => item.artifactId === 'recommendation-proposals');
    expect(artifact?.parts[0].content).toMatchObject({ $case: 'data', value: { requiresCustomerApproval: true, simulated: true } });
    expect(JSON.stringify(completed)).not.toContain('checkpoint-initial');

    const completedReplay = await client.sendMessage(resumeRequest, checkpointOptions);
    expect('status' in completedReplay && completedReplay.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toHaveLength(1);
    expect([...mocks.checkpointJobs.values()].every((job) => !JSON.stringify(job.task).includes('checkpoint-initial'))).toBe(true);

    const persisted = await client.getTask({ tenant: 'northline', id: first.id }, checkpointOptions);
    expect(persisted.metadata?.[CHECKPOINT_EXTENSION_URI]).toEqual({ checkpoint: 'proposals', checkpointVersion: 2 });
    expect(extensionHeaders.at(-1)).toContain(CHECKPOINT_EXTENSION_URI);
  });

  it('rejects partial negotiation, malformed versions, stale versions, and checkpointed streaming before a claim', async () => {
    const client = await makeClient(bearerToken);
    const withoutHeader = await client.sendMessage(checkpointRequest({ messageId: 'missing-checkpoint-header' })).then(() => undefined, (error) => error);
    expect(errorInfoMetadata(withoutHeader)).toMatchObject({ extensionUri: CHECKPOINT_EXTENSION_URI, extensionReason: 'EXTENSION_NOT_NEGOTIATED' });
    expect(withoutHeader.envelopeCode).toBe(-32602);

    const withHeader = await makeClient(bearerToken);
    const malformedVersion = await withHeader.sendMessage(checkpointRequest({ messageId: 'invalid-checkpoint-version', expectedVersion: 0 }), checkpointOptions)
      .then(() => undefined, (error) => error);
    expect(errorInfoMetadata(malformedVersion)).toMatchObject({ extensionUri: CHECKPOINT_EXTENSION_URI, extensionReason: 'INVALID_CHECKPOINT_CONTROL' });
    expect(malformedVersion.envelopeCode).toBe(-32602);
    expect(mocks.rpc.mock.calls.some(([name]) => name === 'ambassadors_a2a_checkpoint_claim')).toBe(false);

    const first = await withHeader.sendMessage(checkpointRequest({ messageId: 'stale-version-initial' }), checkpointOptions);
    if (!('status' in first)) throw new Error('Expected a task.');
    const stale = await withHeader.sendMessage(checkpointRequest({
      messageId: 'stale-version-resume', taskId: first.id, contextId: first.contextId, expectedVersion: 2,
    }), checkpointOptions).then(() => undefined, (error) => error);
    expect(stale.envelopeCode).toBe(-32010);
    expect(errorInfoMetadata(stale)).toMatchObject({
      extensionUri: CHECKPOINT_EXTENSION_URI,
      extensionReason: 'CHECKPOINT_CONFLICT',
      expectedVersion: '2',
      currentVersion: '1',
    });

    const tooLargeStale = await withHeader.sendMessage(checkpointRequest({
      messageId: 'max-safe-stale-resume', taskId: first.id, contextId: first.contextId, expectedVersion: Number.MAX_SAFE_INTEGER,
    }), checkpointOptions).then(() => undefined, (error) => error);
    expect(tooLargeStale.envelopeCode).toBe(-32010);
    expect(errorInfoMetadata(tooLargeStale)).toMatchObject({ expectedVersion: String(Number.MAX_SAFE_INTEGER), currentVersion: '1' });

    const outsideSafeRange = await withHeader.sendMessage(checkpointRequest({
      messageId: 'unsafe-integer-resume', taskId: first.id, contextId: first.contextId, expectedVersion: Number.MAX_SAFE_INTEGER + 1,
    }), checkpointOptions).then(() => undefined, (error) => error);
    expect(outsideSafeRange.envelopeCode).toBe(-32602);
    expect(errorInfoMetadata(outsideSafeRange)).toMatchObject({ extensionReason: 'INVALID_CHECKPOINT_CONTROL' });

    const claimCount = mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_a2a_checkpoint_claim').length;
    const streamed = await (async () => {
      try {
        for await (const _event of withHeader.sendMessageStream(checkpointRequest({ messageId: 'checkpoint-stream' }), checkpointOptions)) {
          // A checkpoint request must fail before producing a stream.
        }
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(streamed).toMatchObject({ envelopeCode: -32004 });
    expect(mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_a2a_checkpoint_claim')).toHaveLength(claimCount);
  });

  it('cancels a paused checkpoint idempotently and never resumes it with a new message ID', async () => {
    const client = await makeClient(bearerToken);
    const first = await client.sendMessage(checkpointRequest({ messageId: 'cancel-initial' }), checkpointOptions);
    if (!('status' in first)) throw new Error('Expected a checkpointed task.');
    const canceled = await client.cancelTask({ tenant: 'northline', id: first.id, metadata: undefined }, checkpointOptions);
    expect(canceled.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    expect(canceled.metadata?.[CHECKPOINT_EXTENSION_URI]).toEqual({ checkpointVersion: 1 });
    expect(canceled.artifacts).toEqual([]);

    const repeat = await client.cancelTask({ tenant: 'northline', id: first.id, metadata: undefined }, checkpointOptions);
    expect(repeat).toMatchObject({ id: first.id, status: { state: TaskState.TASK_STATE_CANCELED } });
    const sameMessage = await client.sendMessage(checkpointRequest({ messageId: 'cancel-initial' }), checkpointOptions);
    expect('status' in sameMessage && sameMessage.status?.state).toBe(TaskState.TASK_STATE_CANCELED);
    const freshMessageRequest = checkpointRequest({
      messageId: 'cancel-restart', taskId: first.id, contextId: first.contextId, expectedVersion: 1,
    });
    const freshMessage = await client.sendMessage(freshMessageRequest, checkpointOptions).then(() => undefined, (error) => error);
    expect(freshMessage.envelopeCode).toBe(-32004);
    const freshMessageRetry = await client.sendMessage(freshMessageRequest, checkpointOptions).then(() => undefined, (error) => error);
    expect(freshMessageRetry.envelopeCode).toBe(-32004);
    expect(mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_a2a_checkpoint_cancel')).toHaveLength(2);
  });

  it('deduplicates the default synchronous send by message ID and returns the current terminal snapshot', async () => {
    const client = await makeClient(bearerToken);
    const request = sendRequest({ messageId: 'sync-replay' }, recommendationRequest());
    const first = await client.sendMessage(request);
    const replay = await client.sendMessage(request);
    if (!('status' in first) || !('status' in replay)) throw new Error('Expected A2A tasks.');
    expect('status' in first && first.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect('status' in replay && replay.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(replay.id).toBe(first.id);
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toHaveLength(1);

    const changedFingerprint = await client.sendMessage(sendRequest({ messageId: 'sync-replay' }, recommendationRequest({ budgetCents: 14900 })))
      .then(() => undefined, (error) => error);
    expect(changedFingerprint.envelopeCode).toBe(-32010);
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toHaveLength(1);

    const terminalRequest = sendRequest({ messageId: 'sync-terminal-new-id', taskId: first.id, contextId: first.contextId }, recommendationRequest());
    const terminalAttempt = await client.sendMessage(terminalRequest).then(() => undefined, (error) => error);
    const terminalRetry = await client.sendMessage(terminalRequest).then(() => undefined, (error) => error);
    expect(terminalAttempt.envelopeCode).toBe(-32004);
    expect(terminalRetry.envelopeCode).toBe(-32004);
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toHaveLength(1);
  });

  it('preserves the default SDK context-only and task-only message identifiers', async () => {
    const client = await makeClient(bearerToken);
    const requestContextId = 'existing-conversation-context';
    const first = await client.sendMessage(sendRequest({ messageId: 'context-only', contextId: requestContextId }, recommendationRequest()));
    if (!('status' in first)) throw new Error('Expected an A2A task.');
    expect(first.contextId).toBe(requestContextId);

    const taskOnly = sendRequest({ messageId: 'task-id-only-terminal', taskId: first.id }, recommendationRequest());
    const firstAttempt = await client.sendMessage(taskOnly).then(() => undefined, (error) => error);
    const retry = await client.sendMessage(taskOnly).then(() => undefined, (error) => error);
    expect(firstAttempt.envelopeCode).toBe(-32004);
    expect(retry.envelopeCode).toBe(-32004);
    const claim = mocks.rpc.mock.calls.find(([name, args]) => name === 'ambassadors_a2a_checkpoint_claim' && args.p_request_task_id === first.id);
    expect(claim?.[1]).toMatchObject({ p_request_task_id: first.id, p_request_context_id: null });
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
    ] }))).rejects.toThrow(/structured recommendation request/i);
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
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toHaveLength(1);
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
    const request = sendRequest({ messageId: 'sync-stream-replay' }, recommendationRequest());
    for await (const event of client.sendMessageStream(request)) events.push(event);
    expect(events.length).toBeGreaterThan(0);
    expect(events.map((event) => event.payload?.$case)).toEqual(['task', 'statusUpdate', 'artifactUpdate', 'statusUpdate']);
    expect(events[0].payload?.$case === 'task' && events[0].payload.value.status?.state).toBe(TaskState.TASK_STATE_SUBMITTED);
    expect(events[1].payload?.$case === 'statusUpdate' && events[1].payload.value.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(events[2].payload?.$case).toBe('artifactUpdate');
    expect(events[3].payload?.$case === 'statusUpdate' && events[3].payload.value.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(observedContentTypes).toContain('text/event-stream');
    const replayEvents = [];
    for await (const event of client.sendMessageStream(request)) replayEvents.push(event);
    expect(replayEvents).toHaveLength(1);
    expect(replayEvents[0].payload?.$case).toBe('task');
    expect(mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toHaveLength(1);

    const changedMessage = sendRequest({ messageId: 'sync-stream-replay' }, recommendationRequest({ budgetCents: 14900 }));
    const conflict = await (async () => {
      try {
        for await (const _event of client.sendMessageStream(changedMessage)) {
          // A changed message ID fingerprint must be reported as a typed protocol conflict.
        }
        return undefined;
      } catch (error) {
        return error as { cause?: { envelopeCode?: number; data?: unknown } };
      }
    })();
    expect(conflict?.cause?.envelopeCode).toBe(-32010);
    expect(errorInfoMetadata(conflict?.cause)).toMatchObject({
      extensionUri: CHECKPOINT_EXTENSION_URI,
      extensionReason: 'CHECKPOINT_CONFLICT',
    });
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

describe('local A2A feedback generation', () => {
  beforeEach(() => { vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); mocks.getCatalogWithStock.mockResolvedValue(inventory.map(item => ({ ...item, storeQty: 1 }))); });
  afterEach(() => vi.unstubAllEnvs());
  const vote = (productId: string, value: 'more_like_this' | 'not_for_me') => ({ productId, productName: 'PRIVATE ANCHOR NAME', value, updatedAt: '2026-10-29T00:00:00Z' });
  function votes(feedback: ReturnType<typeof vote>[]) { mocks.feedback.mockResolvedValue({ customerId: 'maya', revision: 37, feedback }); }
  function proposals(task: Task) {
    const content = task.artifacts.find(item => item.artifactId === 'recommendation-proposals')?.parts[0].content;
    if (content?.$case !== 'data') throw new Error('Missing proposals');
    return content.value.proposals as { productId: string; priceCents: number; rationale: string }[];
  }
  async function send() {
    const client = await makeClient(bearerToken);
    const task = await client.sendMessage(sendRequest({}, recommendationRequest()));
    if (!('status' in task)) throw new Error('Missing task');
    return { client, task };
  }
  it('uses canonical skincare purchase exclusions for new execution and preserves committed replay', async () => {
    const beautyCustomer = { ...customer, preferredStyles: [], preferredColors: [], beauty: { routineInterests: ['cleanse', 'hydration'],
      productPreferences: ['lightweight'], vipEarlyAccess: false, source: 'customer_confirmation', updatedAt: new Date().toISOString() } };
    const skincareInventory = [
      { product: { ...inventory[0].product, id: 'dew-cleanser', name: 'Soft Reset Cleanser', priceCents: 2800,
        beauty: { routineStep: 'cleanse', benefits: ['cleanse'], features: ['lightweight'] } }, onlineQty: 10, storeQty: 10 },
      { product: { ...inventory[1].product, id: 'dew-essence', name: 'Daily Dew Essence', priceCents: 3200,
        beauty: { routineStep: 'essence', benefits: ['hydration'], features: ['lightweight'] } }, onlineQty: 10, storeQty: 10 },
    ];
    mocks.getCustomer.mockResolvedValue(beautyCustomer);
    mocks.getCatalogWithStock.mockResolvedValue(skincareInventory);
    let history = [{ orderId: 'old-order', productId: 'dew-cleanser', productName: 'Soft Reset Cleanser', totalCents: 2800, purchasedAt: new Date().toISOString() }];
    const original = mocks.rpc.getMockImplementation()!;
    mocks.rpc.mockImplementation(async (name, args) => {
      if (name === 'ambassadors_local_context_get') return { customer: beautyCustomer, purchaseHistory: history, revision: 1,
        updatedAt: new Date().toISOString(), source: 'customer_confirmation', notes: '', messagePreference: 'proactive' };
      if (name === 'ambassadors_local_recommendation_feedback_get') return mocks.feedback(args);
      if (name === 'ambassadors_local_merchant_order_history') return [];
      return original(name, args);
    });
    const client = await makeClient(bearerToken);
    const request = sendRequest({ messageId: 'skincare-purchase-parity' }, recommendationRequest({ preferredStyles: [] }));
    const task = await client.sendMessage(request);
    if (!('status' in task)) throw new Error('Missing task');
    expect(proposals(task).map(value => value.productId)).toEqual(['dew-essence']);
    history = [];
    const replay = await client.sendMessage(request);
    if (!('status' in replay)) throw new Error('Missing replay task');
    expect(proposals(replay)).toEqual(proposals(task));
    expect(mocks.rpc.mock.calls.filter(([name]) => name === 'ambassadors_local_context_get')).toHaveLength(1);
  });

  it('preserves no-feedback ranking and applies likes/clear without exposing private explanations', async () => {
    const baseline = await send();
    expect(proposals(baseline.task).map(p => p.productId)).toEqual(['denim-wide-01', 'cardigan-cream-01']);
    votes([vote('cardigan-cream-01', 'more_like_this')]);
    const liked = await send();
    expect(proposals(liked.task)[0].productId).toBe('cardigan-cream-01');
    const saved = await liked.client.getTask({ tenant: 'northline', id: liked.task.id });
    for (const output of [liked.task, saved, ...mocks.rpc.mock.calls.filter(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready').map(([, args]) => args.p_response)]) {
      const wire = JSON.stringify(output);
      for (const privateValue of ['PRIVATE ANCHOR NAME', 'more_like_this', 'feedback', 'revision', 'score']) expect(wire).not.toContain(privateValue);
    }
    expect(proposals(liked.task).every(p => Array.from(p.rationale).length > 0 && Array.from(p.rationale).length <= 300)).toBe(true);
    votes([]);
    expect(proposals((await send()).task).map(p => p.productId)).toEqual(proposals(baseline.task).map(p => p.productId));
  });
  it.each([{ priceCents: 99999, onlineQty: 1, storeQty: 1 }, { priceCents: 6800, onlineQty: 0, storeQty: 0 }])('uses a full catalog anchor outside candidate eligibility %j', async (scope) => {
    const anchor = { ...inventory[1], product: { ...inventory[1].product, id: 'private-anchor', name: 'SECRET LIKED ITEM', priceCents: scope.priceCents }, onlineQty: scope.onlineQty, storeQty: scope.storeQty };
    mocks.getCatalogWithStock.mockResolvedValue([...inventory.map(item => ({ ...item, storeQty: 1 })), anchor]);
    votes([vote('private-anchor', 'more_like_this')]);
    const { task, client } = await send();
    expect(proposals(task)[0].productId).toBe('cardigan-cream-01');
    expect(proposals(task).some(p => p.productId === 'private-anchor')).toBe(false);
    expect(JSON.stringify(task)).not.toContain('SECRET LIKED ITEM');
    expect(JSON.stringify(await client.getTask({ tenant: 'northline', id: task.id }))).not.toContain('SECRET LIKED ITEM');
  });
  it('returns valid empty proposals when every candidate is disliked', async () => {
    votes(inventory.map(item => vote(item.product.id, 'not_for_me')));
    const { task } = await send();
    expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(proposals(task)).toEqual([]);
  });
  it('reads current feedback only after profile pause and never re-reads terminal replay/history', async () => {
    const client = await makeClient(bearerToken);
    const first = await client.sendMessage(checkpointRequest({ messageId: 'feedback-pause' }), checkpointOptions);
    if (!('status' in first)) throw new Error('Missing task');
    expect(mocks.feedback).not.toHaveBeenCalled();
    votes([vote('denim-wide-01', 'not_for_me')]);
    const request = checkpointRequest({ messageId: 'feedback-resume', taskId: first.id, contextId: first.contextId, expectedVersion: 1 });
    const completed = await client.sendMessage(request, checkpointOptions);
    if (!('status' in completed)) throw new Error('Missing task');
    expect(proposals(completed).map(p => p.productId)).toEqual(['cardigan-cream-01']);
    expect(mocks.feedback).toHaveBeenCalledTimes(1);
    votes(inventory.map(item => vote(item.product.id, 'not_for_me')));
    const replay = await client.sendMessage(request, checkpointOptions);
    const saved = await client.getTask({ tenant: 'northline', id: first.id });
    expect('status' in replay && proposals(replay)).toEqual(proposals(completed));
    expect(proposals(saved)).toEqual(proposals(completed));
    expect(mocks.feedback).toHaveBeenCalledTimes(1);
  });
  it.each(['missing RPC', 'foreign', 'malformed', 'unconfigured', 'demo disabled', 'unset mode', 'mixed mode', 'padded mode'])('fails closed on %s without final proposals', async (failure) => {
    if (failure === 'missing RPC') mocks.feedback.mockRejectedValue(new Error('missing RPC'));
    if (failure === 'foreign') mocks.feedback.mockResolvedValue({ customerId: 'other', revision: 0, feedback: [] });
    if (failure === 'malformed') mocks.feedback.mockResolvedValue({ customerId: 'maya', revision: -1, feedback: [] });
    if (failure === 'unconfigured') mocks.isDbConfigured.mockReturnValue(false);
    if (failure === 'unset mode') vi.stubEnv('AMBASSADORS_AUTH_MODE', undefined);
    if (failure === 'mixed mode') vi.stubEnv('AMBASSADORS_AUTH_MODE', 'LOCAL');
    if (failure === 'padded mode') vi.stubEnv('AMBASSADORS_AUTH_MODE', ' local ');
    if (failure === 'demo disabled') vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    if (failure === 'unconfigured') await expect(send()).rejects.toThrow(/not configured/);
    else { const { task } = await send(); expect(task.status?.state).toBe(TaskState.TASK_STATE_FAILED); }
    expect(mocks.rpc.mock.calls.some(([name, args]) => name === 'ambassadors_a2a_checkpoint_advance' && args.p_step === 'proposals_ready')).toBe(false);
  });
});
