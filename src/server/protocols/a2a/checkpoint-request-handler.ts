import {
  Role,
  TaskState,
  type AgentCard,
  type CancelTaskRequest,
  type DeleteTaskPushNotificationConfigRequest,
  type GetExtendedAgentCardRequest,
  type GetTaskPushNotificationConfigRequest,
  type GetTaskRequest,
  type ListTaskPushNotificationConfigsRequest,
  type ListTaskPushNotificationConfigsResponse,
  type ListTasksRequest,
  type ListTasksResponse,
  type Message,
  type SendMessageRequest,
  type StreamResponse,
  type SubscribeToTaskRequest,
  type Task,
  type TaskPushNotificationConfig,
} from '@a2a-js/sdk';
import {
  A2AError,
  ContentTypeNotSupportedError,
  JsonRpcRequestMalformedError,
  PushNotificationNotSupportedError,
  RequestMalformedError,
  TaskNotCancelableError,
  TaskNotFoundError,
  UnsupportedOperationError,
} from '@a2a-js/sdk/errors';
import type { A2ARequestHandler, DefaultRequestHandler, ServerCallContext } from '@a2a-js/sdk/server';
import { z } from 'zod';
import { AppError } from '../../errors';
import { getCustomer } from '../../repositories/reads';
import type { ExternalAgentPrincipal } from '../../policies/external-agent';
import {
  assertRecommendationAuthorized,
  parseRecommendationRequest,
  principalFromContext,
} from './recommendation-executor';
import { cancelA2ACheckpoint, claimA2ACheckpoint, digestA2AMessageId } from './checkpoint-service';
import { A2A_CHECKPOINT_CONTEXT_KEY, CHECKPOINT_EXTENSION_URI, type A2ACheckpointClaim, type A2AExecutionMode } from './checkpoint-context';
import { durableSnapshot } from './task-snapshot';

const inputModes = new Set(['application/json']);
const claimMarkerSchema = z.object({
  executionMode: z.literal('checkpointed'),
  expectedVersion: z.number().int().positive().safe().optional(),
}).strict();

type ParsedSend = {
  principal: ExternalAgentPrincipal;
  message: Message;
  requestInput: ReturnType<typeof parseRecommendationRequest>;
  safeInput: { intent: 'recommend_and_prepare_cart'; budgetCents: number; preferredStyles: string[] };
  mode: A2AExecutionMode;
  expectedVersion: number | null;
  requestTaskId: string | null;
  requestContextId: string | null;
  messageIdHash: string;
};

function nonempty(value: string | undefined): string | null {
  return value && value.trim() ? value : null;
}

function emptyObject(value: unknown): boolean {
  return value === undefined || (typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0);
}

function malformed(message: string, extensionReason?: 'EXTENSION_NOT_NEGOTIATED' | 'INVALID_CHECKPOINT_CONTROL'): RequestMalformedError {
  return new RequestMalformedError({
    message,
    ...(extensionReason ? { metadata: { extensionUri: CHECKPOINT_EXTENSION_URI, extensionReason } } : {}),
  });
}

function parseCheckpointMode(params: SendMessageRequest, context: ServerCallContext): { mode: A2AExecutionMode; expectedVersion: number | null } {
  const message = params.message;
  if (!message) throw malformed('request.message is required.');

  const requested = context.requestedExtensions?.includes(CHECKPOINT_EXTENSION_URI) ?? false;
  const messageExtensions = message.extensions ?? [];
  const messageMetadata = message.metadata;
  const extensionListed = messageExtensions.includes(CHECKPOINT_EXTENSION_URI);
  const hasExtensionMetadata = Boolean(messageMetadata && Object.hasOwn(messageMetadata, CHECKPOINT_EXTENSION_URI));
  const hasAnyMarker = extensionListed || hasExtensionMetadata;
  if (!hasAnyMarker) return { mode: 'sync', expectedVersion: null };
  if (messageExtensions.some((uri) => uri !== CHECKPOINT_EXTENSION_URI)) {
    throw malformed('The message contains an unsupported extension.', 'INVALID_CHECKPOINT_CONTROL');
  }
  if (!requested || !extensionListed || !hasExtensionMetadata || messageExtensions.length !== 1) {
    throw malformed('Checkpoint control requires the negotiated A2A extension on both the header and message.', 'EXTENSION_NOT_NEGOTIATED');
  }
  if (!emptyObject(params.metadata)
    || (messageMetadata && Object.keys(messageMetadata).some((key) => key !== CHECKPOINT_EXTENSION_URI))) {
    throw malformed('Checkpoint control metadata is invalid.', 'INVALID_CHECKPOINT_CONTROL');
  }

  const marker = claimMarkerSchema.safeParse(messageMetadata?.[CHECKPOINT_EXTENSION_URI]);
  if (!marker.success) throw malformed('Checkpoint control metadata is invalid.', 'INVALID_CHECKPOINT_CONTROL');
  const requestTaskId = nonempty(message.taskId);
  const requestContextId = nonempty(message.contextId);
  if (marker.data.expectedVersion === undefined) {
    if (requestTaskId || requestContextId) {
      throw malformed('The initial checkpoint request must not include a task or context ID.', 'INVALID_CHECKPOINT_CONTROL');
    }
    return { mode: 'checkpointed', expectedVersion: null };
  }
  if (!requestTaskId || !requestContextId) {
    throw malformed('A checkpoint resume requires its task ID, context ID, and current version.', 'INVALID_CHECKPOINT_CONTROL');
  }
  return { mode: 'checkpointed', expectedVersion: marker.data.expectedVersion };
}

