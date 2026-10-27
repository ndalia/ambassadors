import type { A2ACheckpointClaim } from './checkpoint-context';

/**
 * Test-only local coordinator boundary. This module is not imported by server
 * runtime code; its factory also requires an explicit test environment opt-in.
 */

export type LocalCoordinatorScope = {
  orgId: 'northline';
  customerId: string;
  fixtureAuthority: 'local_test_only';
};

export type LocalSyncWork = {
  jobId: string;
  authorityId: string;
  orgId: 'northline';
  customerId: string;
  claim: A2ACheckpointClaim;
  queueRevision: number;
  attempt: number;
  deadlineAtMs: number;
  leaseDurationMs: number;
};

export type LocalCoordinatorGuard =
  | 'ready'
  | 'not_due'
  | 'busy'
  | 'canceled'
  | 'terminal'
  | 'authority_revoked'
  | 'profile_consent_revoked'
  | 'fenced'
  | 'expired';

export type LocalCoordinatorSafeCode =
  | 'TRANSIENT_PRETERMINAL'
  | 'COMMIT_UNCERTAIN'
  | 'STEP_FAILED'
  | 'UNSUPPORTED_JOB'
  | 'AUTHORITY_REVOKED'
  | 'PROFILE_CONSENT_REVOKED'
  | 'CANCELED'
  | 'TERMINAL'
  | 'FENCED'
  | 'DEADLINE_EXCEEDED';

export type LocalCoordinatorQueueReport = {
  ready: number;
  leased: number;
  retrying: number;
  /** Count of settled coordinator queue rows, not a public A2A task claim. */
  completed: number;
  stopped: number;
};

export interface LocalCoordinatorBackend {
  /** Atomically selects and claims due, authority-bound local sync jobs. */
  takeDue(scope: LocalCoordinatorScope, nowMs: number, limit: number): Promise<LocalSyncWork[]>;
  /** Rechecks authority, consent, scope, task status, lease and deadline. */
  inspect(work: LocalSyncWork, nowMs: number): Promise<LocalCoordinatorGuard>;
  /** Reloads canonical checkpoint state after an ambiguous commit result. */
  reconcile(work: LocalSyncWork, nowMs: number): Promise<LocalSyncWork>;
  /** Renews only the exact active work lease and its authority binding. */
  renew(work: LocalSyncWork, nowMs: number): Promise<LocalSyncWork>;
  /** Advances one canonical sync checkpoint. */
  advance(
    work: LocalSyncWork,
    step: 'profile_loaded' | 'proposals_ready',
    response: unknown,
    nowMs: number,
  ): Promise<LocalSyncWork>;
  /** Queue-only transition; must be fenced against a newer work claim. */
  defer(
    work: LocalSyncWork,
    input: { nowMs: number; nextAttemptAtMs: number; safeCode: LocalCoordinatorSafeCode },
  ): Promise<void>;
  /** Queue-only stop; must not rewrite a terminal/canceled A2A task. */
  stop(work: LocalSyncWork, input: { nowMs: number; safeCode: LocalCoordinatorSafeCode }): Promise<void>;
  /** Aggregate queue counts only; never returns task inputs, authority, or leases. */
  report(scope: LocalCoordinatorScope, nowMs: number): Promise<LocalCoordinatorQueueReport>;
}

export type LocalCoordinatorStep = 'profile_loaded' | 'proposals_ready';
export type LocalStepRunner = (
  work: LocalSyncWork,
  step: LocalCoordinatorStep,
  heartbeat: () => Promise<void>,
) => Promise<unknown>;

export class LocalTransientPreterminalError extends Error {
  readonly safeCode = 'TRANSIENT_PRETERMINAL' as const;

  constructor() {
    super('A local coordinator step may be retried before a terminal checkpoint.');
    this.name = 'LocalTransientPreterminalError';
  }
}

export class LocalCommitUncertainError extends Error {
  readonly safeCode = 'COMMIT_UNCERTAIN' as const;

