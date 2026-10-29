import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role, TaskState, type Task } from '@a2a-js/sdk';
import { DefaultRequestHandler, ServerCallContext } from '@a2a-js/sdk/server';
import { AppError } from '../../src/server/errors';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  getCustomer: vi.fn(),
  getCatalogWithStock: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc, isDbConfigured: () => true }));
vi.mock('../../src/server/repositories/reads', () => ({
  getCustomer: mocks.getCustomer,
  getCatalogWithStock: mocks.getCatalogWithStock,
}));

import { buildAgentCard } from '../../src/server/protocols/a2a/agent-card';
import { CheckpointAwareRequestHandler } from '../../src/server/protocols/a2a/checkpoint-request-handler';
import { CHECKPOINT_EXTENSION_URI, type A2ACheckpointClaim } from '../../src/server/protocols/a2a/checkpoint-context';
import { RecommendationExecutor, EXTERNAL_AGENT_CONTEXT_KEY } from '../../src/server/protocols/a2a/recommendation-executor';
import { DurableA2ATaskStore } from '../../src/server/protocols/a2a/task-store';

const principal = { actorId: 'personal_agent_demo', orgId: 'northline', customerId: 'maya', allowPurchases: false };
const customer = {
  id: 'maya',
  name: 'Maya Chen',
  segment: 'loyal' as const,
  preferredStyles: ['wide-leg'],
  preferredColors: ['navy'],
  size: 'M',
  budgetCents: 15000,
  consented: true,
};
const inventory = [{
  product: {
    id: 'denim-wide-01',
    name: 'Wide Leg Denim',
    category: 'Denim',
    color: 'navy',
    tags: ['wide-leg', 'classic'],
    priceCents: 8900,
    isSale: true,
    imageHint: 'navy Denim',
  },
  onlineQty: 1,
  storeQty: 0,
}];
const input = {
  customerId: 'maya',
  budgetCents: 15000,
  preferredStyles: ['wide-leg'],
  intent: 'recommend_and_prepare_cart',
  customerApprovalRequired: true,
};
const taskId = 'task-recovery-01';
const contextId = 'context-recovery-01';
const origin = 'http://localhost:3000';

type ClaimState = A2ACheckpointClaim['claimState'];
type Step = A2ACheckpointClaim['checkpointStep'];
type ClaimReply = Record<string, unknown> | (() => Record<string, unknown>);
type AdvanceReply = (args: Record<string, unknown>) => Record<string, unknown>;

let durableTask: Task | undefined;
let claimReplies: ClaimReply[];
let advanceReplies: Array<{ token: string; step: string; reply: AdvanceReply }>;
let advanceCalls: Array<{ token: string; step: string }>;
let onClaim: ((remaining: number) => void) | undefined;

function makeTask(
  state: TaskState,
  version: number,
  step: 'profile_validation' | 'proposals' | undefined,
  response?: unknown,
): Task {
  const artifacts: Task['artifacts'] = response ? [{
    artifactId: 'recommendation-proposals',
    name: 'Personalized product proposals',
    description: 'Simulated recommendations that require separate customer approval.',
    parts: [{ content: { $case: 'data', value: response }, mediaType: 'application/json', filename: '', metadata: undefined }],
    metadata: { simulated: true, requiresCustomerApproval: true },
    extensions: [],
  }] : [];
  return {
    id: taskId,
    contextId,
    status: { state, timestamp: `2026-10-26T12:00:${String(version).padStart(2, '0')}.000Z`, message: undefined },
    artifacts,
    history: [],
    metadata: {
      simulated: true,
      transportTaskDurability: 'durable_task_snapshot',
      [CHECKPOINT_EXTENSION_URI]: {
        ...(step ? { checkpoint: step } : {}),
        checkpointVersion: version,
      },
    },
  };
}

function claimEnvelope(
  task: Task,
  options: { version: number; step: Step; state: ClaimState; token?: string; fence: number; complete?: boolean },
): Record<string, unknown> {
  return {
    task,
    version: options.version,
    checkpointStep: options.step,
    mode: 'checkpointed',
    claimState: options.state,
    messageComplete: options.complete ?? false,
    leaseToken: options.token ?? null,
    leaseFence: options.fence,
    leaseExpiresAt: options.token ? '2026-10-26T12:00:30.000Z' : null,
  };
}

function profileReply(fence: number): AdvanceReply {
  const task = makeTask(TaskState.TASK_STATE_INPUT_REQUIRED, 1, 'profile_validation');
  return () => {
    durableTask = structuredClone(task);
    return claimEnvelope(task, { version: 1, step: 'profile_loaded', state: 'claimed', fence, complete: true });
  };
}

function proposalsReply(fence: number): AdvanceReply {
  return (args) => {
    const task = makeTask(TaskState.TASK_STATE_COMPLETED, 2, 'proposals', args.p_response);
    durableTask = structuredClone(task);
    return claimEnvelope(task, { version: 2, step: 'proposals_ready', state: 'claimed', fence, complete: true });
  };
}