function parseSend(params: SendMessageRequest, context: ServerCallContext): ParsedSend {
  const { message } = params;
  if (!message) throw malformed('request.message is required.');
  if (typeof message.messageId !== 'string' || !message.messageId.trim() || message.messageId.length > 200) {
    throw malformed('message.messageId is required and must be bounded.');
  }
  if (message.role !== Role.ROLE_USER) throw malformed('Only user messages may invoke this skill.');
  if (message.taskId && (message.taskId.length > 200 || !message.taskId.trim())) throw malformed('message.taskId is invalid.');
  if (message.contextId && (message.contextId.length > 200 || !message.contextId.trim())) throw malformed('message.contextId is invalid.');
  if ((message.referenceTaskIds?.length ?? 0) > 0) throw malformed('Referenced task history is not supported.');
  if (params.configuration?.taskPushNotificationConfig) throw new PushNotificationNotSupportedError();
  if (params.configuration?.acceptedOutputModes?.length
    && !params.configuration.acceptedOutputModes.includes('application/json')) {
    throw new ContentTypeNotSupportedError('This skill only returns application/json proposals.');
  }
  if (params.configuration?.historyLength !== undefined
    && (!Number.isInteger(params.configuration.historyLength) || params.configuration.historyLength < 0 || params.configuration.historyLength > 100)) {
    throw malformed('configuration.historyLength must be between 0 and 100.');
  }

  const mode = parseCheckpointMode(params, context);
  if (mode.mode === 'checkpointed' && params.configuration?.returnImmediately === true) {
    throw new UnsupportedOperationError('Checkpointed requests require a blocking SendMessage call.');
  }
  if (message.parts?.length !== 1) throw malformed('Send one structured recommendation request.');
  const part = message.parts[0];
  if (!inputModes.has(part.mediaType)) throw new ContentTypeNotSupportedError('Send the structured request as application/json.');
  if (part.content?.$case !== 'data') throw malformed('Send one structured application/json data part.');
  let requestInput: ReturnType<typeof parseRecommendationRequest>;
  try {
    requestInput = parseRecommendationRequest(part.content.value);
  } catch (error) {
    if (error instanceof AppError && error.code === 'INVALID_INPUT') throw malformed(error.message);
    throw error;
  }
  const principal = principalFromContext(context);

  return {
    principal,
    message,
    requestInput,
    safeInput: {
      intent: requestInput.intent,
      budgetCents: requestInput.budgetCents,
      preferredStyles: requestInput.preferredStyles,
    },
    mode: mode.mode,
    expectedVersion: mode.expectedVersion,
    requestTaskId: nonempty(message.taskId),
    requestContextId: nonempty(message.contextId),
    messageIdHash: digestA2AMessageId(message.messageId),
  };
}

function checkpointConflict(expectedVersion: number | null, currentVersion?: string): JsonRpcRequestMalformedError {
  return new JsonRpcRequestMalformedError({
    message: 'Checkpoint conflict.',
    envelopeCode: -32010,
    metadata: {
      extensionUri: CHECKPOINT_EXTENSION_URI,
      extensionReason: 'CHECKPOINT_CONFLICT',
      ...(expectedVersion !== null && currentVersion ? {
        expectedVersion: String(expectedVersion),
        currentVersion,
      } : {}),
    },
  });
}

