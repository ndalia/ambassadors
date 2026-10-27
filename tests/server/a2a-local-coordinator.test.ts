import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskState, type Task } from '@a2a-js/sdk';
import type { A2ACheckpointClaim } from '../../src/server/protocols/a2a/checkpoint-context';
import {
  createLocalCoordinatorFixture,
  LocalCommitUncertainError,
  LocalCoordinatorGuardError,
  LocalTransientPreterminalError,
  type LocalCoordinatorBackend,
  type LocalCoordinatorGuard,
  type LocalCoordinatorQueueReport,
  type LocalCoordinatorSafeCode,
  type LocalCoordinatorScope,
  type LocalCoordinatorStep,
  type LocalCoordinatorTickResult,
  type LocalSyncWork,
} from '../../src/server/protocols/a2a/local-coordinator-fixture';

const scope: LocalCoordinatorScope = {
  orgId: 'northline',
  customerId: 'maya',
  fixtureAuthority: 'local_test_only',
};

function makeWork(overrides: Partial<LocalSyncWork> = {}): LocalSyncWork {
  const task = {
    id: 'task-local-1',
    contextId: 'context-local-1',
    status: { state: TaskState.TASK_STATE_WORKING, timestamp: '2026-10-26T12:00:00.000Z', message: undefined },
    artifacts: [],
    history: [],
    metadata: { simulated: true, transportTaskDurability: 'durable_task_snapshot' },
  } as Task;
  const claim: A2ACheckpointClaim = {
    task,
    version: 0,
    checkpointStep: 'queued',
    mode: 'sync',
    claimState: 'claimed',
    messageComplete: false,
    leaseToken: 'synthetic-test-lease-token',
    leaseFence: 1,
    leaseExpiresAt: '2026-10-26T12:00:30.000Z',
    messageIdHash: 'a'.repeat(64),
  };
  return {
    jobId: 'job-local-1',
    authorityId: 'synthetic-authority-1',
    orgId: 'northline',
    customerId: 'maya',
    claim,
    queueRevision: 1,
    attempt: 1,
    deadlineAtMs: 120_000,
    leaseDurationMs: 30_000,
    ...overrides,
  };
}

function cloneWork(work: LocalSyncWork): LocalSyncWork {
  return structuredClone(work);
}

class FakeBackend implements LocalCoordinatorBackend {
  work: LocalSyncWork;
  dueItems?: LocalSyncWork[];
  inspectResults: LocalCoordinatorGuard[] = [];
  uncertainStep?: LocalCoordinatorStep;
  uncertainWithoutCommit = false;
  renewGuardError?: LocalCoordinatorGuardError;
  advanceGuardError?: LocalCoordinatorGuardError;
  reconcileGuardError?: LocalCoordinatorGuardError;
  readonly calls: Array<{ method: string; detail?: unknown }> = [];

  constructor(work = makeWork()) {
    this.work = cloneWork(work);
  }

  async takeDue(_scope: LocalCoordinatorScope, _nowMs: number, limit: number): Promise<LocalSyncWork[]> {
    this.calls.push({ method: 'takeDue', detail: limit });
    return (this.dueItems ?? [this.work]).slice(0, limit).map(cloneWork);
  }

  async inspect(_work: LocalSyncWork, _nowMs: number): Promise<LocalCoordinatorGuard> {
    this.calls.push({ method: 'inspect' });
    return this.inspectResults.shift() ?? 'ready';
  }

  async reconcile(_work: LocalSyncWork, _nowMs: number): Promise<LocalSyncWork> {
    this.calls.push({ method: 'reconcile' });
    if (this.reconcileGuardError) throw this.reconcileGuardError;
    return cloneWork(this.work);
  }

  async renew(work: LocalSyncWork, _nowMs: number): Promise<LocalSyncWork> {
    this.calls.push({ method: 'renew' });
    if (this.renewGuardError) throw this.renewGuardError;
    this.work = {
      ...cloneWork(work),
      queueRevision: work.queueRevision + 1,
      claim: { ...work.claim, leaseExpiresAt: '2026-10-26T12:01:00.000Z' },
    };
    return cloneWork(this.work);
  }