function checkpointRequest(options: {
  messageId: string;
  taskId?: string;
  contextId?: string;
  expectedVersion?: number;
}) {
  return {
    tenant: 'northline',
    message: {
      messageId: options.messageId,
      taskId: options.taskId ?? '',
      contextId: options.contextId ?? '',
      role: Role.ROLE_USER,
      parts: [{ content: { $case: 'data' as const, value: input }, mediaType: 'application/json', filename: '', metadata: undefined }],
      metadata: {
        [CHECKPOINT_EXTENSION_URI]: {
          executionMode: 'checkpointed',
          ...(options.expectedVersion === undefined ? {} : { expectedVersion: options.expectedVersion }),
        },
      },
      extensions: [CHECKPOINT_EXTENSION_URI],
      referenceTaskIds: [],
    },
    configuration: undefined,
    metadata: undefined,
  };
}

function makeHandler(): CheckpointAwareRequestHandler {
  const sdkHandler = new DefaultRequestHandler(
    buildAgentCard(origin),
    new DurableA2ATaskStore(),
    new RecommendationExecutor(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { validateInputModes: true, keepBusAliveStates: [] },
  );
  return new CheckpointAwareRequestHandler(sdkHandler);
}

function makeContext(): ServerCallContext {
  return new ServerCallContext({
    tenant: principal.orgId,
    user: { isAuthenticated: true, userName: `${principal.actorId}:${principal.customerId}` },
    requestedExtensions: [CHECKPOINT_EXTENSION_URI],
    state: new Map([[EXTERNAL_AGENT_CONTEXT_KEY, principal]]),
  });
}

function configureBoundary(): void {
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_local_a2a_feedback_get') return { customerId: 'maya', revision: 0, feedback: [] };
    if (name === 'ambassadors_a2a_checkpoint_claim') {
      onClaim?.(claimReplies.length);
      const next = claimReplies.shift();
      const reply = typeof next === 'function' ? next() : next;
      if (!reply) throw new Error('Unexpected checkpoint claim.');
      return structuredClone(reply);
    }
    if (name === 'ambassadors_a2a_checkpoint_advance') {
      const token = String(args.p_lease_token);
      const step = String(args.p_step);
      advanceCalls.push({ token, step });
      const index = advanceReplies.findIndex((candidate) => candidate.token === token && candidate.step === step);
      if (index < 0) throw new AppError('CONFLICT', 'The persisted execution lease is no longer current.');
      const [candidate] = advanceReplies.splice(index, 1);
      return structuredClone(candidate.reply(args));
    }
    if (name === 'ambassadors_a2a_task_load') return durableTask ? structuredClone(durableTask) : null;
    throw new Error(`Unexpected RPC ${name}.`);
  });
}

beforeEach(() => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  durableTask = undefined;
  claimReplies = [];
  advanceReplies = [];
  advanceCalls = [];
  onClaim = undefined;
  mocks.getCustomer.mockImplementation(async (id: string) => ({ ...customer, id }));
  mocks.getCatalogWithStock.mockResolvedValue(inventory);
  configureBoundary();
});

afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe('A2A checkpoint process recovery', () => {
  it('recreates handlers after a committed profile checkpoint and replays completion without rerunning proposals', async () => {
    const queued = makeTask(TaskState.TASK_STATE_WORKING, 0, undefined);
    const profile = makeTask(TaskState.TASK_STATE_INPUT_REQUIRED, 1, 'profile_validation');
    durableTask = structuredClone(queued);
    claimReplies.push(
      claimEnvelope(queued, { version: 0, step: 'queued', state: 'claimed', token: 'lease-initial', fence: 1 }),
      claimEnvelope(profile, { version: 1, step: 'profile_loaded', state: 'replay', fence: 1, complete: true }),
      claimEnvelope(profile, { version: 1, step: 'profile_loaded', state: 'claimed', token: 'lease-resume', fence: 2 }),
      () => claimEnvelope(durableTask!, { version: 2, step: 'proposals_ready', state: 'replay', fence: 2, complete: true }),
    );
    advanceReplies.push(
      { token: 'lease-initial', step: 'profile_loaded', reply: profileReply(1) },
      { token: 'lease-resume', step: 'proposals_ready', reply: proposalsReply(2) },
    );

    const firstProcess = makeHandler();
    const first = await firstProcess.sendMessage(checkpointRequest({ messageId: 'message-profile' }), makeContext());
    expect('status' in first && first.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    expect(first).toMatchObject({ metadata: { [CHECKPOINT_EXTENSION_URI]: { checkpoint: 'profile_validation', checkpointVersion: 1 } } });
    expect(advanceCalls.filter(({ step }) => step === 'profile_loaded')).toHaveLength(1);

    // A fresh SDK handler has no process-local TaskStore state. Same-message replay is served by the RPC snapshot.
    const restartedForReplay = makeHandler();
    const replay = await restartedForReplay.sendMessage(checkpointRequest({ messageId: 'message-profile' }), makeContext());
    expect(replay).toEqual(first);
    expect(mocks.getCatalogWithStock).not.toHaveBeenCalled();

    const restartedForResume = makeHandler();
    const resumedRequest = checkpointRequest({
      messageId: 'message-proposals',
      taskId,
      contextId,
      expectedVersion: 1,
    });
    const completed = await restartedForResume.sendMessage(resumedRequest, makeContext());
    expect('status' in completed && completed.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(mocks.getCatalogWithStock).toHaveBeenCalledTimes(1);
    expect(advanceCalls.filter(({ step }) => step === 'proposals_ready')).toHaveLength(1);

    const restartedForCompletionReplay = makeHandler();
    const completionReplay = await restartedForCompletionReplay.sendMessage(resumedRequest, makeContext());
    expect(completionReplay).toEqual(completed);
    expect(mocks.getCatalogWithStock).toHaveBeenCalledTimes(1);
    expect(advanceCalls.filter(({ step }) => step === 'proposals_ready')).toHaveLength(1);
    expect(advanceCalls.filter(({ step }) => step === 'profile_loaded')).toHaveLength(1);
    expect('status' in completionReplay && completionReplay.history).toEqual([]);
    expect(JSON.stringify(completionReplay)).not.toContain('message-profile');
    expect(JSON.stringify(completionReplay)).not.toContain('message-proposals');
    expect('status' in completionReplay && completionReplay.artifacts?.[0]).toMatchObject({
      artifactId: 'recommendation-proposals',
      metadata: { simulated: true, requiresCustomerApproval: true },
    });
  });

  it('does not let a stale worker commit after claim recovery by a recreated handler', async () => {
    const queued = makeTask(TaskState.TASK_STATE_WORKING, 0, undefined);
    const working = makeTask(TaskState.TASK_STATE_WORKING, 0, undefined);
    const profile = makeTask(TaskState.TASK_STATE_INPUT_REQUIRED, 1, 'profile_validation');
    durableTask = structuredClone(queued);
    const now = { milliseconds: 0 };
    const leaseExpiresAt = 30_000;
    const firstClaim = claimEnvelope(working, { version: 0, step: 'queued', state: 'claimed', token: 'lease-old', fence: 1 });
    const replayWhileLeaseActive = claimEnvelope(working, { version: 0, step: 'queued', state: 'busy', fence: 1 });
    const reclaimed = claimEnvelope(working, { version: 0, step: 'queued', state: 'claimed', token: 'lease-new', fence: 2 });
    claimReplies.push(firstClaim, replayWhileLeaseActive, reclaimed);
    advanceReplies.push({ token: 'lease-new', step: 'profile_loaded', reply: profileReply(2) });
    onClaim = (remaining) => {
      if (remaining === 3 || remaining === 2) expect(now.milliseconds).toBeLessThan(leaseExpiresAt);
      if (remaining === 1) expect(now.milliseconds).toBeGreaterThanOrEqual(leaseExpiresAt);
    };

    let releaseOldRead!: (value: typeof customer) => void;
    let oldReadStarted!: () => void;
    const oldRead = new Promise<typeof customer>((resolve) => { releaseOldRead = resolve; });
    const waiting = new Promise<void>((resolve) => { oldReadStarted = resolve; });
    let readCount = 0;
    mocks.getCustomer.mockImplementation(async (id: string) => {
      readCount += 1;
      if (readCount === 2) {
        oldReadStarted();
        return oldRead;
      }
      return { ...customer, id };
    });

    const originalHandler = makeHandler();
    const originalRun = originalHandler.sendMessage(checkpointRequest({ messageId: 'message-interrupted' }), makeContext())
      .then((value) => ({ value }), (error: unknown) => ({ error }));
    await waiting;

    // This process has no shared in-memory handler/store; the persistence boundary reports the active lease as busy.
    const recreatedHandler = makeHandler();
    const busy = await recreatedHandler.sendMessage(checkpointRequest({ messageId: 'message-interrupted' }), makeContext());
    expect('status' in busy && busy.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(mocks.getCatalogWithStock).not.toHaveBeenCalled();

    // The fake clock only controls the boundary reply. SQL owns lease expiry and fencing in production.
    now.milliseconds = leaseExpiresAt + 1;
    const recoveredHandler = makeHandler();
    const recovered = await recoveredHandler.sendMessage(checkpointRequest({ messageId: 'message-interrupted' }), makeContext());
    expect('status' in recovered && recovered.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    expect(advanceCalls).toContainEqual({ token: 'lease-new', step: 'profile_loaded' });

    releaseOldRead(customer);
    const staleOutcome = await originalRun;
    expect(staleOutcome).toEqual({ value: profile });
    expect(advanceCalls.filter(({ token }) => token === 'lease-old')).toEqual([
      { token: 'lease-old', step: 'profile_loaded' },
      { token: 'lease-old', step: 'failed' },
    ]);
    expect(advanceReplies).toHaveLength(0);
    expect(durableTask).toEqual(profile);
    expect(mocks.getCatalogWithStock).not.toHaveBeenCalled();
  });
});