function protocolize(error: unknown, expectedVersion: number | null, currentVersion?: string): unknown {
  if (!(error instanceof AppError)) return error;
  if (error.code === 'CONFLICT') return checkpointConflict(expectedVersion, currentVersion);
  if (error.code === 'NOT_FOUND') return new TaskNotFoundError('The A2A task was not found.');
  if (error.code === 'INVALID_INPUT') return malformed('The A2A request is invalid.');
  if (error.code === 'UNAUTHORIZED') return new A2AError('The A2A request could not be completed.');
  return new A2AError('The A2A request could not be completed.');
}

function taskForCaller(task: Task, context: ServerCallContext): Task {
  const requested = context.requestedExtensions?.includes(CHECKPOINT_EXTENSION_URI) ?? false;
  const snapshot = durableSnapshot(task);
  if (!snapshot) throw new A2AError('The A2A task snapshot is invalid.');
  const metadata = { ...(snapshot.metadata ?? {}) };
  const hasCheckpoint = Object.hasOwn(metadata, CHECKPOINT_EXTENSION_URI);
  if (!requested) delete metadata[CHECKPOINT_EXTENSION_URI];
  else if (hasCheckpoint) context.addActivatedExtension(CHECKPOINT_EXTENSION_URI);
  return { ...snapshot, metadata };
}

function responseForTask(task: Task): StreamResponse {
  return { payload: { $case: 'task', value: task } };
}

export class CheckpointAwareRequestHandler implements A2ARequestHandler {
  constructor(private readonly inner: DefaultRequestHandler) {}

  getAgentCard(): Promise<AgentCard> {
    return this.inner.getAgentCard();
  }

  getAuthenticatedExtendedAgentCard(params: GetExtendedAgentCardRequest, context: ServerCallContext): Promise<AgentCard> {
    return this.inner.getAuthenticatedExtendedAgentCard(params, context);
  }