  constructor() {
    super('A local coordinator checkpoint commit must be reconciled.');
    this.name = 'LocalCommitUncertainError';
  }
}

export class LocalCoordinatorGuardError extends Error {
  constructor(readonly guard: LocalCoordinatorGuard) {
    super('The local coordinator guard rejected this operation.');
    this.name = 'LocalCoordinatorGuardError';
  }
}

export type LocalCoordinatorTickResult = {
  claimed: number;
  advanced: number;
  deferred: number;
  queueStopped: number;
  skipped: number;
  reconciled: number;
};

export type LocalCoordinatorFixture = {
  /** One explicit invocation; this fixture never creates timers or workers. */
  tick(scope: LocalCoordinatorScope, limit?: number): Promise<LocalCoordinatorTickResult>;
  report(scope: LocalCoordinatorScope): Promise<LocalCoordinatorQueueReport>;
};

type CoordinatorOptions = {
  backend: LocalCoordinatorBackend;
  runStep: LocalStepRunner;
  now: () => number;
};

const MAX_ATTEMPTS = 3;
const DEFAULT_BATCH_SIZE = 10;
const MAX_BATCH_SIZE = 100;

function isRunnable(work: LocalSyncWork): boolean {
  return work.orgId === 'northline'
    && Boolean(work.jobId)
    && Boolean(work.authorityId)
    && Boolean(work.customerId)
    && work.claim.mode === 'sync'
    && (work.claim.checkpointStep === 'queued' || work.claim.checkpointStep === 'profile_loaded')
    && work.claim.claimState === 'claimed'
    && !work.claim.messageComplete
    && Boolean(work.claim.leaseToken)
    && Number.isSafeInteger(work.claim.leaseFence)
    && work.claim.leaseFence > 0
    && Number.isInteger(work.attempt)
    && work.attempt >= 1
    && work.attempt <= MAX_ATTEMPTS
    && Number.isSafeInteger(work.queueRevision)
    && work.queueRevision >= 1
    && Number.isInteger(work.leaseDurationMs)
    && work.leaseDurationMs >= 10_000
    && work.leaseDurationMs <= 60_000
    && Number.isSafeInteger(work.deadlineAtMs)
    && Boolean(work.claim.task?.id)
    && Boolean(work.claim.task?.contextId);
}

function assertScope(scope: LocalCoordinatorScope): void {
  if (scope.orgId !== 'northline' || scope.fixtureAuthority !== 'local_test_only' || !scope.customerId) {
    throw new Error('A local test authority scope is required.');
  }
}

function safeCodeForGuard(guard: LocalCoordinatorGuard): LocalCoordinatorSafeCode {
  switch (guard) {
    case 'authority_revoked': return 'AUTHORITY_REVOKED';
    case 'profile_consent_revoked': return 'PROFILE_CONSENT_REVOKED';
    case 'canceled': return 'CANCELED';
    case 'terminal': return 'TERMINAL';
    case 'expired': return 'DEADLINE_EXCEEDED';
    case 'fenced': return 'FENCED';
    default: return 'STEP_FAILED';
  }
}

function isTerminal(work: LocalSyncWork): boolean {
  return work.claim.checkpointStep === 'proposals_ready'
    || work.claim.checkpointStep === 'failed'
    || work.claim.checkpointStep === 'canceled'
    || work.claim.checkpointStep === 'scrubbed'
    || work.claim.claimState === 'terminal'
    || work.claim.messageComplete;
}

function isCanceled(work: LocalSyncWork): boolean {
  return work.claim.checkpointStep === 'canceled';
}

function nextStep(work: LocalSyncWork): LocalCoordinatorStep | null {
  if (work.claim.mode !== 'sync') return null;
  if (work.claim.checkpointStep === 'queued') return 'profile_loaded';
  if (work.claim.checkpointStep === 'profile_loaded') return 'proposals_ready';
  return null;
}

function validateWorkForScope(work: LocalSyncWork, scope: LocalCoordinatorScope): boolean {
  return work.orgId === scope.orgId && work.customerId === scope.customerId;
}

