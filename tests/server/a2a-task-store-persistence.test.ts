import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role, TaskState, type Task } from '@a2a-js/sdk';
import { ServerCallContext } from '@a2a-js/sdk/server';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), snapshots: new Map<string, Task>() }));

vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc }));

import { EXTERNAL_AGENT_CONTEXT_KEY } from '../../src/server/protocols/a2a/recommendation-executor';
import { A2A_CHECKPOINT_CONTEXT_KEY } from '../../src/server/protocols/a2a/checkpoint-context';
import { DurableA2ATaskStore } from '../../src/server/protocols/a2a/task-store';

const taskKey = (orgId: string, customerId: string, taskId: string) => `${orgId}:${customerId}:${taskId}`;

function contextFor(customerId = 'maya', orgId = 'northline', checkpointJob = false) {
  const principal = { actorId: 'personal_agent_demo', orgId, customerId, allowPurchases: false };
  const state = new Map<string, unknown>([[EXTERNAL_AGENT_CONTEXT_KEY, principal]]);
  if (checkpointJob) state.set(A2A_CHECKPOINT_CONTEXT_KEY, {});
  return new ServerCallContext({
    tenant: orgId,
    user: { isAuthenticated: true, userName: `${principal.actorId}:${customerId}` },
    state,
  });
}

function proposalArtifact(): Task['artifacts'][number] {
  return {
    artifactId: 'recommendation-proposals',
    name: 'Untrusted artifact title is discarded',
    description: 'Untrusted artifact description is discarded',
    parts: [{
      content: { $case: 'data', value: {
        proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Matches the profile.' }],
        requiresCustomerApproval: true,
        simulated: true,
      } },
      mediaType: 'application/json',
      filename: '',
      metadata: undefined,
    }],
    metadata: { callerSecret: 'must not persist' },
    extensions: [],
  };
}

function task(
  id: string,
  state: TaskState = TaskState.TASK_STATE_COMPLETED,
  timestamp = '2026-10-26T12:00:00.000Z',
): Task {
  return {
    id,
    contextId: 'context-maya-1',
    status: { state, timestamp, message: undefined },
    artifacts: [proposalArtifact()],
    history: [{
      messageId: `message-${id}`,
      contextId: 'context-maya-1',
      taskId: id,
      role: Role.ROLE_USER,
      parts: [{ content: { $case: 'text', value: 'private prompt must not persist' }, mediaType: 'text/plain', filename: '', metadata: undefined }],
      metadata: { authorizationToken: 'private-token-must-not-persist' },
      extensions: [],
      referenceTaskIds: [],
    }],
    metadata: { simulated: true, userSupplied: 'private metadata must not persist' },
  };
}

function listParams(overrides: Partial<Parameters<DurableA2ATaskStore['list']>[0]> = {}) {
  return {
    tenant: 'northline',
    contextId: '',
    status: TaskState.TASK_STATE_UNSPECIFIED,
    pageSize: 50,
    pageToken: '',
    historyLength: 0,
    statusTimestampAfter: undefined,
    includeArtifacts: false,
    ...overrides,
  };
}

beforeEach(() => {
  mocks.snapshots.clear();
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_a2a_task_save') {
      const snapshot = structuredClone(args.p_task as Task);
      mocks.snapshots.set(taskKey(String(args.p_org), String(args.p_customer), snapshot.id), snapshot);
      return null;
    }
    if (name === 'ambassadors_a2a_task_load') {
      const snapshot = mocks.snapshots.get(taskKey(String(args.p_org), String(args.p_customer), String(args.p_task_id)));
      return snapshot ? structuredClone(snapshot) : null;
    }
    if (name === 'ambassadors_a2a_task_list') {
      const prefix = `${args.p_org}:${args.p_customer}:`;
      let rows = [...mocks.snapshots.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, snapshot]) => structuredClone(snapshot));
      if (args.p_context_id) rows = rows.filter((row) => row.contextId === args.p_context_id);
      if (args.p_status !== null) rows = rows.filter((row) => row.status?.state === args.p_status);
      if (args.p_status_timestamp_after) {
        const after = Date.parse(String(args.p_status_timestamp_after));
        rows = rows.filter((row) => Date.parse(row.status?.timestamp ?? '') > after);
      }
      const totalSize = rows.length;
      rows.sort((a, b) => (b.status?.timestamp ?? '').localeCompare(a.status?.timestamp ?? '') || b.id.localeCompare(a.id));
      if (args.p_page_after_timestamp && args.p_page_after_task_id) {
        const cursorTimestamp = Date.parse(String(args.p_page_after_timestamp));
        const cursorId = String(args.p_page_after_task_id);
        rows = rows.filter((row) => {
          const rowTimestamp = Date.parse(row.status?.timestamp ?? '');
          return rowTimestamp < cursorTimestamp || (rowTimestamp === cursorTimestamp && row.id < cursorId);
        });
      }
      const pageSize = Number(args.p_page_size);
      rows = rows.slice(0, pageSize + 1);
      if (args.p_include_artifacts !== true) rows = rows.map((row) => ({ ...row, artifacts: [] }));
      return { tasks: rows, totalSize };
    }
    throw new Error(`Unexpected RPC ${name}`);
  });
});

