import { Buffer } from 'node:buffer';
import { TaskState, type ListTasksRequest, type ListTasksResponse, type Task } from '@a2a-js/sdk';
import { RequestMalformedError } from '@a2a-js/sdk/errors';
import type { ServerCallContext, TaskStore } from '@a2a-js/sdk/server';
import { z } from 'zod';
import { ORG_ID, rpc } from '../../db';
import type { ExternalAgentPrincipal } from '../../policies/external-agent';
import { EXTERNAL_AGENT_CONTEXT_KEY } from './recommendation-executor';

const allowedCustomers = new Set(['maya', 'jordan', 'priya']);
const terminalStates = new Set<TaskState>([
  TaskState.TASK_STATE_COMPLETED,
  TaskState.TASK_STATE_FAILED,
  TaskState.TASK_STATE_CANCELED,
  TaskState.TASK_STATE_REJECTED,
]);

const proposalResponseSchema = z.object({
  proposals: z.array(z.object({
    productId: z.string().min(1).max(100),
    priceCents: z.number().int().positive(),
    rationale: z.string().min(1).max(300),
  }).strict()).max(3),
  requiresCustomerApproval: z.literal(true),
  simulated: z.literal(true),
}).strict();

type CustomerScope = { orgId: string; customerId: string };

function scopeFromContext(context: ServerCallContext): CustomerScope | undefined {
  const principal = context.state.get(EXTERNAL_AGENT_CONTEXT_KEY) as ExternalAgentPrincipal | undefined;
  if (!context.user?.isAuthenticated || !principal
    || principal.actorId !== 'personal_agent_demo'
    || principal.orgId !== ORG_ID
    || !allowedCustomers.has(principal.customerId)
    || context.user.userName !== `${principal.actorId}:${principal.customerId}`
    || context.tenant !== principal.orgId) {
    return undefined;
  }
  return { orgId: principal.orgId, customerId: principal.customerId };
}

function taskKey(scope: CustomerScope, taskId: string): string {
  return JSON.stringify([scope.orgId, scope.customerId, taskId]);
}

function safeArtifacts(artifacts: Task['artifacts']): Task['artifacts'] {
  const artifact = artifacts?.find((candidate) => candidate.artifactId === 'recommendation-proposals');
  if (!artifact) return [];

  const part = artifact.parts?.find((candidate) => candidate.mediaType === 'application/json' && candidate.content?.$case === 'data');
  if (!part || part.content?.$case !== 'data') return [];
  const parsed = proposalResponseSchema.safeParse(part.content.value);
  if (!parsed.success) return [];

  return [{
    artifactId: 'recommendation-proposals',
    name: 'Personalized product proposals',
    description: 'Simulated recommendations that require separate customer approval.',
    parts: [{ content: { $case: 'data', value: parsed.data }, mediaType: 'application/json', filename: '', metadata: undefined }],
    metadata: { simulated: true, requiresCustomerApproval: true },
    extensions: [],
  }];
}

function durableSnapshot(task: Task): Task | undefined {
  const status = task.status;
  if (!status || !terminalStates.has(status.state)) return undefined;
  if (!task.id || task.id.length > 200 || !task.contextId || task.contextId.length > 200
    || !status.timestamp || !Number.isFinite(Date.parse(status.timestamp))) {
    throw new RequestMalformedError('A completed A2A task is missing a valid identifier or status timestamp.');
  }

  return {
    id: task.id,
    contextId: task.contextId,
    status: { state: status.state, timestamp: status.timestamp, message: undefined },
    artifacts: safeArtifacts(task.artifacts ?? []),
    history: [],
    metadata: { simulated: true, transportTaskDurability: 'durable_task_snapshot' },
  };
}

function activeSnapshot(task: Task): Task {
  const status = task.status;
  if (!status || !task.id || task.id.length > 200 || !task.contextId || task.contextId.length > 200
    || !status.timestamp || !Number.isFinite(Date.parse(status.timestamp))) {
    throw new RequestMalformedError('An active A2A task is missing a valid identifier or status timestamp.');
  }

  return {
    id: task.id,
    contextId: task.contextId,
    status: { state: status.state, timestamp: status.timestamp, message: undefined },
    artifacts: safeArtifacts(task.artifacts ?? []),
    history: [],
    metadata: { simulated: true, transportTaskDurability: 'active_in_process' },
  };
}

