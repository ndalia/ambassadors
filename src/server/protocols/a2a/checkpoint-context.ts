import type { Task } from '@a2a-js/sdk';

export const CHECKPOINT_EXTENSION_URI = 'urn:northline:a2a:checkpoint-control:v1';
export const A2A_CHECKPOINT_CONTEXT_KEY = 'ambassadors.a2aCheckpointClaim';

export type A2AExecutionMode = 'sync' | 'checkpointed';
export type A2ACheckpointStep = 'queued' | 'profile_loaded' | 'proposals_ready' | 'failed' | 'canceled' | 'scrubbed';

export type A2ACheckpointClaim = {
  task: Task;
  version: number;
  checkpointStep: A2ACheckpointStep;
  mode: A2AExecutionMode;
  claimState: 'claimed' | 'busy' | 'replay' | 'terminal';
  messageComplete: boolean;
  leaseToken?: string | null;
  leaseFence: number;
  leaseExpiresAt?: string | null;
  messageIdHash: string;
};

