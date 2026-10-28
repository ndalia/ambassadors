import { TaskState, type Task } from '@a2a-js/sdk';
import { z } from 'zod';
import { CHECKPOINT_EXTENSION_URI } from './checkpoint-context';

const proposalResponseSchema = z.object({
  proposals: z.array(z.object({
    productId: z.string().min(1).max(100),
    priceCents: z.number().int().positive(),
    rationale: z.string().min(1).max(300),
  }).strict()).max(3),
  requiresCustomerApproval: z.literal(true),
  simulated: z.literal(true),
}).strict();

const checkpointMetadataSchema = z.object({
  checkpoint: z.enum(['profile_validation', 'proposals']).optional(),
  checkpointVersion: z.number().int().nonnegative().safe(),
}).strict();

const terminalStates = new Set<TaskState>([
  TaskState.TASK_STATE_COMPLETED,
  TaskState.TASK_STATE_FAILED,
  TaskState.TASK_STATE_CANCELED,
  TaskState.TASK_STATE_REJECTED,
]);

function safeArtifacts(task: Task): Task['artifacts'] {
  if (task.status?.state !== TaskState.TASK_STATE_COMPLETED) return [];
  const artifact = task.artifacts?.find((candidate) => candidate.artifactId === 'recommendation-proposals');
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

export function durableSnapshot(task: Task): Task | undefined {
  const status = task.status;
  if (!status || !task.id || task.id.length > 200 || !task.contextId || task.contextId.length > 200
    || !status.timestamp || !Number.isFinite(Date.parse(status.timestamp))) {
    return undefined;
  }

  const state = status.state;
  if (![
    TaskState.TASK_STATE_SUBMITTED,
    TaskState.TASK_STATE_WORKING,
    TaskState.TASK_STATE_COMPLETED,
    TaskState.TASK_STATE_FAILED,
    TaskState.TASK_STATE_CANCELED,
    TaskState.TASK_STATE_INPUT_REQUIRED,
    TaskState.TASK_STATE_REJECTED,
    TaskState.TASK_STATE_AUTH_REQUIRED,
  ].includes(state)) return undefined;

  const rawMetadata = task.metadata && typeof task.metadata === 'object' && !Array.isArray(task.metadata)
    ? task.metadata
    : {};
  let checkpointMetadata: z.infer<typeof checkpointMetadataSchema> | undefined;
  if (Object.hasOwn(rawMetadata, CHECKPOINT_EXTENSION_URI)) {
    const parsed = checkpointMetadataSchema.safeParse(rawMetadata[CHECKPOINT_EXTENSION_URI]);
    if (!parsed.success) return undefined;
    checkpointMetadata = parsed.data;
    if (checkpointMetadata.checkpoint === 'profile_validation'
      && (![TaskState.TASK_STATE_INPUT_REQUIRED, TaskState.TASK_STATE_WORKING].includes(state)
        || checkpointMetadata.checkpointVersion !== 1)) return undefined;
    if (checkpointMetadata.checkpoint === 'proposals'
      && (state !== TaskState.TASK_STATE_COMPLETED || checkpointMetadata.checkpointVersion !== 2)) return undefined;
  }

  const metadata: NonNullable<Task['metadata']> = {
    simulated: true,
    transportTaskDurability: 'durable_task_snapshot',
  };
  if (checkpointMetadata) metadata[CHECKPOINT_EXTENSION_URI] = checkpointMetadata;

  const artifacts = safeArtifacts(task);
  if (terminalStates.has(state) && state === TaskState.TASK_STATE_COMPLETED && task.artifacts?.length && !artifacts.length) {
    return undefined;
  }

  return {
    id: task.id,
    contextId: task.contextId,
    status: { state, timestamp: status.timestamp, message: undefined },
    artifacts,
    history: [],
    metadata,
  };
}

export function taskFromSnapshot(value: unknown): Task | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return durableSnapshot(value as Task);
}