function taskFromSnapshot(value: unknown): Task | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const task = value as Task;
  try {
    return durableSnapshot(task);
  } catch {
    return undefined;
  }
}

function encodePageToken(timestamp: string, id: string): string {
  return Buffer.from(`${timestamp}|${id}`, 'utf8').toString('base64');
}

function decodePageToken(pageToken: string | undefined): { timestamp: string; id: string } | undefined {
  if (!pageToken) return undefined;
  if (pageToken.length > 512 || !/^[A-Za-z0-9+/=_-]+$/.test(pageToken)) {
    throw new RequestMalformedError('Invalid task-list page token.');
  }
  const decoded = Buffer.from(pageToken, 'base64').toString('utf8');
  const separator = decoded.indexOf('|');
  if (separator <= 0 || separator === decoded.length - 1) {
    throw new RequestMalformedError('Invalid task-list page token.');
  }
  const timestamp = decoded.slice(0, separator);
  const id = decoded.slice(separator + 1);
  if (!Number.isFinite(Date.parse(timestamp)) || id.length > 200) {
    throw new RequestMalformedError('Invalid task-list page token.');
  }
  return { timestamp, id };
}

function statusTimestampAfter(value: string | undefined): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new RequestMalformedError('Invalid statusTimestampAfter value.');
  return new Date(timestamp).toISOString();
}

type TaskListSnapshot = { tasks?: unknown; totalSize?: unknown };

export class DurableA2ATaskStore implements TaskStore {
  private readonly activeTasks = new Map<string, Task>();

  async save(task: Task, context: ServerCallContext): Promise<void> {
    const scope = scopeFromContext(context);
    if (!scope) throw new RequestMalformedError('A trusted customer scope is required for task storage.');

    const key = taskKey(scope, task.id);
    const snapshot = durableSnapshot(task);
    if (!snapshot) {
      this.activeTasks.set(key, activeSnapshot(task));
      return;
    }

    await rpc<void>('ambassadors_a2a_task_save', {
      p_org: scope.orgId,
      p_customer: scope.customerId,
      p_task: snapshot,
    });
    task.metadata = snapshot.metadata;
    this.activeTasks.delete(key);
  }

  async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
    const scope = scopeFromContext(context);
    if (!scope) return undefined;

    const active = this.activeTasks.get(taskKey(scope, taskId));
    if (active) return structuredClone(active);

    const snapshot = await rpc<unknown>('ambassadors_a2a_task_load', {
      p_org: scope.orgId,
      p_customer: scope.customerId,
      p_task_id: taskId,
    });
    return taskFromSnapshot(snapshot);
  }

  async list(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const scope = scopeFromContext(context);
    if (!scope) return { tasks: [], nextPageToken: '', pageSize: 50, totalSize: 0 };

    const pageSize = Math.min(100, Math.max(1, Math.trunc(params.pageSize ?? 50)));
    const cursor = decodePageToken(params.pageToken);
    const result = await rpc<TaskListSnapshot>('ambassadors_a2a_task_list', {
      p_org: scope.orgId,
      p_customer: scope.customerId,
      p_context_id: params.contextId || null,
      p_status: params.status === undefined || params.status === TaskState.TASK_STATE_UNSPECIFIED ? null : params.status,
      p_status_timestamp_after: statusTimestampAfter(params.statusTimestampAfter),
      p_page_size: pageSize,
      p_page_after_timestamp: cursor?.timestamp ?? null,
      p_page_after_task_id: cursor?.id ?? null,
      p_include_artifacts: params.includeArtifacts === true,
    });
    const candidates = Array.isArray(result?.tasks)
      ? result.tasks.map(taskFromSnapshot).filter((task): task is Task => Boolean(task))
      : [];
    const totalSize = typeof result?.totalSize === 'number' && Number.isSafeInteger(result.totalSize)
      ? Math.max(0, result.totalSize)
      : candidates.length;
    const hasMore = candidates.length > pageSize;
    const tasks = candidates.slice(0, pageSize);
    const last = tasks.at(-1);
    return {
      tasks: params.includeArtifacts === true ? tasks : tasks.map((task) => ({ ...task, artifacts: [] })),
      nextPageToken: hasMore && last?.status?.timestamp ? encodePageToken(last.status.timestamp, last.id) : '',
      pageSize,
      totalSize,
    };
  }
}