afterEach(() => vi.clearAllMocks());

describe('durable A2A task store', () => {
  it('persists only a minimized terminal snapshot across store instances', async () => {
    const firstProcess = new DurableA2ATaskStore();
    const context = contextFor();
    await firstProcess.save(task('restart-task'), context);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_a2a_task_save', expect.objectContaining({
      p_org: 'northline', p_customer: 'maya',
    }));
    const databaseTask = mocks.snapshots.get(taskKey('northline', 'maya', 'restart-task'));
    expect(databaseTask?.history).toEqual([]);
    expect(databaseTask?.metadata).toEqual({ simulated: true, transportTaskDurability: 'durable_task_snapshot' });
    expect(databaseTask?.artifacts).toMatchObject([{ artifactId: 'recommendation-proposals', name: 'Personalized product proposals' }]);
    expect(JSON.stringify(databaseTask)).not.toContain('private prompt');
    expect(JSON.stringify(databaseTask)).not.toContain('private-token');
    expect(JSON.stringify(databaseTask)).not.toContain('userSupplied');
    expect(JSON.stringify(databaseTask)).not.toContain('callerSecret');

    await expect(new DurableA2ATaskStore().load('restart-task', context)).resolves.toMatchObject({
      id: 'restart-task',
      status: { state: TaskState.TASK_STATE_COMPLETED },
      history: [],
    });
  });

  it('leaves checkpoint job persistence to the transactional checkpoint RPCs', async () => {
    const store = new DurableA2ATaskStore();
    const context = contextFor('maya', 'northline', true);
    await store.save(task('active-checkpoint-task', TaskState.TASK_STATE_WORKING), context);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.snapshots.size).toBe(0);
  });

  it('keeps customer scope on load and list, and preserves canceled terminal status', async () => {
    const store = new DurableA2ATaskStore();
    const mayaContext = contextFor('maya');
    const jordanContext = contextFor('jordan');
    await store.save(task('same-task-id', TaskState.TASK_STATE_CANCELED), mayaContext);

    await expect(new DurableA2ATaskStore().load('same-task-id', mayaContext)).resolves.toMatchObject({
      status: { state: TaskState.TASK_STATE_CANCELED },
    });
    await expect(new DurableA2ATaskStore().load('same-task-id', jordanContext)).resolves.toBeUndefined();
    await expect(new DurableA2ATaskStore().list(listParams(), jordanContext)).resolves.toMatchObject({
      tasks: [], totalSize: 0,
    });
    expect(mocks.rpc.mock.calls.every(([, args]) => args.p_org === 'northline')).toBe(true);
  });

  it('uses the official SDK task-list filters, cursor, and artifact flag', async () => {
    const store = new DurableA2ATaskStore();
    const context = contextFor();
    await store.save(task('task-a', TaskState.TASK_STATE_COMPLETED, '2026-10-26T12:00:00.000Z'), context);
    await store.save(task('task-b', TaskState.TASK_STATE_FAILED, '2026-10-26T12:01:00.000Z'), context);
    await store.save(task('task-c', TaskState.TASK_STATE_CANCELED, '2026-10-26T12:02:00.000Z'), context);

    const first = await store.list(listParams({ pageSize: 2 }), context);
    expect(first.tasks.map((item) => item.id)).toEqual(['task-c', 'task-b']);
    expect(first.tasks.every((item) => item.artifacts.length === 0)).toBe(true);
    expect(first.totalSize).toBe(3);
    expect(first.nextPageToken).not.toBe('');

    const second = await new DurableA2ATaskStore().list(listParams({ pageSize: 2, pageToken: first.nextPageToken, includeArtifacts: true }), context);
    expect(second.tasks.map((item) => item.id)).toEqual(['task-a']);
    expect(second.tasks[0].artifacts).toHaveLength(1);
    expect(second.nextPageToken).toBe('');
    expect(second.totalSize).toBe(3);

    const failed = await store.list(listParams({ status: TaskState.TASK_STATE_FAILED, includeArtifacts: true }), context);
    expect(failed.tasks.map((item) => item.id)).toEqual(['task-b']);
  });

  it('returns no stored tasks for an untrusted or mismatched ServerCallContext', async () => {
    const store = new DurableA2ATaskStore();
    await store.save(task('scoped-task'), contextFor());
    const mismatch = new ServerCallContext({
      tenant: 'other-org',
      user: { isAuthenticated: true, userName: 'personal_agent_demo:maya' },
      state: new Map([[EXTERNAL_AGENT_CONTEXT_KEY, { actorId: 'personal_agent_demo', orgId: 'northline', customerId: 'maya', allowPurchases: false }]]),
    });
    await expect(store.load('scoped-task', mismatch)).resolves.toBeUndefined();
    await expect(store.list(listParams(), mismatch)).resolves.toMatchObject({ tasks: [], totalSize: 0 });
  });
});

