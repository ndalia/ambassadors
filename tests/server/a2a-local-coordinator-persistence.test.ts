import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { TaskState } from '@a2a-js/sdk';
import {
  clearA2ALocalCoordinatorFixtures,
  advanceCanonicalOutsideQueueForTest,
  cancelCanonicalTask,
  claimCanonicalOutsideQueueForTest,
  createAuthorityFixture,
  createCheckpointedUnenrolledTask,
  enqueueFixtureJob,
  prepareA2ALocalCoordinatorTestDatabase,
  purchaseSideEffectCounts,
  readCoordinatorEvents,
  readCoordinatorJob,
  readCanonicalTaskState,
  renewalCount,
  revokeAuthorityFixture,
  setCustomerProfileConsent,
  SqlA2ALocalCoordinatorBackend,
} from './helpers/a2a-local-coordinator-backend';
import {
  createLocalCoordinatorFixture,
  LocalCoordinatorGuardError,
  LocalTransientPreterminalError,
  type LocalCoordinatorScope,
  type LocalCoordinatorStep,
  type LocalSyncWork,
} from '../../src/server/protocols/a2a/local-coordinator-fixture';

const database = process.env.AMBASSADORS_A2A_SCHEDULER_TEST_DATABASE_URL;
const allowedDatabase = 'ambassadors_a2a_scheduler_test';
const mayaScope: LocalCoordinatorScope = {
  orgId: 'northline',
  customerId: 'maya',
  fixtureAuthority: 'local_test_only',
};

type FixtureJob = Awaited<ReturnType<typeof enqueueFixtureJob>>;

async function makeJob(options: {
  customerId?: string;
  nowMs?: number;
  dueAtMs?: number;
  deadlineAtMs?: number;
  authorityExpiresAtMs?: number;
  leaseDurationMs?: number;
  checkpointStep?: 'queued' | 'profile_loaded';
} = {}): Promise<FixtureJob> {
  const nowMs = options.nowMs ?? Date.now();
  const customerId = options.customerId ?? 'maya';
  const dueAtMs = options.dueAtMs ?? nowMs;
  const deadlineAtMs = options.deadlineAtMs ?? nowMs + 300_000;
  const authorityId = await createAuthorityFixture(
    customerId,
    options.authorityExpiresAtMs ?? deadlineAtMs + 60_000,
  );
  return enqueueFixtureJob({
    authorityId,
    customerId,
    dueAtMs,
    deadlineAtMs,
    ...(options.leaseDurationMs ? { leaseDurationMs: options.leaseDurationMs } : {}),
    ...(options.checkpointStep ? { checkpointStep: options.checkpointStep } : {}),
  });
}

function createEnabledCoordinator(
  backend: SqlA2ALocalCoordinatorBackend,
  runStep: (work: LocalSyncWork, step: LocalCoordinatorStep, heartbeat: () => Promise<void>) => Promise<unknown>,
  now: () => number,
) {
  enableTestFlags();
  const fixture = createLocalCoordinatorFixture({ backend, runStep, now });
  if (!fixture) throw new Error('Expected explicit test-only coordinator opt-in.');
  return fixture;
}

function enableTestFlags(): void {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('AMBASSADORS_LOCAL_COORDINATOR_ENABLED', 'true');
}

async function readJob(jobId: string) {
  const job = await readCoordinatorJob(jobId);
  if (!job) throw new Error('Expected a persisted local coordinator job.');
  return job;
}

async function expectUnchanged(jobId: string, before: Awaited<ReturnType<typeof readCoordinatorJob>>, eventsBefore: unknown) {
  expect(await readCoordinatorJob(jobId)).toEqual(before);
  expect(await readCoordinatorEvents(jobId)).toEqual(eventsBefore);
}

