import { createHash } from 'node:crypto';
import type { Task } from '@a2a-js/sdk';
import { z } from 'zod';
import { rpc } from '../../db';
import { AppError } from '../../errors';
import { getA2ADelegationId, type ExternalAgentPrincipal } from '../../policies/external-agent';
import type { A2ACheckpointClaim, A2ACheckpointStep, A2AExecutionMode } from './checkpoint-context';
import { taskFromSnapshot } from './task-snapshot';

const claimEnvelopeSchema = z.object({
  task: z.unknown(),
  version: z.number().int().nonnegative().safe(),
  checkpointStep: z.enum(['queued', 'profile_loaded', 'proposals_ready', 'failed', 'canceled', 'scrubbed']),
  mode: z.enum(['sync', 'checkpointed']),
  claimState: z.enum(['claimed', 'busy', 'replay', 'terminal']),
  messageComplete: z.boolean(),
  leaseToken: z.string().nullable().optional(),
  leaseFence: z.number().int().nonnegative().safe(),
  leaseExpiresAt: z.string().nullable().optional(),
}).passthrough();

export type SafeA2AInput = {
  intent: 'recommend_and_prepare_cart';
  budgetCents: number;
  preferredStyles: string[];
};

export type A2ACheckpointClaimInput = {
  principal: ExternalAgentPrincipal;
  messageIdHash: string;
  mode: A2AExecutionMode;
  input: SafeA2AInput;
  requestTaskId: string | null;
  requestContextId: string | null;
  expectedVersion: number | null;
  leaseSeconds?: number;
};

export function digestA2AMessageId(messageId: string): string {
  return createHash('sha256').update(messageId, 'utf8').digest('hex');
}

export function parseA2ACheckpointClaim(value: unknown, messageIdHash: string): A2ACheckpointClaim {
  const parsed = claimEnvelopeSchema.safeParse(value);
  if (!parsed.success) throw new Error('A2A checkpoint service returned an invalid claim.');
  const task = taskFromSnapshot(parsed.data.task);
  if (!task) throw new Error('A2A checkpoint service returned an invalid task snapshot.');
  return {
    task,
    version: parsed.data.version,
    checkpointStep: parsed.data.checkpointStep as A2ACheckpointStep,
    mode: parsed.data.mode,
    claimState: parsed.data.claimState,
    messageComplete: parsed.data.messageComplete,
    leaseToken: parsed.data.leaseToken ?? null,
    leaseFence: parsed.data.leaseFence,
    leaseExpiresAt: parsed.data.leaseExpiresAt ?? null,
    messageIdHash,
  };
}

export async function claimA2ACheckpoint(input: A2ACheckpointClaimInput): Promise<A2ACheckpointClaim> {
  const delegationId = getA2ADelegationId(input.principal);
  const result = await rpc<unknown>(delegationId ? 'ambassadors_a2a_claim_with_delegation' : 'ambassadors_a2a_checkpoint_claim', {
    ...(delegationId ? { p_delegation_id: delegationId } : {}),
    p_org: input.principal.orgId,
    p_customer: input.principal.customerId,
    p_principal: input.principal.actorId,
    p_message_id_hash: input.messageIdHash,
    p_mode: input.mode,
    p_input: input.input,
    p_request_task_id: input.requestTaskId,
    p_request_context_id: input.requestContextId,
    p_expected_version: input.expectedVersion,
    p_lease_seconds: input.leaseSeconds ?? 30,
  });
  return parseA2ACheckpointClaim(result, input.messageIdHash);
}

export async function advanceA2ACheckpoint(
  principal: ExternalAgentPrincipal,
  claim: A2ACheckpointClaim,
  step: Extract<A2ACheckpointStep, 'profile_loaded' | 'proposals_ready' | 'failed'>,
  response?: unknown,
): Promise<A2ACheckpointClaim> {
  if (!claim.leaseToken) throw new Error('A2A checkpoint lease is missing.');
  const delegationId = getA2ADelegationId(principal);
  const result = await rpc<unknown>(delegationId ? 'ambassadors_a2a_advance_with_delegation' : 'ambassadors_a2a_checkpoint_advance', {
    ...(delegationId ? { p_delegation_id: delegationId } : {}),
    p_org: principal.orgId,
    p_customer: principal.customerId,
    p_principal: principal.actorId,
    p_message_id_hash: claim.messageIdHash,
    p_task_id: claim.task.id,
    p_expected_version: claim.version,
    p_lease_token: claim.leaseToken,
    p_lease_fence: claim.leaseFence,
    p_step: step,
    p_response: response ?? null,
  });
  return parseA2ACheckpointClaim(result, claim.messageIdHash);
}

export async function cancelA2ACheckpoint(
  principal: ExternalAgentPrincipal,
  taskId: string,
): Promise<Task | undefined> {
  const delegationId = getA2ADelegationId(principal);
  const result = await rpc<unknown>(delegationId ? 'ambassadors_a2a_cancel_with_delegation' : 'ambassadors_a2a_checkpoint_cancel', {
    ...(delegationId ? { p_delegation_id: delegationId } : {}),
    p_org: principal.orgId,
    p_customer: principal.customerId,
    p_principal: principal.actorId,
    p_task_id: taskId,
  });
  return taskFromSnapshot(result);
}

export async function assertA2ACheckpointAuthority(
  principal: ExternalAgentPrincipal,
  claim: A2ACheckpointClaim,
): Promise<void> {
  const delegationId = getA2ADelegationId(principal);
  if (!delegationId) return;
  await rpc<void>('ambassadors_a2a_check_with_delegation', {
    p_org: principal.orgId,
    p_customer: principal.customerId,
    p_principal: principal.actorId,
    p_delegation_id: delegationId,
    p_message_id_hash: claim.messageIdHash,
    p_task_id: claim.task.id,
  });
}

// Requires the separately proposed renewal RPC. There is deliberately no local fallback.
export async function renewA2ACheckpoint(
  principal: ExternalAgentPrincipal,
  claim: A2ACheckpointClaim,
  deadlineAtMs: number,
  leaseSeconds: number,
): Promise<A2ACheckpointClaim> {
  const delegationId = getA2ADelegationId(principal);
  if (!delegationId || !claim.leaseToken) throw new AppError('UNAUTHORIZED', 'An existing bound execution lease is required.');
  if (!Number.isSafeInteger(deadlineAtMs) || deadlineAtMs < 0 || !Number.isFinite(new Date(deadlineAtMs).getTime()) || !Number.isInteger(leaseSeconds) || leaseSeconds < 10 || leaseSeconds > 60) {
    throw new AppError('INVALID_INPUT', 'A bounded worker lease and deadline are required.');
  }
  return parseA2ACheckpointClaim(await rpc<unknown>('ambassadors_a2a_renew_with_delegation', {
    p_org: principal.orgId, p_customer: principal.customerId, p_principal: principal.actorId,
    p_delegation_id: delegationId, p_message_id_hash: claim.messageIdHash, p_task_id: claim.task.id,
    p_expected_version: claim.version, p_lease_token: claim.leaseToken, p_lease_fence: claim.leaseFence,
    p_deadline_at: new Date(deadlineAtMs).toISOString(), p_lease_seconds: leaseSeconds,
  }), claim.messageIdHash);
}
