import { TaskState } from '@a2a-js/sdk';
import { AppError } from '../../errors';
import type { ExternalAgentPrincipal } from '../../policies/external-agent';
import type { A2ACheckpointClaim } from './checkpoint-context';
import { advanceA2ACheckpoint, assertA2ACheckpointAuthority, renewA2ACheckpoint } from './checkpoint-service';
import { COORDINATOR_MAX_ATTEMPTS, nextCoordinatorRetry, nextSyncCheckpoint, type CoordinatorStep } from './coordinator-policy';

export type BoundWorkerWork = {
  jobId: string;
  principal: ExternalAgentPrincipal & { delegationId: string };
  claim: A2ACheckpointClaim;
  revision: number;
  attempt: number;
  dueAtMs: number;
  deadlineAtMs: number;
  leaseSeconds: number;
};
export type WorkerScope = { orgId: 'northline'; customerId: string };
export type WorkerStopCode = 'DEADLINE' | 'AUTHORITY_ENDED' | 'CANCELED' | 'PROFILE_CONSENT_ENDED' | 'FENCED' | 'STEP_FAILED' | 'RETRY_EXHAUSTED';
export type WorkerGuard = 'ready' | 'busy' | 'not_due' | 'terminal' | 'canceled' | 'profile_consent_ended' | 'fenced';
export class WorkerGuardError extends Error {
  constructor(readonly guard: Exclude<WorkerGuard, 'ready'>) { super('Worker guard denied execution.'); }
}
export class WorkerTransientError extends Error {}
export class WorkerCommitUncertainError extends Error {}

export interface WorkerStorage {
  /** Trusted internal enrollment only. Atomically claim due sync jobs, never client IDs. */
  takeDue(scope: WorkerScope, nowMs: number, limit: number): Promise<BoundWorkerWork[]>;
  /** Check canonical task, queue revision, lease token/fence, cancellation and base consent. */
  inspect(work: BoundWorkerWork, nowMs: number): Promise<WorkerGuard>;
  /** Reload canonical + queue state, settle terminal queue rows, reject a newer owner/fence.
   * Must not advance the task. Required after every commit, including a lost response. */
  reconcile(work: BoundWorkerWork, nowMs: number): Promise<BoundWorkerWork>;
  /** Queue-only fenced CAS. Never change canonical task status or emit completion. */
  defer(work: BoundWorkerWork, nextAttemptAtMs: number): Promise<void>;
  stop(work: BoundWorkerWork, code: WorkerStopCode): Promise<void>;
}
export interface WorkerAuthority { assert(work: BoundWorkerWork, nowMs: number): Promise<void> }
export interface WorkerCheckpoints {
  advance(work: BoundWorkerWork, step: CoordinatorStep, response: unknown): Promise<A2ACheckpointClaim>;
  renew(work: BoundWorkerWork): Promise<A2ACheckpointClaim>;
}
export type WorkerOptions = {
  enabled?: boolean;
  storage: WorkerStorage;
  authority: WorkerAuthority;
  checkpoints: WorkerCheckpoints;
  now: () => number;
  runStep(work: BoundWorkerWork, step: CoordinatorStep, heartbeat: () => Promise<void>): Promise<unknown>;
};
export type WorkerTickResult = { claimed: number; advanced: number; deferred: number; stopped: number; skipped: number; reconciled: number };

/** Real checkpoint bridge, but no queue, invocation or authority issuance. No calls at construction. */
export function existingGrantWorkerCheckpoints(): { authority: WorkerAuthority; checkpoints: WorkerCheckpoints } {
  const assertBound = (work: BoundWorkerWork) => {
    if (!work.principal.delegationId || work.principal.allowPurchases
      || process.env.AMBASSADORS_AUTH_MODE !== 'supabase') throw new AppError('UNAUTHORIZED', 'An existing read-only delegation is required.');
  };
  return {
    authority: { async assert(work) { assertBound(work); await assertA2ACheckpointAuthority(work.principal, work.claim); } },
    checkpoints: {
      async advance(work, step, response) {
        assertBound(work);
        try { return await advanceA2ACheckpoint(work.principal, work.claim, step, response); }
        catch (error) {
          if (error instanceof AppError && ['CONFLICT','NOT_FOUND'].includes(error.code)) throw new WorkerGuardError('fenced');
          if (error instanceof AppError && ['UNAUTHORIZED','INVALID_INPUT','NOT_CONFIGURED'].includes(error.code)) throw error;
          throw new WorkerCommitUncertainError();
        }
      },
      async renew(work) {
        assertBound(work);
        try { return await renewA2ACheckpoint(work.principal, work.claim, work.deadlineAtMs, work.leaseSeconds); }
        catch (error) {
          if (error instanceof AppError && error.code === 'UNAUTHORIZED') throw error;
          throw new WorkerGuardError('fenced');
        }
      },
    },
  };
}