const database = process.env.AMBASSADORS_A2A_TASK_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const allowedDatabase = 'ambassadors_a2a_tasks_test';
const literal = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;

function sql<T = unknown>(statement: string): T {
  try {
    const result = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      input: statement,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return (result === 't' ? true : result === 'f' ? false : result ? JSON.parse(result) : undefined) as T;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    throw new Error(stderr.match(/ERROR:\s+([A-Z_]+)/)?.[1] || 'A2A task database test query failed');
  }
}

function sqlAsync<T = unknown>(statement: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', () => reject(new Error('A2A task database test query failed')));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr.match(/ERROR:\s+([A-Z_]+)/)?.[1] || 'A2A task database test query failed'));
        return;
      }
      const result = stdout.trim();
      resolve((result === 't' ? true : result === 'f' ? false : result ? JSON.parse(result) : undefined) as T);
    });
    child.stdin.end(statement);
  });
}

type Claim = {
  task: Task;
  version: number;
  checkpointStep: string;
  mode: 'sync' | 'checkpointed';
  claimState: 'claimed' | 'busy' | 'replay' | 'terminal';
  messageComplete: boolean;
  leaseToken?: string;
  leaseFence: number;
  leaseExpiresAt?: string;
  messageIdHash: string;
};

type A2ARequest = { intent: 'recommend_and_prepare_cart'; budgetCents: number; preferredStyles: string[] };
const request: A2ARequest = { intent: 'recommend_and_prepare_cart', budgetCents: 15000, preferredStyles: ['minimal'] };
const proposals = {
  proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Matches the current profile.' }],
  requiresCustomerApproval: true,
  simulated: true,
};
const nullableText = (value: string | null) => value === null ? 'null' : literal(value);
const nullableNumber = (value: number | null) => value === null ? 'null' : String(value);
const nullableJson = (value: unknown) => value === null ? 'null' : json(value);
const messageHash = () => randomUUID().replaceAll('-', '').padEnd(64, '0').slice(0, 64);

function claimSql(
  hash: string,
  mode: 'sync' | 'checkpointed' = 'checkpointed',
  input: A2ARequest = request,
  taskId: string | null = null,
  contextId: string | null = null,
  expectedVersion: number | null = null,
  seconds = 30,
): Claim {
  return sql<Claim>(`set role service_role; select public.ambassadors_a2a_checkpoint_claim(
    'northline','maya','personal_agent_demo',${literal(hash)},${literal(mode)},${json(input)},
    ${nullableText(taskId)},${nullableText(contextId)},${nullableNumber(expectedVersion)},${seconds}
  );`);
}

