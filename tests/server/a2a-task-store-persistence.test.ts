import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role, TaskState, type Task } from '@a2a-js/sdk';
import { ServerCallContext } from '@a2a-js/sdk/server';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), snapshots: new Map<string, Task>() }));

vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc }));

import { EXTERNAL_AGENT_CONTEXT_KEY } from '../../src/server/protocols/a2a/recommendation-executor';
import { DurableA2ATaskStore } from '../../src/server/protocols/a2a/task-store';

const taskKey = (orgId: string, customerId: string, taskId: string) => `${orgId}:${customerId}:${taskId}`;

function contextFor(customerId = 'maya', orgId = 'northline') {
  const principal = { actorId: 'personal_agent_demo', orgId, customerId, allowPurchases: false };
  return new ServerCallContext({
    tenant: orgId,
    user: { isAuthenticated: true, userName: `${principal.actorId}:${customerId}` },
    state: new Map([[EXTERNAL_AGENT_CONTEXT_KEY, principal]]),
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
  it('keeps active task state in-process and persists only a minimized terminal snapshot', async () => {
    const firstProcess = new DurableA2ATaskStore();
    const context = contextFor();
    const working = task('restart-task', TaskState.TASK_STATE_WORKING);
    await firstProcess.save(working, context);
    expect(mocks.rpc).not.toHaveBeenCalled();
    await expect(new DurableA2ATaskStore().load(working.id, context)).resolves.toBeUndefined();

    await firstProcess.save(task('restart-task'), context);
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

  it('keeps active task status updates but strips history, status messages, and caller metadata', async () => {
    const store = new DurableA2ATaskStore();
    const context = contextFor();
    const submitted = task('active-secret-task', TaskState.TASK_STATE_SUBMITTED);
    submitted.status!.message = submitted.history[0];
    submitted.metadata = { authorizationToken: 'bearer-active-secret', privatePrompt: 'active prompt secret' };
    await store.save(submitted, context);

    const working = task('active-secret-task', TaskState.TASK_STATE_WORKING, '2026-10-26T12:01:00.000Z');
    await store.save(working, context);

    const loaded = await store.load('active-secret-task', context);
    expect(loaded).toMatchObject({
      id: 'active-secret-task',
      status: { state: TaskState.TASK_STATE_WORKING, timestamp: '2026-10-26T12:01:00.000Z', message: undefined },
      history: [],
      metadata: { simulated: true, transportTaskDurability: 'active_in_process' },
    });
    expect(loaded?.artifacts).toMatchObject([{ artifactId: 'recommendation-proposals', name: 'Personalized product proposals' }]);
    expect(JSON.stringify(loaded)).not.toContain('private prompt must not persist');
    expect(JSON.stringify(loaded)).not.toContain('private-token-must-not-persist');
    expect(JSON.stringify(loaded)).not.toContain('bearer-active-secret');
    expect(JSON.stringify(loaded)).not.toContain('active prompt secret');
    expect(JSON.stringify(loaded)).not.toContain('callerSecret');
    expect(JSON.stringify(loaded)).not.toContain('Untrusted artifact title');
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
});
