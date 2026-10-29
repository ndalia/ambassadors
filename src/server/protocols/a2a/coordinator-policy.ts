import type { A2ACheckpointClaim } from './checkpoint-context';

export type CoordinatorStep = 'profile_loaded' | 'proposals_ready';
export const COORDINATOR_MAX_ATTEMPTS = 3;

export function nextSyncCheckpoint(claim: A2ACheckpointClaim): CoordinatorStep | null {
  if (claim.mode !== 'sync') return null;
  if (claim.checkpointStep === 'queued') return 'profile_loaded';
  if (claim.checkpointStep === 'profile_loaded') return 'proposals_ready';
  return null;
}

// Shared with the accepted local coordinator: wait at least one full lease,
// increase the delay with the attempt, and never schedule beyond the deadline.
export function nextCoordinatorRetry(nowMs: number, attempt: number, leaseMs: number, deadlineMs: number): number | null {
  const next = nowMs + Math.max(leaseMs, leaseMs * attempt);
  return attempt >= COORDINATOR_MAX_ATTEMPTS || !Number.isSafeInteger(next) || next >= deadlineMs ? null : next;
}