function claimSqlAsync(
  hash: string,
  mode: 'sync' | 'checkpointed' = 'checkpointed',
  input: A2ARequest = request,
  taskId: string | null = null,
  contextId: string | null = null,
  expectedVersion: number | null = null,
  seconds = 30,
): Promise<Claim> {
  return sqlAsync<Claim>(`set role service_role; select public.ambassadors_a2a_checkpoint_claim(
    'northline','maya','personal_agent_demo',${literal(hash)},${literal(mode)},${json(input)},
    ${nullableText(taskId)},${nullableText(contextId)},${nullableNumber(expectedVersion)},${seconds}
  );`);
}

function advanceSql(
  claim: Claim,
  step: 'profile_loaded' | 'proposals_ready' | 'failed',
  response: unknown = null,
  hash = claim.messageIdHash,
): Claim {
  return sql<Claim>(`set role service_role; select public.ambassadors_a2a_checkpoint_advance(
    'northline','maya','personal_agent_demo',${literal(hash)},${literal(claim.task.id)},${claim.version},
    ${literal(claim.leaseToken)},${claim.leaseFence},${literal(step)},${nullableJson(response)}
  );`);
}

function advanceSqlAsync(
  claim: Claim,
  step: 'profile_loaded' | 'proposals_ready' | 'failed',
  response: unknown = null,
  hash = claim.messageIdHash,
): Promise<Claim> {
  return sqlAsync<Claim>(`set role service_role; select public.ambassadors_a2a_checkpoint_advance(
    'northline','maya','personal_agent_demo',${literal(hash)},${literal(claim.task.id)},${claim.version},
    ${literal(claim.leaseToken)},${claim.leaseFence},${literal(step)},${nullableJson(response)}
  );`);
}

function cancelSql(claim: Claim): Task {
  return sql<Task>(`set role service_role; select public.ambassadors_a2a_checkpoint_cancel(
    'northline','maya','personal_agent_demo',${literal(claim.task.id)}
  );`);
}

function errorResult<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  return promise.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : 'unknown' }),
  );
}