function createEnabledFixture(options: CoordinatorOptions): LocalCoordinatorFixture {
  const processOne = async (
    work: LocalSyncWork,
    nowMs: number,
    result: LocalCoordinatorTickResult,
  ): Promise<void> => {
    let active = work;
    const stopQueue = async (safeCode: LocalCoordinatorSafeCode, atMs: number): Promise<void> => {
      await options.backend.stop(active, { nowMs: atMs, safeCode });
      result.queueStopped += 1;
    };

    if (isCanceled(work)) {
      await stopQueue('CANCELED', nowMs);
      return;
    }

    if (isTerminal(work) || work.claim.claimState === 'replay' || work.claim.claimState === 'busy') {
      result.skipped += 1;
      return;
    }

    if (!isRunnable(work)) {
      await stopQueue('UNSUPPORTED_JOB', nowMs);
      return;
    }

    if (nowMs >= work.deadlineAtMs) {
      await stopQueue('DEADLINE_EXCEEDED', nowMs);
      return;
    }

    while (true) {
      let guard: LocalCoordinatorGuard;
      try {
        guard = await options.backend.inspect(active, options.now());
      } catch (error) {
        if (error instanceof LocalCoordinatorGuardError) {
          if (error.guard === 'not_due' || error.guard === 'busy' || error.guard === 'terminal') {
            result.skipped += 1;
            return;
          }
          await stopQueue(safeCodeForGuard(error.guard), options.now());
          return;
        }
        if (error instanceof LocalTransientPreterminalError) {
          await retryOrStop(active, error.safeCode, result);
          return;
        }
        throw error;
      }

      if (guard !== 'ready') {
        if (guard === 'not_due' || guard === 'busy') {
          result.skipped += 1;
          return;
        }
        if (guard === 'terminal') {
          result.skipped += 1;
          return;
        }
        await stopQueue(safeCodeForGuard(guard), options.now());
        return;
      }

      if (isTerminal(active)) {
        result.skipped += 1;
        return;
      }

      const step = nextStep(active);
      if (!step) {
        await stopQueue('UNSUPPORTED_JOB', options.now());
        return;
      }

      let response: unknown;
      try {
        response = await options.runStep(active, step, async () => {
          const heartbeatGuard = await options.backend.inspect(active, options.now());
          if (heartbeatGuard !== 'ready') throw new LocalCoordinatorGuardError(heartbeatGuard);
          active = await options.backend.renew(active, options.now());
        });
      } catch (error) {
        if (error instanceof LocalCoordinatorGuardError) {
          if (error.guard === 'not_due' || error.guard === 'busy') {
            result.skipped += 1;
            return;
          }
          if (error.guard === 'terminal') {
            result.skipped += 1;
            return;
          }
          await stopQueue(safeCodeForGuard(error.guard), options.now());
          return;
        }
        if (error instanceof LocalTransientPreterminalError) {
          await retryOrStop(active, error.safeCode, result);
          return;
        }
        await stopQueue('STEP_FAILED', options.now());
        return;
      }

      try {
        guard = await options.backend.inspect(active, options.now());
      } catch (error) {
        if (error instanceof LocalCoordinatorGuardError) {
          if (error.guard === 'not_due' || error.guard === 'busy' || error.guard === 'terminal') {
            result.skipped += 1;
            return;
          }
          await stopQueue(safeCodeForGuard(error.guard), options.now());
          return;
        }
        if (error instanceof LocalTransientPreterminalError) {
          await retryOrStop(active, error.safeCode, result);
          return;
        }
        throw error;
      }
      if (guard !== 'ready') {
        if (guard === 'not_due' || guard === 'busy') {
          result.skipped += 1;
          return;
        }
        if (guard === 'terminal') {
          result.skipped += 1;
          return;
        }
        await stopQueue(safeCodeForGuard(guard), options.now());
        return;
      }

      try {
        active = await options.backend.advance(active, step, response, options.now());
        result.advanced += 1;
        if (isTerminal(active)) return;
      } catch (error) {
        if (error instanceof LocalCommitUncertainError) {
          const beforeVersion = active.claim.version;
          const beforeStep = active.claim.checkpointStep;
          let reconciled: LocalSyncWork;
          try {
            reconciled = await options.backend.reconcile(active, options.now());
          } catch (reconcileError) {
            if (reconcileError instanceof LocalCoordinatorGuardError) {
              // Reconcile owns any permitted SQL settlement before its guard.
              // Do not submit another mutation with the pre-commit revision.
              result.skipped += 1;
              return;
            }
            throw reconcileError;
          }
          result.reconciled += 1;
          if (reconciled.claim.version === beforeVersion && reconciled.claim.checkpointStep === beforeStep) {
            const reconcileGuard = await options.backend.inspect(reconciled, options.now());
            if (reconcileGuard === 'ready') {
              await retryOrStop(reconciled, error.safeCode, result);
            } else if (reconcileGuard === 'not_due' || reconcileGuard === 'busy') {
              result.skipped += 1;
            } else if (reconcileGuard === 'terminal') {
              result.skipped += 1;
            } else {
              await options.backend.stop(reconciled, {
                nowMs: options.now(),
                safeCode: safeCodeForGuard(reconcileGuard),
              });
              result.queueStopped += 1;
            }
            return;
          }
          active = reconciled;
          if (isTerminal(active)) return;
          continue;
        }
        if (error instanceof LocalCoordinatorGuardError) {
          if (error.guard === 'not_due' || error.guard === 'busy' || error.guard === 'terminal') {
            result.skipped += 1;
            return;
          }
          await stopQueue(safeCodeForGuard(error.guard), options.now());
          return;
        }
        if (error instanceof LocalTransientPreterminalError) {
          await retryOrStop(active, error.safeCode, result);
          return;
        }
        await stopQueue('STEP_FAILED', options.now());
        return;
      }
    }
  };

  const retryOrStop = async (
    work: LocalSyncWork,
    safeCode: 'TRANSIENT_PRETERMINAL' | 'COMMIT_UNCERTAIN',
    result: LocalCoordinatorTickResult,
  ): Promise<void> => {
    const nowMs = options.now();
    const delayMs = Math.max(work.leaseDurationMs, work.leaseDurationMs * work.attempt);
    const nextAttemptAtMs = nowMs + delayMs;
    if (work.attempt >= MAX_ATTEMPTS || nextAttemptAtMs >= work.deadlineAtMs) {
      await options.backend.stop(work, { nowMs, safeCode });
      result.queueStopped += 1;
      return;
    }
    await options.backend.defer(work, {
      nowMs,
      nextAttemptAtMs,
      safeCode,
    });
    result.deferred += 1;
  };

  return {
    async tick(scope, limit = DEFAULT_BATCH_SIZE) {
      assertScope(scope);
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH_SIZE) {
        throw new Error('The local coordinator batch size is invalid.');
      }
      const nowMs = options.now();
      const workItems = await options.backend.takeDue(scope, nowMs, limit);
      const result: LocalCoordinatorTickResult = {
        claimed: workItems.length,
        advanced: 0,
        deferred: 0,
        queueStopped: 0,
        skipped: 0,
        reconciled: 0,
      };
      for (const work of workItems) {
        if (!validateWorkForScope(work, scope)) {
          result.skipped += 1;
          continue;
        }
        await processOne(work, nowMs, result);
      }
      return result;
    },
    report(scope) {
      assertScope(scope);
      return options.backend.report(scope, options.now());
    },
  };
}

/** Returns null unless this test-only fixture is explicitly enabled. */
export function createLocalCoordinatorFixture(options: CoordinatorOptions): LocalCoordinatorFixture | null {
  if (process.env.NODE_ENV !== 'test' || process.env.AMBASSADORS_LOCAL_COORDINATOR_ENABLED !== 'true') {
    return null;
  }
  return createEnabledFixture(options);
}