const terminal = (work: BoundWorkerWork) => work.claim.messageComplete || ['proposals_ready','failed','canceled','scrubbed'].includes(work.claim.checkpointStep) || work.claim.claimState === 'terminal';
function sameOperation(a: BoundWorkerWork, b: BoundWorkerWork): boolean {
  return a.jobId === b.jobId && a.principal.orgId === b.principal.orgId && a.principal.customerId === b.principal.customerId
    && a.principal.delegationId === b.principal.delegationId && b.principal.actorId === 'personal_agent_demo' && !b.principal.allowPurchases
    && a.claim.task.id === b.claim.task.id && a.claim.task.contextId === b.claim.task.contextId
    && a.claim.messageIdHash === b.claim.messageIdHash && b.claim.mode === 'sync'
    && a.deadlineAtMs === b.deadlineAtMs && a.leaseSeconds === b.leaseSeconds;
}
function valid(work: BoundWorkerWork, scope: WorkerScope): boolean {
  return work.principal.orgId === scope.orgId && work.principal.customerId === scope.customerId
    && work.principal.actorId === 'personal_agent_demo' && !work.principal.allowPurchases
    && /^[0-9a-f-]{36}$/i.test(work.principal.delegationId) && Boolean(work.jobId)
    && work.claim.mode === 'sync' && /^[0-9a-f]{64}$/.test(work.claim.messageIdHash)
    && Boolean(work.claim.task?.id) && Boolean(work.claim.task?.contextId)
    && Number.isSafeInteger(work.revision) && work.revision > 0
    && Number.isInteger(work.attempt) && work.attempt > 0 && work.attempt <= COORDINATOR_MAX_ATTEMPTS
    && Number.isSafeInteger(work.dueAtMs) && Number.isSafeInteger(work.deadlineAtMs)
    && Number.isInteger(work.leaseSeconds) && work.leaseSeconds >= 10 && work.leaseSeconds <= 60;
}

