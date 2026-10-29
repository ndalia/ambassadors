import { Buffer } from 'node:buffer';
import { TaskState, type ListTasksRequest, type ListTasksResponse, type Task } from '@a2a-js/sdk';
import { RequestMalformedError } from '@a2a-js/sdk/errors';
import type { ServerCallContext, TaskStore } from '@a2a-js/sdk/server';
import { AppError } from '../../errors';
import { ORG_ID, rpc } from '../../db';
import { getA2ADelegationId, type ExternalAgentPrincipal } from '../../policies/external-agent';
import { EXTERNAL_AGENT_CONTEXT_KEY } from './recommendation-executor';
import { A2A_CHECKPOINT_CONTEXT_KEY } from './checkpoint-context';
import { durableSnapshot, taskFromSnapshot } from './task-snapshot';

const allowedCustomers = new Set(['maya', 'jordan', 'priya']);

type CustomerScope = ExternalAgentPrincipal;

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
  return principal;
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
  async save(task: Task, context: ServerCallContext): Promise<void> {
    const scope = scopeFromContext(context);
    if (!scope) throw new RequestMalformedError('A trusted customer scope is required for task storage.');

    if (context.state.has(A2A_CHECKPOINT_CONTEXT_KEY)) return;

    if (getA2ADelegationId(scope)) throw new AppError('UNAUTHORIZED', 'Hosted tasks require a bound checkpoint operation.');

    const snapshot = durableSnapshot(task);
    if (!snapshot) throw new RequestMalformedError('The A2A task snapshot is invalid or contains unsupported data.');

    await rpc<void>('ambassadors_a2a_task_save', {
      p_org: scope.orgId,
      p_customer: scope.customerId,
      p_task: snapshot,
    });
    task.metadata = snapshot.metadata;
  }

  async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
    const scope = scopeFromContext(context);
    if (!scope) return undefined;

    const delegationId = getA2ADelegationId(scope);
    const snapshot = await rpc<unknown>(delegationId ? 'ambassadors_a2a_load_with_delegation' : 'ambassadors_a2a_task_load', {
      ...(delegationId ? { p_delegation_id: delegationId, p_principal: scope.actorId } : {}),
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
    const delegationId = getA2ADelegationId(scope);
    const result = await rpc<TaskListSnapshot>(delegationId ? 'ambassadors_a2a_list_with_delegation' : 'ambassadors_a2a_task_list', {
      ...(delegationId ? { p_delegation_id: delegationId, p_principal: scope.actorId } : {}),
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