  async sendMessage(params: SendMessageRequest, context: ServerCallContext): Promise<Message | Task> {
    let parsed: ParsedSend;
    try {
      parsed = parseSend(params, context);
    } catch (error) {
      throw protocolize(error, null);
    }

    try {
      const customer = await getCustomer(parsed.principal.customerId);
      assertRecommendationAuthorized(parsed.requestInput, parsed.principal, customer);
    } catch (error) {
      if (error instanceof AppError && error.code === 'UNAUTHORIZED' && parsed.mode === 'sync') {
        const result = await this.inner.sendMessage(params, context);
        return this.taskResultForCaller(result, context);
      }
      throw protocolize(error, parsed.expectedVersion);
    }

    let claim: A2ACheckpointClaim;
    try {
      claim = await claimA2ACheckpoint({
        principal: parsed.principal,
        messageIdHash: parsed.messageIdHash,
        mode: parsed.mode,
        input: parsed.safeInput,
        requestTaskId: parsed.requestTaskId,
        requestContextId: parsed.requestContextId,
        expectedVersion: parsed.expectedVersion,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'CONFLICT') {
        const currentVersion = await this.currentVersion(parsed, context);
        throw checkpointConflict(parsed.expectedVersion, currentVersion);
      }
      throw protocolize(error, parsed.expectedVersion);
    }

    if (claim.claimState === 'replay' || claim.claimState === 'busy') {
      return taskForCaller(claim.task, context);
    }
    if (claim.claimState === 'terminal') {
      throw new UnsupportedOperationError('Terminal A2A tasks cannot be resumed; start a new task.');
    }

    if (parsed.mode === 'checkpointed') context.addActivatedExtension(CHECKPOINT_EXTENSION_URI);
    const request = this.prepareForSdk(params, context, claim);
    try {
      const result = await this.inner.sendMessage(request, context);
      if (!('status' in result)) return result;
      const persisted = await this.inner.getTask({ tenant: parsed.principal.orgId, id: claim.task.id, historyLength: 0 }, context);
      return taskForCaller(persisted, context);
    } catch (error) {
      throw protocolize(error, parsed.expectedVersion, String(claim.version));
    }
  }

  sendMessageStream(params: SendMessageRequest, context: ServerCallContext): AsyncGenerator<StreamResponse, void, undefined> {
    let parsed: ParsedSend;
    try {
      parsed = parseSend(params, context);
    } catch (error) {
      throw protocolize(error, null);
    }
    if (parsed.mode === 'checkpointed') {
      throw new UnsupportedOperationError('Checkpointed requests do not support streaming.');
    }
    return this.streamSync(params, context, parsed);
  }

  private async *streamSync(params: SendMessageRequest, context: ServerCallContext, parsed: ParsedSend): AsyncGenerator<StreamResponse, void, undefined> {
    try {
      const customer = await getCustomer(parsed.principal.customerId);
      assertRecommendationAuthorized(parsed.requestInput, parsed.principal, customer);
    } catch (error) {
      if (error instanceof AppError && error.code === 'UNAUTHORIZED') {
        yield* this.inner.sendMessageStream(params, context);
        return;
      }
      throw protocolize(error, null);
    }

    let claim: A2ACheckpointClaim;
    try {
      claim = await claimA2ACheckpoint({
        principal: parsed.principal,
        messageIdHash: parsed.messageIdHash,
        mode: parsed.mode,
        input: parsed.safeInput,
        requestTaskId: parsed.requestTaskId,
        requestContextId: parsed.requestContextId,
        expectedVersion: parsed.expectedVersion,
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'CONFLICT') {
        const currentVersion = await this.currentVersion(parsed, context);
        throw checkpointConflict(parsed.expectedVersion, currentVersion);
      }
      throw protocolize(error, parsed.expectedVersion);
    }

    if (claim.claimState === 'replay' || claim.claimState === 'busy') {
      yield responseForTask(taskForCaller(claim.task, context));
      return;
    }
    if (claim.claimState === 'terminal') {
      throw new UnsupportedOperationError('Terminal A2A tasks cannot be resumed; start a new task.');
    }

    const request = this.prepareForSdk(params, context, claim);
    let syntheticFailure = false;
    let initialSubmittedSnapshotPending = claim.mode === 'sync'
      && claim.checkpointStep === 'queued'
      && claim.leaseFence === 1;
    try {
      for await (const event of this.inner.sendMessageStream(request, context)) {
        if (this.isSyntheticFailure(event)) {
          syntheticFailure = true;
          continue;
        }
        if (event.payload?.$case === 'statusUpdate'
          && event.payload.value.status?.state === TaskState.TASK_STATE_FAILED
          && event.payload.value.metadata?.transportTaskDurability !== 'durable_task_snapshot') {
          syntheticFailure = true;
          continue;
        }
        if (syntheticFailure && event.payload?.$case === 'statusUpdate'
          && event.payload.value.status?.state === TaskState.TASK_STATE_FAILED) continue;
        if (initialSubmittedSnapshotPending && event.payload?.$case === 'task') {
          initialSubmittedSnapshotPending = false;
          yield {
            ...event,
            payload: {
              $case: 'task',
              value: taskForCaller({
                ...claim.task,
                status: {
                  state: TaskState.TASK_STATE_SUBMITTED,
                  timestamp: new Date().toISOString(),
                  message: undefined,
                },
              }, context),
            },
          };
          continue;
        }
        yield this.streamForCaller(event, context);
      }
    } catch (error) {
      throw protocolize(error, parsed.expectedVersion, String(claim.version));
    }
    if (syntheticFailure) {
      const persisted = await this.inner.getTask({ tenant: parsed.principal.orgId, id: claim.task.id, historyLength: 0 }, context);
      yield responseForTask(taskForCaller(persisted, context));
    }
  }

  private prepareForSdk(params: SendMessageRequest, context: ServerCallContext, claim: A2ACheckpointClaim): SendMessageRequest {
    context.state.set(A2A_CHECKPOINT_CONTEXT_KEY, claim);
    return {
      ...params,
      message: { ...params.message!, taskId: claim.task.id, contextId: claim.task.contextId },
    };
  }

  private streamForCaller(event: StreamResponse, context: ServerCallContext): StreamResponse {
    if (event.payload?.$case === 'task') {
      return { ...event, payload: { $case: 'task', value: taskForCaller(event.payload.value, context) } };
    }
    if (event.payload?.$case === 'statusUpdate') {
      return {
        ...event,
        payload: {
          $case: 'statusUpdate',
          value: {
            ...event.payload.value,
            metadata: this.safeMetadata(event.payload.value.metadata, context),
          },
        },
      };
    }
    return event;
  }

  private safeMetadata(metadata: Record<string, unknown> | undefined, context: ServerCallContext): Record<string, unknown> | undefined {
    if (!metadata || !Object.hasOwn(metadata, CHECKPOINT_EXTENSION_URI)) return metadata;
    const requested = context.requestedExtensions?.includes(CHECKPOINT_EXTENSION_URI) ?? false;
    if (!requested) {
      const safe = { ...metadata };
      delete safe[CHECKPOINT_EXTENSION_URI];
      return safe;
    }
    context.addActivatedExtension(CHECKPOINT_EXTENSION_URI);
    return structuredClone(metadata);
  }

  private isSyntheticFailure(event: StreamResponse): boolean {
    if (event.payload?.$case !== 'task' || event.payload.value.status?.state !== TaskState.TASK_STATE_FAILED) return false;
    return event.payload.value.metadata?.transportTaskDurability !== 'durable_task_snapshot';
  }

  private taskResultForCaller(result: Message | Task, context: ServerCallContext): Message | Task {
    return 'status' in result ? taskForCaller(result, context) : structuredClone(result);
  }

  private async currentVersion(parsed: ParsedSend, context: ServerCallContext): Promise<string | undefined> {
    if (!parsed.requestTaskId) return undefined;
    try {
      const task = await this.inner.getTask({ tenant: parsed.principal.orgId, id: parsed.requestTaskId, historyLength: 0 }, context);
      const metadata = task.metadata?.[CHECKPOINT_EXTENSION_URI];
      if (metadata && typeof metadata === 'object' && 'checkpointVersion' in metadata
        && Number.isSafeInteger(metadata.checkpointVersion)) return String(metadata.checkpointVersion);
    } catch {
      return undefined;
    }
    return undefined;
  }

  async getTask(params: GetTaskRequest, context: ServerCallContext): Promise<Task> {
    return taskForCaller(await this.inner.getTask(params, context), context);
  }

  async listTasks(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const result = await this.inner.listTasks(params, context);
    return { ...result, tasks: result.tasks.map((task) => taskForCaller(task, context)) };
  }

  async cancelTask(params: CancelTaskRequest, context: ServerCallContext): Promise<Task> {
    const principal = principalFromContext(context);
    const current = await this.inner.getTask({ tenant: params.tenant, id: params.id, historyLength: 0 }, context);
    if (current.status?.state === TaskState.TASK_STATE_CANCELED) return taskForCaller(current, context);
    if (current.status && [
      TaskState.TASK_STATE_COMPLETED,
      TaskState.TASK_STATE_FAILED,
      TaskState.TASK_STATE_REJECTED,
      TaskState.TASK_STATE_AUTH_REQUIRED,
    ].includes(current.status.state)) {
      throw new TaskNotCancelableError(`Task not cancelable: ${params.id}`);
    }
    try {
      const canceled = await cancelA2ACheckpoint(principal, params.id);
      if (!canceled) throw new TaskNotFoundError(`Task not found: ${params.id}`);
      return taskForCaller(canceled, context);
    } catch (error) {
      if (error instanceof AppError && error.code === 'CONFLICT') {
        const latest = await this.inner.getTask({ tenant: params.tenant, id: params.id, historyLength: 0 }, context).catch(() => undefined);
        if (latest?.status?.state === TaskState.TASK_STATE_CANCELED) return taskForCaller(latest, context);
        throw new TaskNotCancelableError(`Task not cancelable: ${params.id}`);
      }
      throw protocolize(error, null);
    }
  }

  createTaskPushNotificationConfig(params: TaskPushNotificationConfig, context: ServerCallContext): Promise<TaskPushNotificationConfig> {
    return this.inner.createTaskPushNotificationConfig(params, context);
  }

  getTaskPushNotificationConfig(params: GetTaskPushNotificationConfigRequest, context: ServerCallContext): Promise<TaskPushNotificationConfig> {
    return this.inner.getTaskPushNotificationConfig(params, context);
  }

  listTaskPushNotificationConfigs(params: ListTaskPushNotificationConfigsRequest, context: ServerCallContext): Promise<ListTaskPushNotificationConfigsResponse> {
    return this.inner.listTaskPushNotificationConfigs(params, context);
  }

  deleteTaskPushNotificationConfig(params: DeleteTaskPushNotificationConfigRequest, context: ServerCallContext): Promise<void> {
    return this.inner.deleteTaskPushNotificationConfig(params, context);
  }

  resubscribe(params: SubscribeToTaskRequest, context: ServerCallContext): AsyncGenerator<StreamResponse, void, undefined> {
    return this.filterResubscribe(this.inner.resubscribe(params, context), context);
  }

  private async *filterResubscribe(events: AsyncGenerator<StreamResponse, void, undefined>, context: ServerCallContext): AsyncGenerator<StreamResponse, void, undefined> {
    for await (const event of events) yield this.streamForCaller(event, context);
  }

}