  async advance(
    work: LocalSyncWork,
    step: 'profile_loaded' | 'proposals_ready',
    _response: unknown,
    _nowMs: number,
  ): Promise<LocalSyncWork> {
    this.calls.push({ method: 'advance', detail: step });
    if (this.advanceGuardError) throw this.advanceGuardError;
    if (!this.uncertainWithoutCommit || this.uncertainStep !== step) {
      const completed = step === 'proposals_ready';
      this.work = {
        ...cloneWork(work),
        queueRevision: work.queueRevision + 1,
        claim: {
          ...work.claim,
          version: work.claim.version + 1,
          checkpointStep: step,
          claimState: completed ? 'terminal' : 'claimed',
          messageComplete: completed,
          leaseToken: completed ? null : work.claim.leaseToken,
          leaseExpiresAt: completed ? null : work.claim.leaseExpiresAt,
        },
      };
    }
    if (this.uncertainStep === step) throw new LocalCommitUncertainError();
    return cloneWork(this.work);
  }

  async defer(work: LocalSyncWork, input: { nowMs: number; nextAttemptAtMs: number; safeCode: LocalCoordinatorSafeCode }): Promise<void> {
    this.calls.push({ method: 'defer', detail: { ...input, queueRevision: work.queueRevision } });
  }

  async stop(work: LocalSyncWork, input: { nowMs: number; safeCode: LocalCoordinatorSafeCode }): Promise<void> {
    this.calls.push({ method: 'stop', detail: { ...input, queueRevision: work.queueRevision } });
  }

  async report(_scope: LocalCoordinatorScope, _nowMs: number): Promise<LocalCoordinatorQueueReport> {
    this.calls.push({ method: 'report' });
    return { ready: 1, leased: 0, retrying: 0, completed: 0, stopped: 0 };
  }
}

function enabledFixture(backend: FakeBackend, runStep: Parameters<typeof createLocalCoordinatorFixture>[0]['runStep'], now = () => 0) {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('AMBASSADORS_LOCAL_COORDINATOR_ENABLED', 'true');
  const fixture = createLocalCoordinatorFixture({ backend, runStep, now });
  if (!fixture) throw new Error('Expected the local coordinator fixture to be enabled.');
  return fixture;
}