/** Default-off, test-gated, manual tick only. No timers, routes or production storage factory. */
export function createA2AWorker(options: WorkerOptions): { tick(scope: WorkerScope, limit?: number): Promise<WorkerTickResult> } | null {
  if (process.env.NODE_ENV !== 'test' || options.enabled !== true) return null;
  const now = () => {
    const value = options.now();
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid worker clock.');
    return value;
  };
  return {
    async tick(scope, limit = 10) {
      if (scope.orgId !== 'northline' || !['maya','jordan','priya'].includes(scope.customerId)
        || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid worker scope or batch.');
      const items = await options.storage.takeDue(scope, now(), limit);
      if (items.length > limit) throw new Error('Worker storage exceeded the batch limit.');
      const result: WorkerTickResult = { claimed: items.length, advanced: 0, deferred: 0, stopped: 0, skipped: 0, reconciled: 0 };
      for (const original of items) {
        if (!valid(original, scope)) { result.skipped++; continue; }
        let active = structuredClone(original);
        const guard = async () => {
          if (now() >= active.deadlineAtMs) throw new AppError('DEADLINE', 'Worker deadline ended.');
          if (now() < active.dueAtMs) throw new WorkerGuardError('not_due');
          const status = await options.storage.inspect(active, now());
          if (status !== 'ready') throw new WorkerGuardError(status);
          if (!active.claim.leaseToken || !Number.isSafeInteger(active.claim.leaseFence) || active.claim.leaseFence < 1
            || !active.claim.leaseExpiresAt || Date.parse(active.claim.leaseExpiresAt) <= now()
            || !Number.isFinite(Date.parse(active.claim.leaseExpiresAt))) throw new WorkerGuardError('fenced');
          await options.authority.assert(active, now());
        };
        const retry = async () => {
          const at = nextCoordinatorRetry(now(), active.attempt, active.leaseSeconds * 1000, active.deadlineAtMs);
          if (at === null) { await options.storage.stop(active, 'RETRY_EXHAUSTED'); result.stopped++; }
          else { await options.storage.defer(active, at); result.deferred++; }
        };
        const recover = async (before: BoundWorkerWork, expected: CoordinatorStep): Promise<'continue' | 'complete' | 'stop'> => {
          let recovered: BoundWorkerWork;
          try { recovered = await options.storage.reconcile(before, now()); }
          catch { result.skipped++; return 'stop'; } // Never mutate with an uncertain pre-commit revision.
          result.reconciled++;
          if (!valid(recovered, scope) || !sameOperation(before, recovered) || recovered.revision < before.revision
            || recovered.attempt !== before.attempt) { result.skipped++; return 'stop'; }
          if (recovered.claim.version === before.claim.version && recovered.claim.checkpointStep === before.claim.checkpointStep) {
            if (recovered.claim.leaseFence !== before.claim.leaseFence || recovered.claim.leaseToken !== before.claim.leaseToken) {
              result.skipped++; return 'stop';
            }
            active = recovered; await guard(); await retry(); return 'stop';
          }
          const exact = recovered.claim.version === before.claim.version + 1 && recovered.claim.checkpointStep === expected;
          const profile = expected === 'profile_loaded' && recovered.claim.task.status?.state === TaskState.TASK_STATE_WORKING
            && recovered.claim.claimState === 'claimed'
            && !recovered.claim.messageComplete && recovered.claim.leaseFence === before.claim.leaseFence
            && recovered.claim.leaseToken === before.claim.leaseToken;
          const complete = expected === 'proposals_ready' && recovered.claim.task.status?.state === TaskState.TASK_STATE_COMPLETED
            && recovered.claim.messageComplete && recovered.claim.leaseFence === before.claim.leaseFence + 1
            && !recovered.claim.leaseToken && !recovered.claim.leaseExpiresAt;
          if (!exact || !(profile || complete)) { result.skipped++; return 'stop'; }
          active = recovered;
          return complete ? 'complete' : 'continue';
        };
        try {
          if (terminal(active) || active.claim.claimState === 'busy' || active.claim.claimState === 'replay') {
            result.skipped++; continue;
          }
          while (true) {
            await guard();
            const step = nextSyncCheckpoint(active.claim);
            if (!step) throw new WorkerGuardError('fenced');
            let open = true;
            let heartbeats = Promise.resolve();
            const heartbeat = () => {
              if (!open) return Promise.reject(new WorkerGuardError('fenced'));
              heartbeats = heartbeats.then(async () => {
                await guard();
                const renewed = await options.checkpoints.renew(active);
                if (!sameOperation(active, { ...active, claim: renewed }) || renewed.messageComplete || renewed.claimState !== 'claimed'
                  || renewed.version !== active.claim.version || renewed.leaseFence !== active.claim.leaseFence
                  || renewed.messageIdHash !== active.claim.messageIdHash || renewed.task.id !== active.claim.task.id
                  || renewed.leaseToken !== active.claim.leaseToken || renewed.checkpointStep !== active.claim.checkpointStep
                  || !renewed.leaseExpiresAt || !Number.isFinite(Date.parse(renewed.leaseExpiresAt)) || Date.parse(renewed.leaseExpiresAt) <= now()
                  || Date.parse(renewed.leaseExpiresAt) > active.deadlineAtMs) throw new WorkerGuardError('fenced');
                active = { ...active, claim: renewed };
              });
              return heartbeats;
            };
            let response: unknown;
            try { response = await options.runStep(structuredClone(active), step, heartbeat); }
            finally { open = false; await heartbeats; }
            await guard();
            const before = structuredClone(active);
            let committed: A2ACheckpointClaim;
            try { committed = await options.checkpoints.advance(active, step, response); }
            catch (error) {
              if (!(error instanceof WorkerCommitUncertainError)) throw error;
              if (await recover(before, step) === 'continue') continue;
              break;
            }
            // A response alone cannot settle a durable queue. Reconcile canonical state.
            if (committed.version !== before.claim.version + 1 || committed.checkpointStep !== step) throw new WorkerCommitUncertainError();
            const outcome = await recover(before, step);
            if (outcome !== 'stop') result.advanced++;
            if (outcome !== 'continue') break;
          }
        } catch (error) {
          if (error instanceof WorkerCommitUncertainError) { result.skipped++; continue; }
          try {
            if (error instanceof WorkerTransientError) { await guard(); await retry(); continue; }
            if (error instanceof WorkerGuardError && ['busy','not_due','terminal','fenced'].includes(error.guard)) { result.skipped++; continue; }
            const code: WorkerStopCode = error instanceof AppError && error.code === 'UNAUTHORIZED' ? 'AUTHORITY_ENDED'
              : error instanceof AppError && error.code === 'DEADLINE' ? 'DEADLINE'
              : error instanceof WorkerGuardError && error.guard === 'canceled' ? 'CANCELED'
              : error instanceof WorkerGuardError && error.guard === 'profile_consent_ended' ? 'PROFILE_CONSENT_ENDED' : 'STEP_FAILED';
            await options.storage.stop(active, code); result.stopped++;
          } catch { result.skipped++; } // A failed CAS never becomes a fabricated task outcome.
        }
      }
      return result;
    },
  };
}