describe.skipIf(!database)('A2A task persistence on its allowlisted local database', () => {
  beforeEach(() => {
    const currentDatabase = sql<string>('select to_json(current_database());');
    if (currentDatabase !== allowedDatabase) throw new Error(`Refusing to reset outside ${allowedDatabase}.`);
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
  });

  it('saves and reads a minimized snapshot through service-role-only RPCs', () => {
    const taskId = `a2a-task-${randomUUID()}`;
    const snapshot = {
      id: taskId,
      contextId: `context-${randomUUID()}`,
      status: { state: TaskState.TASK_STATE_COMPLETED, timestamp: '2026-10-26T12:00:00.000Z' },
      artifacts: [],
      history: [],
      metadata: { simulated: true, transportTaskDurability: 'durable_task_snapshot' },
    };
    sql(`set role service_role; select public.ambassadors_a2a_task_save('northline','maya',${json(snapshot)});`);

    const loaded = sql<Task>(`set role service_role; select public.ambassadors_a2a_task_load('northline','maya',${literal(taskId)});`);
    expect(loaded).toMatchObject({ id: taskId, history: [], status: { state: TaskState.TASK_STATE_COMPLETED } });
    expect(sql<unknown>(`set role service_role; select coalesce(
      public.ambassadors_a2a_task_load('northline','jordan',${literal(taskId)}), 'null'::jsonb
    );`)).toBeNull();

    const rows = sql<{ tasks: Task[]; totalSize: number }>(`set role service_role; select public.ambassadors_a2a_task_list(
      'northline','maya',null,null,null,50,null,null,false
    );`);
    expect(rows.tasks.some((item) => item.id === taskId && item.artifacts.length === 0)).toBe(true);
    expect(rows.totalSize).toBeGreaterThanOrEqual(1);
    expect(() => sql(`set role service_role; select public.ambassadors_a2a_task_save('other-org','maya',${json(snapshot)});`)).toThrow('UNAUTHORIZED');

    const rawHistory = { ...snapshot, history: [{ role: 'user', parts: [{ text: 'private prompt must not persist' }] }] };
    expect(() => sql(`set role service_role; select public.ambassadors_a2a_task_save('northline','maya',${json(rawHistory)});`)).toThrow('INVALID_INPUT');
  });

  it('deduplicates synchronous messages and atomically records completion telemetry once', () => {
    const hash = messageHash();
    const initial = claimSql(hash, 'sync');
    expect(initial.claimState).toBe('claimed');
    expect(initial.version).toBe(0);
    expect(initial.task.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    expect(initial.task.metadata).not.toHaveProperty('urn:northline:a2a:checkpoint-control:v1');
    expect(sql(`set role service_role; select to_json(job_input) from public.a2a_task_snapshots where task_id=${literal(initial.task.id)};`))
      .toEqual({ budgetCents: 15000, preferredStyles: ['minimal'] });

    const busy = claimSql(hash, 'sync');
    expect(busy.claimState).toBe('busy');
    expect(busy.task.id).toBe(initial.task.id);
    expect(() => claimSql(hash, 'sync', { ...request, budgetCents: 14900 })).toThrow('CONFLICT');

    const profile = advanceSql(initial, 'profile_loaded');
    expect(profile.version).toBe(1);
    expect(profile.checkpointStep).toBe('profile_loaded');
    expect(profile.task.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    const completed = advanceSql(profile, 'proposals_ready', proposals);
    expect(completed.version).toBe(2);
    expect(completed.task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(completed.task.metadata).not.toHaveProperty('urn:northline:a2a:checkpoint-control:v1');
    expect(completed.task.artifacts).toHaveLength(1);

    const replay = claimSql(hash, 'sync');
    expect(replay.claimState).toBe('replay');
    expect(replay.task).toEqual(completed.task);
    const taskOnlyTerminalHash = messageHash();
    const taskOnlyTerminal = claimSql(taskOnlyTerminalHash, 'sync', request, completed.task.id);
    expect(taskOnlyTerminal.claimState).toBe('terminal');
    expect(taskOnlyTerminal.task.contextId).toBe(completed.task.contextId);
    expect(claimSql(taskOnlyTerminalHash, 'sync', request, completed.task.id).claimState).toBe('terminal');
    const existingConversation = claimSql(messageHash(), 'sync', request, null, 'conversation-existing');
    expect(existingConversation.task.contextId).toBe('conversation-existing');
    expect(sql(`set role service_role; select jsonb_build_object(
      'messages',(select count(*) from public.agent_messages where org_id='northline' and customer_id='maya' and request_kind='a2a_recommend_and_prepare_cart'),
      'requested',(select count(*) from public.agent_events where org_id='northline' and event_type='a2a_requested' and redacted_data->>'taskId'=${literal(initial.task.id)}),
      'completed',(select count(*) from public.agent_events where org_id='northline' and event_type='a2a_completed' and redacted_data->>'taskId'=${literal(initial.task.id)}),
      'orders',(select count(*) from public.orders where org_id='northline'),
      'receipts',(select count(*) from public.action_receipts where org_id='northline')
    );`)).toEqual({ messages: 1, requested: 1, completed: 1, orders: 0, receipts: 0 });
  });

  it('resumes checkpointed work with versioned metadata and revalidates frozen proposals', () => {
    const firstHash = messageHash();
    const initial = claimSql(firstHash);
    expect(initial.task.metadata).toMatchObject({
      'urn:northline:a2a:checkpoint-control:v1': { checkpointVersion: 0 },
    });

    const profile = advanceSql(initial, 'profile_loaded');
    expect(profile.messageComplete).toBe(true);
    expect(profile.version).toBe(1);
    expect(profile.task.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    expect(profile.task.metadata).toMatchObject({
      'urn:northline:a2a:checkpoint-control:v1': { checkpoint: 'profile_validation', checkpointVersion: 1 },
    });
    expect(sql(`set role service_role; select public.ambassadors_a2a_task_load(
      'northline','maya',${literal(initial.task.id)}
    );`)).toMatchObject({ status: { state: TaskState.TASK_STATE_INPUT_REQUIRED } });

    const continuationHash = messageHash();
    expect(() => claimSql(messageHash(), 'checkpointed', request,
      initial.task.id, initial.task.contextId, Number.MAX_SAFE_INTEGER)).toThrow('CONFLICT');
    const continuation = claimSql(continuationHash, 'checkpointed', request, initial.task.id, initial.task.contextId, 1);
    expect(continuation.claimState).toBe('claimed');
    expect(continuation.version).toBe(1);
    expect(() => claimSql(messageHash(), 'checkpointed', request, initial.task.id, initial.task.contextId, 0)).toThrow('CONFLICT');
    expect(() => advanceSql(continuation, 'proposals_ready', {
      ...proposals,
      proposals: [{ ...proposals.proposals[0], priceCents: 3201 }],
    })).toThrow('INVALID_INPUT');

    const completed = advanceSql(continuation, 'proposals_ready', proposals);
    expect(completed.version).toBe(2);
    expect(completed.task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
    expect(completed.task.metadata).toMatchObject({
      'urn:northline:a2a:checkpoint-control:v1': { checkpoint: 'proposals', checkpointVersion: 2 },
    });
    expect(claimSql(firstHash).task).toEqual(completed.task);
    expect(claimSql(continuationHash, 'checkpointed', request, initial.task.id, initial.task.contextId, 1).task)
      .toEqual(completed.task);
    const beforeTerminalRequestCount = sql<number>(`set role service_role; select count(*) from public.a2a_task_messages
      where task_id=${literal(initial.task.id)};`);
    const terminalHash = messageHash();
    expect(claimSql(terminalHash, 'checkpointed', request, initial.task.id, initial.task.contextId, 2).claimState)
      .toBe('terminal');
    expect(claimSql(terminalHash, 'checkpointed', request, initial.task.id, initial.task.contextId, 2).claimState)
      .toBe('terminal');
    expect(sql<number>(`set role service_role; select count(*) from public.a2a_task_messages
      where task_id=${literal(initial.task.id)};`)).toBe(beforeTerminalRequestCount);
    expect(sql(`set role service_role; select coalesce(public.ambassadors_a2a_task_load(
      'northline','jordan',${literal(initial.task.id)}
    ), 'null'::jsonb);`)).toBeNull();
    expect(sql(`set role service_role; select jsonb_build_object(
      'orders',(select count(*) from public.orders where org_id='northline'),
      'receipts',(select count(*) from public.action_receipts where org_id='northline')
    );`)).toEqual({ orders: 0, receipts: 0 });
  });

  it('serializes same-message claims and rejects stale workers after lease reclamation', async () => {
    const hash = messageHash();
    const [left, right] = await Promise.all([claimSqlAsync(hash), claimSqlAsync(hash)]);
    expect(left.task.id).toBe(right.task.id);
    expect([left.claimState, right.claimState].sort()).toEqual(['busy', 'claimed']);
    const firstOwner = left.claimState === 'claimed' ? left : right;
    expect(() => claimSql(messageHash(), 'checkpointed', request, firstOwner.task.id,
      firstOwner.task.contextId, 0)).toThrow('CONFLICT');
    sql(`set role service_role; update public.a2a_task_snapshots set lease_expires_at=clock_timestamp()-interval '1 second'
      where task_id=${literal(firstOwner.task.id)};`);
    const reclaimed = claimSql(hash);
    expect(reclaimed.claimState).toBe('claimed');
    expect(reclaimed.leaseFence).toBeGreaterThan(firstOwner.leaseFence);
    expect(() => advanceSql(firstOwner, 'profile_loaded')).toThrow('CONFLICT');
    expect(advanceSql(reclaimed, 'profile_loaded').task.status?.state).toBe(TaskState.TASK_STATE_INPUT_REQUIRED);
    expect(sql(`set role service_role; select jsonb_build_object(
      'tasks',(select count(*) from public.a2a_task_snapshots where customer_id='maya' and job_mode='checkpointed'),
      'messages',(select count(*) from public.a2a_task_messages where customer_agent_id=(select id from public.customer_agents where customer_id='maya'))
    );`)).toEqual({ tasks: 1, messages: 1 });
  });

  it('allows only one concurrent compare-and-swap checkpoint advance', async () => {
    const initial = claimSql(messageHash());
    const contenders = await Promise.all([
      errorResult(advanceSqlAsync(initial, 'profile_loaded')),
      errorResult(advanceSqlAsync(initial, 'profile_loaded')),
    ]);
    expect(contenders.filter((item) => item.ok)).toHaveLength(1);
    expect(contenders.filter((item) => !item.ok).map((item) => item.error)).toEqual(['CONFLICT']);
    expect(sql(`set role service_role; select jsonb_build_object(
      'state',(select status_state from public.a2a_task_snapshots where task_id=${literal(initial.task.id)}),
      'version',(select version from public.a2a_task_snapshots where task_id=${literal(initial.task.id)}),
      'step',(select checkpoint_step from public.a2a_task_snapshots where task_id=${literal(initial.task.id)})
    );`)).toEqual({ state: 6, version: 1, step: 'profile_loaded' });
  });

  it('serializes cancellation against completion and fences the losing worker', async () => {
    const initial = claimSql(messageHash());
    const profile = advanceSql(initial, 'profile_loaded');
    const continuation = claimSql(messageHash(), 'checkpointed', request, initial.task.id, initial.task.contextId, 1);
    const outcomes = await Promise.all([
      errorResult(advanceSqlAsync(continuation, 'proposals_ready', proposals)),
      errorResult(sqlAsync<Task>(`set role service_role; select public.ambassadors_a2a_checkpoint_cancel(
        'northline','maya','personal_agent_demo',${literal(initial.task.id)}
      );`)),
    ]);
    expect(outcomes.filter((item) => item.ok)).toHaveLength(1);
    expect(outcomes.filter((item) => !item.ok).map((item) => item.error)).toEqual(['CONFLICT']);
    const current = sql<{ status_state: number; version: number; lease_token_hash: string | null }>(
      `set role service_role; select jsonb_build_object('status_state',status_state,'version',version,'lease_token_hash',lease_token_hash)
       from public.a2a_task_snapshots where task_id=${literal(initial.task.id)};`,
    );
    expect([TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_CANCELED]).toContain(current.status_state);
    expect(current.lease_token_hash).toBeNull();
    const telemetry = sql<{ requested: number; completed: number }>(`set role service_role; select jsonb_build_object(
      'requested',(select count(*) from public.agent_events where event_type='a2a_requested' and redacted_data->>'taskId'=${literal(initial.task.id)}),
      'completed',(select count(*) from public.agent_events where event_type='a2a_completed' and redacted_data->>'taskId'=${literal(initial.task.id)})
    );`);
    expect(telemetry).toEqual(current.status_state === TaskState.TASK_STATE_COMPLETED
      ? { requested: 1, completed: 1 }
      : { requested: 0, completed: 0 });
    expect(profile.version).toBe(1);
  });

  it('scrubs A2A inputs and proposals on consent withdrawal while retaining only digests and task identifiers', () => {
    const completeHash = messageHash();
    const completeInitial = claimSql(completeHash);
    const completeProfile = advanceSql(completeInitial, 'profile_loaded');
    const completeContinuation = claimSql(messageHash(), 'checkpointed', request,
      completeInitial.task.id, completeInitial.task.contextId, completeProfile.version);
    advanceSql(completeContinuation, 'proposals_ready', proposals);

    const cancelHash = messageHash();
    const canceled = claimSql(cancelHash);
    cancelSql(canceled);
    const before = sql<{ tasks: Array<{ task_id: string; version: number; status_state: number }> }>(`set role service_role; select jsonb_build_object(
      'tasks',(select jsonb_agg(jsonb_build_object('task_id',task_id,'version',version,'status_state',status_state))
        from public.a2a_task_snapshots where customer_id='maya' and job_mode='checkpointed')
    );`);
    sql(`set role service_role; update public.customers set consented=false where org_id='northline' and id='maya';`);

    const after = sql<{ tasks: Array<{ task_id: string; version: number; status_state: number; checkpoint_step: string | null; job_input: unknown; lease_token_hash: string | null; snapshot: Task }> }>(`set role service_role; select jsonb_build_object(
      'tasks',(select jsonb_agg(jsonb_build_object('task_id',task_id,'version',version,'status_state',status_state,
        'checkpoint_step',checkpoint_step,'job_input',job_input,'lease_token_hash',lease_token_hash,'snapshot',snapshot))
        from public.a2a_task_snapshots where customer_id='maya' and job_mode='checkpointed')
    );`);
    expect(after.tasks).toHaveLength(2);
    for (const row of after.tasks) {
      const prior = before.tasks.find((candidate) => candidate.task_id === row.task_id)!;
      expect(row.version).toBe(prior.version);
      expect(row.status_state).toBe(prior.status_state === TaskState.TASK_STATE_COMPLETED
        ? TaskState.TASK_STATE_COMPLETED : TaskState.TASK_STATE_CANCELED);
      expect(row.checkpoint_step).toBe('scrubbed');
      expect(row.job_input).toBeNull();
      expect(row.lease_token_hash).toBeNull();
      expect(row.snapshot.artifacts).toEqual([]);
      expect(row.snapshot.history).toEqual([]);
      expect(JSON.stringify(row.snapshot)).not.toContain('minimal');
      expect(JSON.stringify(row.snapshot)).not.toContain('tee-black-01');
    }
    expect(() => claimSql(completeHash)).toThrow('UNAUTHORIZED');
    expect(sql(`set role service_role; select coalesce(public.ambassadors_a2a_task_load(
      'northline','maya',${literal(completeInitial.task.id)}
    ), 'null'::jsonb);`)).toBeNull();

    const messages = sql<Array<{ request_redacted: Record<string, unknown>; response_redacted: Record<string, unknown>; status: string }>>(
      `set role service_role; select coalesce(jsonb_agg(jsonb_build_object('request_redacted',request_redacted,
        'response_redacted',response_redacted,'status',status)), '[]'::jsonb)
       from public.agent_messages where org_id='northline' and customer_id='maya' and request_kind='a2a_recommend_and_prepare_cart';`,
    );
    expect(messages).toHaveLength(1);
    expect(messages[0].request_redacted).toMatchObject({ intent: 'recommend_and_prepare_cart', taskId: completeInitial.task.id });
    expect(messages[0].request_redacted).not.toHaveProperty('budgetCents');
    expect(messages[0].request_redacted).not.toHaveProperty('preferredStyles');
    expect(messages[0].response_redacted).not.toHaveProperty('proposals');
    expect(messages[0].status).toBe('completed');
    expect(sql(`set role service_role; select count(*) from public.a2a_task_messages where org_id='northline';`)).toBe(3);
    expect(sql(`set role service_role; select count(*) from public.mutation_receipts where org_id='northline' and action='a2a_exchange';`)).toBe(1);
  });

  it('rechecks current budget and styles before task reads and same-message replay', () => {
    const hash = messageHash();
    const initial = claimSql(hash, 'sync');
    const profile = advanceSql(initial, 'profile_loaded');
    advanceSql(profile, 'proposals_ready', proposals);
    sql(`set role service_role; update public.customers set budget_cents=10000, preferred_styles=array['classic']
      where org_id='northline' and id='maya';`);
    expect(sql(`set role service_role; select coalesce(public.ambassadors_a2a_task_load(
      'northline','maya',${literal(initial.task.id)}
    ), 'null'::jsonb);`)).toBeNull();
    const rows = sql<{ tasks: Task[]; totalSize: number }>(`set role service_role; select public.ambassadors_a2a_task_list(
      'northline','maya',null,null,null,50,null,null,true
    );`);
    expect(rows.tasks.some((taskItem) => taskItem.id === initial.task.id)).toBe(false);
    expect(() => claimSql(hash, 'sync')).toThrow('UNAUTHORIZED');
  });

  it('denies direct browser access to A2A snapshots, messages, and checkpoint RPCs', () => {
    expect(() => sql(`set role anon; select count(*) from public.a2a_task_messages;`)).toThrow();
    expect(() => sql(`set role authenticated; select count(*) from public.a2a_task_snapshots;`)).toThrow();
    expect(() => sql(`set role authenticated; select public.ambassadors_a2a_checkpoint_claim(
      'northline','maya','personal_agent_demo',${literal(messageHash())},'checkpointed',${json(request)},null,null,null,30
    );`)).toThrow();
  });
});