function countCalls(backend: FakeBackend, method: string): number {
  return backend.calls.filter((call) => call.method === method).length;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('local A2A coordinator fixture', () => {
  it('stays default-off and requires both test mode and explicit opt-in', async () => {
    const backend = new FakeBackend();
    const options = { backend, runStep: vi.fn(async () => ({})), now: () => 0 };

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('AMBASSADORS_LOCAL_COORDINATOR_ENABLED', 'false');
    expect(createLocalCoordinatorFixture(options)).toBeNull();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AMBASSADORS_LOCAL_COORDINATOR_ENABLED', 'true');
    expect(createLocalCoordinatorFixture(options)).toBeNull();
    expect(backend.calls).toEqual([]);
    expect(options.runStep).not.toHaveBeenCalled();

    vi.stubEnv('NODE_ENV', 'test');
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const fixture = createLocalCoordinatorFixture(options);
    expect(fixture).not.toBeNull();
    expect(backend.calls).toEqual([]);
    expect(timeoutSpy).not.toHaveBeenCalled();
    expect(intervalSpy).not.toHaveBeenCalled();
    await fixture?.report(scope);
    expect(countCalls(backend, 'report')).toBe(1);
  });

  it('runs only the two sync checkpoints on manual tick and renews through explicit heartbeat', async () => {
    const backend = new FakeBackend();
    const steps: LocalCoordinatorStep[] = [];
    const fixture = enabledFixture(backend, async (_work, step, heartbeat) => {
      steps.push(step);
      if (step === 'profile_loaded') await heartbeat();
      return step === 'proposals_ready'
        ? { proposals: [], requiresCustomerApproval: true, simulated: true }
        : null;
    });

    expect(steps).toEqual([]);
    const result = await fixture.tick(scope, 1);
    expect(result).toEqual({ claimed: 1, advanced: 2, deferred: 0, queueStopped: 0, skipped: 0, reconciled: 0 });
    expect(steps).toEqual(['profile_loaded', 'proposals_ready']);
    expect(countCalls(backend, 'renew')).toBe(1);
    expect(backend.calls.filter((call) => call.method === 'advance').map((call) => call.detail))
      .toEqual(['profile_loaded', 'proposals_ready']);
  });

  it('reconciles an uncertain committed checkpoint before continuing without duplicate execution', async () => {
    const backend = new FakeBackend();
    backend.uncertainStep = 'profile_loaded';
    const steps: LocalCoordinatorStep[] = [];
    const fixture = enabledFixture(backend, async (_work, step) => {
      steps.push(step);
      return null;
    });

    const result = await fixture.tick(scope);
    expect(result.reconciled).toBe(1);
    expect(steps).toEqual(['profile_loaded', 'proposals_ready']);
    expect(countCalls(backend, 'reconcile')).toBe(1);
    expect(countCalls(backend, 'advance')).toBe(2);
  });

  it('returns after reconciling a committed terminal result without counting it as skipped or stopped', async () => {
    const backend = new FakeBackend();
    backend.uncertainStep = 'proposals_ready';
    const steps: LocalCoordinatorStep[] = [];
    const fixture = enabledFixture(backend, async (_work, step) => {
      steps.push(step);
      return null;
    });

    const result = await fixture.tick(scope);
    expect(result).toMatchObject({ advanced: 1, reconciled: 1, skipped: 0, queueStopped: 0 });
    expect(steps).toEqual(['profile_loaded', 'proposals_ready']);
    expect(countCalls(backend, 'stop')).toBe(0);
    expect(countCalls(backend, 'defer')).toBe(0);
  });

  it('stops execution on a reconciliation guard without reusing the pre-commit queue revision', async () => {
    const backend = new FakeBackend();
    backend.uncertainStep = 'profile_loaded';
    backend.reconcileGuardError = new LocalCoordinatorGuardError('authority_revoked');
    const steps: LocalCoordinatorStep[] = [];
    const fixture = enabledFixture(backend, async (_work, step) => {
      steps.push(step);
      return null;
    });

    const result = await fixture.tick(scope);
    expect(result).toMatchObject({ advanced: 0, deferred: 0, skipped: 1 });
    expect(steps).toEqual(['profile_loaded']);
    expect(countCalls(backend, 'advance')).toBe(1);
    expect(countCalls(backend, 'stop')).toBe(0);
    expect(countCalls(backend, 'defer')).toBe(0);
  });

  it('defers a reconciled no-progress uncertain commit instead of rerunning in the same tick', async () => {
    const backend = new FakeBackend();
    backend.uncertainStep = 'profile_loaded';
    backend.uncertainWithoutCommit = true;
    const steps: LocalCoordinatorStep[] = [];
    const fixture = enabledFixture(backend, async (_work, step) => {
      steps.push(step);
      return null;
    });

    const result = await fixture.tick(scope);
    expect(result).toMatchObject({ advanced: 0, deferred: 1, reconciled: 1 });
    expect(steps).toEqual(['profile_loaded']);
    expect(backend.calls.find((call) => call.method === 'defer')?.detail).toMatchObject({
      safeCode: 'COMMIT_UNCERTAIN',
      nextAttemptAtMs: 30_000,
    });
  });

  it('retries only classified transient preterminal failures with lease-bounded backoff', async () => {
    const firstBackend = new FakeBackend(makeWork({ deadlineAtMs: 200_000 }));
    const firstFixture = enabledFixture(firstBackend, async () => { throw new LocalTransientPreterminalError(); });
    const firstResult = await firstFixture.tick(scope);
    expect(firstResult.deferred).toBe(1);
    expect(firstBackend.calls.find((call) => call.method === 'defer')?.detail).toMatchObject({
      safeCode: 'TRANSIENT_PRETERMINAL',
      nextAttemptAtMs: 30_000,
    });

    const thirdBackend = new FakeBackend(makeWork({ attempt: 3, deadlineAtMs: 200_000 }));
    const thirdFixture = enabledFixture(thirdBackend, async () => { throw new LocalTransientPreterminalError(); });
    const thirdResult = await thirdFixture.tick(scope);
    expect(thirdResult.queueStopped).toBe(1);
    expect(countCalls(thirdBackend, 'defer')).toBe(0);
    expect(thirdBackend.calls.find((call) => call.method === 'stop')?.detail).toMatchObject({ safeCode: 'TRANSIENT_PRETERMINAL' });
  });

  it('stops on an unclassified error without retaining its message', async () => {
    const backend = new FakeBackend();
    const fixture = enabledFixture(backend, async () => { throw new Error('do-not-persist-secret-token'); });
    const result = await fixture.tick(scope);
    expect(result.queueStopped).toBe(1);
    expect(countCalls(backend, 'advance')).toBe(0);
    expect(backend.calls.find((call) => call.method === 'stop')?.detail).toMatchObject({ safeCode: 'STEP_FAILED' });
    expect(JSON.stringify(backend.calls)).not.toContain('do-not-persist-secret-token');
  });

  it('rechecks consent and authority after a step and never advances after guard loss', async () => {
    const backend = new FakeBackend();
    backend.inspectResults = ['ready', 'ready', 'profile_consent_revoked'];
    const fixture = enabledFixture(backend, async (_work, _step, heartbeat) => {
      await heartbeat();
      return { proposals: [] };
    });
    const result = await fixture.tick(scope);
    expect(result.queueStopped).toBe(1);
    expect(countCalls(backend, 'advance')).toBe(0);
    expect(backend.calls.find((call) => call.method === 'stop')?.detail)
      .toMatchObject({ safeCode: 'PROFILE_CONSENT_REVOKED', queueRevision: 2 });
  });

  it('queue-stops fenced work without invoking another checkpoint', async () => {
    const backend = new FakeBackend();
    backend.inspectResults = ['fenced'];
    const runStep = vi.fn(async () => null);
    const fixture = enabledFixture(backend, runStep);

    const result = await fixture.tick(scope);
    expect(result.queueStopped).toBe(1);
    expect(runStep).not.toHaveBeenCalled();
    expect(backend.calls.find((call) => call.method === 'stop')?.detail)
      .toMatchObject({ safeCode: 'FENCED', queueRevision: 1 });
  });

  it('maps atomic renew and advance guard failures without recording a checkpoint', async () => {
    const renewBackend = new FakeBackend();
    renewBackend.renewGuardError = new LocalCoordinatorGuardError('authority_revoked');
    const renewFixture = enabledFixture(renewBackend, async (_work, _step, heartbeat) => {
      await heartbeat();
      return null;
    });
    const renewResult = await renewFixture.tick(scope);
    expect(renewResult.queueStopped).toBe(1);
    expect(countCalls(renewBackend, 'advance')).toBe(0);
    expect(renewBackend.calls.find((call) => call.method === 'stop')?.detail).toMatchObject({
      safeCode: 'AUTHORITY_REVOKED',
    });

    const advanceBackend = new FakeBackend();
    advanceBackend.advanceGuardError = new LocalCoordinatorGuardError('profile_consent_revoked');
    const advanceFixture = enabledFixture(advanceBackend, async () => null);
    const advanceResult = await advanceFixture.tick(scope);
    expect(advanceResult).toMatchObject({ advanced: 0, queueStopped: 1 });
    expect(advanceBackend.calls.find((call) => call.method === 'stop')?.detail).toMatchObject({
      safeCode: 'PROFILE_CONSENT_REVOKED',
      queueRevision: 1,
    });
  });

  it('uses the refreshed queue revision after a committed profile step before stopping', async () => {
    const backend = new FakeBackend();
    const fixture = enabledFixture(backend, async (_work, step) => {
      if (step === 'proposals_ready') throw new Error('private failure detail');
      return null;
    });
    const result = await fixture.tick(scope);
    const stopCall = backend.calls.find((call) => call.method === 'stop');

    expect(result).toMatchObject({ advanced: 1, queueStopped: 1 });
    expect(stopCall?.detail).toMatchObject({ safeCode: 'STEP_FAILED', queueRevision: 2 });
    expect(JSON.stringify(backend.calls)).not.toContain('private failure detail');
  });

  it('does not run checkpointed, canceled, replayed, or terminal work', async () => {
    const queued = makeWork();
    const checkpointed = makeWork({
      jobId: 'job-checkpointed',
      claim: { ...makeWork().claim, mode: 'checkpointed' },
    });
    const canceled = makeWork({
      jobId: 'job-canceled',
      claim: { ...makeWork().claim, checkpointStep: 'canceled', claimState: 'terminal', messageComplete: true },
    });
    const replayed = makeWork({
      jobId: 'job-replayed',
      claim: { ...makeWork().claim, checkpointStep: 'proposals_ready', claimState: 'replay', messageComplete: true },
    });
    const backend = new FakeBackend(queued);
    backend.dueItems = [checkpointed, canceled, replayed];
    const runStep = vi.fn(async () => null);
    const fixture = enabledFixture(backend, runStep);

    const result = await fixture.tick(scope, 3);
    expect(runStep).not.toHaveBeenCalled();
    expect(result).toMatchObject({ claimed: 3, advanced: 0, skipped: 1, queueStopped: 2 });
    expect(backend.calls.filter((call) => call.method === 'stop').map((call) => (call.detail as { safeCode: string }).safeCode))
      .toEqual(['UNSUPPORTED_JOB', 'CANCELED']);
  });

  it('does not run work returned outside the requested customer scope', async () => {
    const otherCustomerWork = makeWork({ customerId: 'jordan' });
    const backend = new FakeBackend();
    backend.dueItems = [otherCustomerWork];
    const runStep = vi.fn(async () => null);
    const fixture = enabledFixture(backend, runStep);

    const result = await fixture.tick(scope);
    expect(result.skipped).toBe(1);
    expect(runStep).not.toHaveBeenCalled();
    expect(countCalls(backend, 'stop')).toBe(0);
    expect(countCalls(backend, 'advance')).toBe(0);
  });
});