describe.skipIf(!database)('A2A local coordinator persistence on the allowlisted database', () => {
  beforeAll(async () => {
    const target = new URL(database!);
    if (!['postgres:', 'postgresql:'].includes(target.protocol) || target.hostname !== '127.0.0.1'
      || target.port !== '54329' || target.pathname !== `/${allowedDatabase}` || target.username !== 'neha'
      || target.search !== '' || target.hash !== '' || target.password !== '') {
      throw new Error('Refusing to run A2A local coordinator tests outside the allowlisted local database.');
    }
    enableTestFlags();
    await prepareA2ALocalCoordinatorTestDatabase();
  });

  beforeEach(async () => {
    enableTestFlags();
    await clearA2ALocalCoordinatorFixtures();
    await setCustomerProfileConsent('maya', true);
    await setCustomerProfileConsent('jordan', true);
  });

  afterEach(async () => {
    await setCustomerProfileConsent('maya', true);
    await setCustomerProfileConsent('jordan', true);
    expect(await purchaseSideEffectCounts()).toEqual({ orders: 0, receipts: 0 });
    await clearA2ALocalCoordinatorFixtures();
    vi.unstubAllEnvs();
  });

  it('claims exact-due jobs in order and lets only one concurrent worker win', async () => {
    const backendA = new SqlA2ALocalCoordinatorBackend();
    const backendB = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const early = await makeJob({ nowMs, dueAtMs: nowMs + 1_000, deadlineAtMs: nowMs + 300_000 });
    const later = await makeJob({ nowMs, dueAtMs: nowMs + 1_001, deadlineAtMs: nowMs + 300_000 });

    expect(await backendA.takeDue(mayaScope, nowMs + 999, 10)).toEqual([]);
    const atBoundary = await backendA.takeDue(mayaScope, nowMs + 1_000, 1);
    expect(atBoundary.map((work) => work.jobId)).toEqual([early.jobId]);

    const contenders = await Promise.all([
      backendA.takeDue(mayaScope, nowMs + 2_000, 1),
      backendB.takeDue(mayaScope, nowMs + 2_000, 1),
    ]);
    expect(contenders.flat().map((work) => work.jobId)).toEqual([later.jobId]);
    expect(await readJob(early.jobId)).toMatchObject({ state: 'leased' });
    expect(await readJob(later.jobId)).toMatchObject({ state: 'leased' });
  });

  it('renews near lease expiry, fences stale queue revisions, and reclaims after expiry', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const job = await makeJob({ nowMs, leaseDurationMs: 10_000, deadlineAtMs: nowMs + 300_000 });
    const [claimed] = await backend.takeDue(mayaScope, nowMs, 1);
    expect(claimed).toBeDefined();

    const oldExpiry = Date.parse(claimed.claim.leaseExpiresAt ?? '');
    const nearExpiry = oldExpiry - 500;
    const renewed = await backend.renew(claimed, nearExpiry);
    expect(renewed.queueRevision).toBeGreaterThan(claimed.queueRevision);
    expect(renewed.claim.leaseFence).toBe(claimed.claim.leaseFence);
    expect(Date.parse(renewed.claim.leaseExpiresAt ?? '')).toBeGreaterThan(oldExpiry);
    expect(await renewalCount(job.jobId)).toBe(1);

    const eventsAfterRenew = await readCoordinatorEvents(job.jobId);
    await expect(backend.defer(claimed, {
      nowMs: nearExpiry,
      nextAttemptAtMs: nearExpiry + 10_000,
      safeCode: 'TRANSIENT_PRETERMINAL',
    })).rejects.toBeInstanceOf(LocalCoordinatorGuardError);
    expect(await readJob(job.jobId)).toMatchObject({ state: 'leased', queueRevision: renewed.queueRevision });
    expect(await readCoordinatorEvents(job.jobId)).toEqual(eventsAfterRenew);

    const afterExpiry = Date.parse(renewed.claim.leaseExpiresAt ?? '') + 1;
    const [reclaimed] = await backend.takeDue(mayaScope, afterExpiry, 1);
    expect(reclaimed.jobId).toBe(job.jobId);
    expect(reclaimed.claim.leaseFence).toBeGreaterThan(renewed.claim.leaseFence);
    expect(reclaimed.queueRevision).toBeGreaterThan(renewed.queueRevision);
    const beforeStaleAdvance = await readJob(job.jobId);
    const eventsBeforeStaleAdvance = await readCoordinatorEvents(job.jobId);
    await expect(backend.advance(renewed, 'profile_loaded', null, afterExpiry))
      .rejects.toBeInstanceOf(LocalCoordinatorGuardError);
    await expectUnchanged(job.jobId, beforeStaleAdvance, eventsBeforeStaleAdvance);
  });

  it('does not expire a newer canonical lease while the queue fence is stale', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const job = await makeJob({ nowMs, leaseDurationMs: 10_000, deadlineAtMs: nowMs + 300_000 });
    const [queuedWork] = await backend.takeDue(mayaScope, nowMs, 1);
    expect(queuedWork).toBeDefined();

    const outsideClaim = await claimCanonicalOutsideQueueForTest(job.jobId);
    expect(outsideClaim.claimState).toBe('claimed');
    expect(outsideClaim.leaseFence).toBeGreaterThan(queuedWork.claim.leaseFence);
    expect(outsideClaim.messageIdHash).toBe(job.messageIdHash);
    expect(typeof outsideClaim.leaseToken).toBe('string');
    expect(Date.parse(outsideClaim.leaseExpiresAt ?? '')).toBeGreaterThan(Date.now());

    const queueBefore = await readJob(job.jobId);
    const eventsBefore = await readCoordinatorEvents(job.jobId);
    const canonicalBefore = await readCanonicalTaskState('maya', job.taskId);
    const dueAfterOutsideExpiry = Date.parse(outsideClaim.leaseExpiresAt ?? '') + 1;
    const workItems = await backend.takeDue(mayaScope, dueAfterOutsideExpiry, 1);
    expect(workItems.length).toBe(0);

    const queueAfter = await readJob(job.jobId);
    expect(queueAfter).toMatchObject({
      state: queueBefore.state,
      attempt: queueBefore.attempt,
      queueRevision: queueBefore.queueRevision,
      leaseFence: queueBefore.leaseFence,
    });
    expect(await readCoordinatorEvents(job.jobId)).toEqual(eventsBefore);
    expect(await readCanonicalTaskState('maya', job.taskId)).toEqual(canonicalBefore);

    const advanced = await advanceCanonicalOutsideQueueForTest(job.jobId, outsideClaim);
    expect(advanced.claimState).toBe('claimed');
    expect(advanced.checkpointStep).toBe('profile_loaded');
    expect(advanced.version).toBe(outsideClaim.version + 1);
    expect(advanced.leaseFence).toBe(outsideClaim.leaseFence);
  });

  it('backs off classified transients for at least a lease and stops after three attempts', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    let nowMs = Date.now();
    const job = await makeJob({ nowMs, deadlineAtMs: nowMs + 600_000, leaseDurationMs: 10_000 });
    let calls = 0;
    const fixture = createEnabledCoordinator(backend, async () => {
      calls += 1;
      throw new LocalTransientPreterminalError();
    }, () => nowMs);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const outcome = await fixture.tick(mayaScope, 1);
      const stored = await readJob(job.jobId);
      expect(stored.attempt).toBe(attempt);
      if (attempt < 3) {
        expect(outcome.deferred).toBe(1);
        expect(stored.state).toBe('retry_wait');
        expect(stored.dueAtMs - nowMs).toBeGreaterThanOrEqual(10_000 * attempt);
        nowMs = stored.dueAtMs;
      } else {
        expect(outcome.queueStopped).toBe(1);
        expect(stored.state).toBe('stopped');
      }
    }
    expect(calls).toBe(3);
    expect((await readCoordinatorEvents(job.jobId)).map((event) => event.eventType))
      .toEqual(expect.arrayContaining(['enqueued', 'claimed', 'deferred', 'stopped']));
  });

  it('reconciles a committed lost advance response without duplicating checkpoint or telemetry events', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const job = await makeJob({ nowMs, deadlineAtMs: nowMs + 300_000 });
    backend.loseNextAdvanceResponse();
    const steps: LocalCoordinatorStep[] = [];
    const fixture = createEnabledCoordinator(backend, async (_work, step) => {
      steps.push(step);
      return step === 'proposals_ready'
        ? { proposals: [], requiresCustomerApproval: true, simulated: true }
        : null;
    }, () => nowMs);

    const outcome = await fixture.tick(mayaScope, 1);
    const stored = await readJob(job.jobId);
    const events = await readCoordinatorEvents(job.jobId);
    expect(outcome.reconciled).toBe(1);
    expect(steps).toEqual(['profile_loaded', 'proposals_ready']);
    expect(stored).toMatchObject({
      state: 'completed',
      checkpointStep: 'proposals_ready',
      version: 2,
      messageCount: 1,
      a2aRequested: 1,
      a2aCompleted: 1,
      a2aExchanges: 1,
    });
    expect(events.filter((event) => event.eventType === 'advanced')).toHaveLength(2);
    expect(events.filter((event) => event.eventType === 'completed')).toHaveLength(1);
    expect(await purchaseSideEffectCounts()).toEqual({ orders: 0, receipts: 0 });
  });

  it('halts a lost commit when authority is withdrawn before reconciliation', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const job = await makeJob({ nowMs, deadlineAtMs: nowMs + 300_000 });
    backend.loseNextAdvanceResponse();
    const reconcile = backend.reconcile.bind(backend);
    backend.reconcile = async (work, reconcileAt) => {
      await revokeAuthorityFixture(job.authorityId, reconcileAt);
      return reconcile(work, reconcileAt);
    };
    const steps: LocalCoordinatorStep[] = [];
    const fixture = createEnabledCoordinator(backend, async (_work, step) => {
      steps.push(step);
      return step === 'proposals_ready'
        ? { proposals: [], requiresCustomerApproval: true, simulated: true }
        : null;
    }, () => nowMs);

    await fixture.tick(mayaScope, 1);
    const stored = await readJob(job.jobId);
    const events = await readCoordinatorEvents(job.jobId);
    expect(steps).toEqual(['profile_loaded']);
    expect(stored).toMatchObject({ state: 'stopped', checkpointStep: 'profile_loaded', version: 1, authorityActive: false });
    expect(events.filter((event) => event.eventType === 'advanced')).toHaveLength(1);
    expect(events.filter((event) => event.eventType === 'stopped')).toHaveLength(1);
    expect(events.filter((event) => event.eventType === 'completed')).toHaveLength(0);
    expect(stored).toMatchObject({ a2aRequested: 0, a2aCompleted: 0, a2aExchanges: 0 });
  });

  it('stops canceled, revoked, or consent-withdrawn work before execution, renewal, or commit', async () => {
    const nowMs = Date.now();
    const canceledBackend = new SqlA2ALocalCoordinatorBackend();
    const canceledJob = await makeJob({ nowMs });
    await cancelCanonicalTask(canceledJob.jobId);
    const canceledRunner = vi.fn(async () => null);
    const canceledFixture = createEnabledCoordinator(canceledBackend, canceledRunner, () => nowMs);
    await canceledFixture.tick(mayaScope, 1);
    expect(canceledRunner).not.toHaveBeenCalled();
    expect(await readJob(canceledJob.jobId)).toMatchObject({ state: 'stopped', taskStatus: TaskState.TASK_STATE_CANCELED });

    const revokedBackend = new SqlA2ALocalCoordinatorBackend();
    const revokedJob = await makeJob({ nowMs });
    await revokeAuthorityFixture(revokedJob.authorityId, nowMs);
    const revokedRunner = vi.fn(async () => null);
    const revokedFixture = createEnabledCoordinator(revokedBackend, revokedRunner, () => nowMs);
    await revokedFixture.tick(mayaScope, 1);
    expect(revokedRunner).not.toHaveBeenCalled();
    expect(await readJob(revokedJob.jobId)).toMatchObject({ state: 'stopped', authorityActive: false, version: 0 });

    const heartbeatBackend = new SqlA2ALocalCoordinatorBackend();
    const heartbeatJob = await makeJob({ nowMs });
    const heartbeatFixture = createEnabledCoordinator(heartbeatBackend, async (_work, _step, heartbeat) => {
      await revokeAuthorityFixture(heartbeatJob.authorityId, nowMs);
      await heartbeat();
      return null;
    }, () => nowMs);
    await heartbeatFixture.tick(mayaScope, 1);
    expect(await readJob(heartbeatJob.jobId)).toMatchObject({ state: 'stopped', version: 0 });
    expect((await readCoordinatorEvents(heartbeatJob.jobId)).some((event) => event.eventType === 'advanced')).toBe(false);

    const consentBackend = new SqlA2ALocalCoordinatorBackend();
    const consentJob = await makeJob({ nowMs });
    const consentFixture = createEnabledCoordinator(consentBackend, async () => {
      await setCustomerProfileConsent('maya', false);
      return { proposals: [], requiresCustomerApproval: true, simulated: true };
    }, () => nowMs);
    await consentFixture.tick(mayaScope, 1);
    expect(await readJob(consentJob.jobId)).toMatchObject({ state: 'stopped', version: 0 });
    expect((await readCoordinatorEvents(consentJob.jobId)).some((event) => event.eventType === 'advanced')).toBe(false);
  });

  it('stops at the deadline and when authority expires during work', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    let nowMs = Date.now();
    const deadline = nowMs + 20_000;
    const job = await makeJob({ nowMs, deadlineAtMs: deadline });
    let leaseExpiryAtDeadlineCase = 0;
    const fixture = createEnabledCoordinator(backend, async (work) => {
      leaseExpiryAtDeadlineCase = Date.parse(work.claim.leaseExpiresAt ?? '');
      nowMs = deadline + 1;
      return null;
    }, () => nowMs);

    await fixture.tick(mayaScope, 1);
    expect(leaseExpiryAtDeadlineCase).toBeLessThanOrEqual(deadline);
    expect(await readJob(job.jobId)).toMatchObject({ state: 'stopped', version: 0 });
    expect((await readCoordinatorEvents(job.jobId)).some((event) => event.eventType === 'advanced')).toBe(false);

    const grantBackend = new SqlA2ALocalCoordinatorBackend();
    const grantNow = Date.now();
    const authorityExpiresAtMs = grantNow + 15_000;
    const grantJob = await makeJob({
      nowMs: grantNow,
      deadlineAtMs: grantNow + 300_000,
      authorityExpiresAtMs,
    });
    let currentTime = grantNow;
    let leaseExpiryAtGrantCase = 0;
    const grantFixture = createEnabledCoordinator(grantBackend, async (work) => {
      leaseExpiryAtGrantCase = Date.parse(work.claim.leaseExpiresAt ?? '');
      currentTime = authorityExpiresAtMs + 1;
      return null;
    }, () => currentTime);
    await grantFixture.tick(mayaScope, 1);
    expect(leaseExpiryAtGrantCase).toBeLessThanOrEqual(authorityExpiresAtMs);
    expect(await readJob(grantJob.jobId)).toMatchObject({ state: 'stopped', version: 0 });
  });

  it('rejects forged work bindings without changing queue, task, or event state', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const job = await makeJob({ nowMs });
    const [claimed] = await backend.takeDue(mayaScope, nowMs, 1);
    const before = await readJob(job.jobId);
    const beforeEvents = await readCoordinatorEvents(job.jobId);
    const forged = [
      { ...claimed, orgId: 'other-org' } as unknown as LocalSyncWork,
      { ...claimed, customerId: 'jordan' },
      { ...claimed, jobId: '00000000-0000-4000-8000-000000000001' },
      { ...claimed, authorityId: '00000000-0000-4000-8000-000000000002' },
      { ...claimed, claim: { ...claimed.claim, task: { ...claimed.claim.task, id: 'forged-task' } } },
      { ...claimed, claim: { ...claimed.claim, messageIdHash: 'b'.repeat(64) } },
    ] as LocalSyncWork[];

    for (const work of forged) {
      await expect(backend.renew(work, nowMs)).rejects.toBeInstanceOf(LocalCoordinatorGuardError);
      await expectUnchanged(job.jobId, before, beforeEvents);
    }

    await expect(backend.advance(forged[4], 'profile_loaded', null, nowMs))
      .rejects.toBeInstanceOf(LocalCoordinatorGuardError);
    await expectUnchanged(job.jobId, before, beforeEvents);
  });

  it('never reopens a terminal sync task and stores no coordinator-side proposal text', async () => {
    const backend = new SqlA2ALocalCoordinatorBackend();
    const nowMs = Date.now();
    const job = await makeJob({ nowMs });
    const marker = 'private-proposal-output-must-not-be-copied-into-queue';
    let calls = 0;
    const fixture = createEnabledCoordinator(backend, async (_work, step) => {
      calls += 1;
      return step === 'proposals_ready'
        ? { proposals: [{ productId: 'denim-wide-01', priceCents: 8900, rationale: marker }], requiresCustomerApproval: true, simulated: true }
        : null;
    }, () => nowMs);

    await fixture.tick(mayaScope, 1);
    const completed = await readJob(job.jobId);
    const safeEvents = await readCoordinatorEvents(job.jobId);
    const again = await backend.takeDue(mayaScope, nowMs + 1_000, 1);
    expect(completed).toMatchObject({ state: 'completed', taskStatus: TaskState.TASK_STATE_COMPLETED });
    expect(again).toEqual([]);
    expect(calls).toBe(2);
    expect(JSON.stringify(completed)).not.toContain(marker);
    expect(JSON.stringify(safeEvents)).not.toContain(marker);
    expect(await purchaseSideEffectCounts()).toEqual({ orders: 0, receipts: 0 });
  });

  it('does not select unenrolled checkpointed input-required tasks', async () => {
    const { taskId } = await createCheckpointedUnenrolledTask('maya');
    const before = await readCanonicalTaskState('maya', taskId);
    expect(before).toMatchObject({ status: TaskState.TASK_STATE_INPUT_REQUIRED, version: 1, checkpointStep: 'profile_loaded' });
    const backend = new SqlA2ALocalCoordinatorBackend();
    const fixture = createEnabledCoordinator(backend, async () => {
      throw new Error('Checkpointed task must not be executed by the local sync coordinator.');
    }, () => Date.now());

    const due = await backend.takeDue(mayaScope, Date.now(), 10);
    expect(due).toEqual([]);
    const result = await fixture.tick(mayaScope, 10);
    expect(result.claimed).toBe(0);
    expect(await readCanonicalTaskState('maya', taskId)).toEqual(before);
  });
});
