import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskState } from '@a2a-js/sdk';
import { AppError } from '../../src/server/errors';
import type { A2ACheckpointClaim } from '../../src/server/protocols/a2a/checkpoint-context';
const bridge = vi.hoisted(() => ({ assert: vi.fn(), advance: vi.fn(), renew: vi.fn() }));
vi.mock('../../src/server/protocols/a2a/checkpoint-service', () => ({ assertA2ACheckpointAuthority: bridge.assert, advanceA2ACheckpoint: bridge.advance, renewA2ACheckpoint: bridge.renew }));
import { createA2AWorker, existingGrantWorkerCheckpoints, WorkerCommitUncertainError, WorkerGuardError, WorkerTransientError, type BoundWorkerWork, type WorkerGuard, type WorkerOptions, type WorkerStopCode } from '../../src/server/protocols/a2a/worker-orchestrator';

const scope = { orgId: 'northline' as const, customerId: 'maya' };
function work(): BoundWorkerWork {
  return { jobId: 'job-1', principal: { actorId:'personal_agent_demo', orgId:'northline',customerId:'maya',allowPurchases:false,delegationId:'00000000-0000-4000-8000-000000000001' },
    revision:1,attempt:1,dueAtMs:1000,deadlineAtMs:200000,leaseSeconds:30,
    claim: { task: { id:'task-1',contextId:'context-1',status:{state:TaskState.TASK_STATE_WORKING,timestamp:new Date(1000).toISOString(),message:undefined},history:[],artifacts:[],metadata:{} },
      version:0,checkpointStep:'queued',mode:'sync',claimState:'claimed',messageComplete:false,leaseToken:'synthetic-internal-lease',leaseFence:1,leaseExpiresAt:new Date(31000).toISOString(),messageIdHash:'a'.repeat(64) } };
}
class FakeStore {
  row = work();
  now = 1000;
  grantExpires = 200000;
  revoked = false;
  status: 'queued' | 'leased' | 'retry' | 'stopped' | 'complete' = 'queued';
  overrideGuard?: WorkerGuard;
  calls: string[] = [];
  stops: WorkerStopCode[] = [];
  due: number[] = [];
  uncertain?: 'profile_loaded' | 'proposals_ready';
  uncertainWithoutCommit = false;
  reconcileFails = false;
  badRenew = false;
  assertCas = (item: BoundWorkerWork) => {
    if (item.revision !== this.row.revision || item.claim.leaseFence !== this.row.claim.leaseFence
      || item.claim.leaseToken !== this.row.claim.leaseToken) throw new WorkerGuardError('fenced');
  };
  authority = { assert: async (_item: BoundWorkerWork, now: number) => {
    this.calls.push('authority');
    if (this.revoked || now >= this.grantExpires) throw new AppError('UNAUTHORIZED','Authority ended.');
  } };
  storage = {
    takeDue: async () => {
      this.calls.push('takeDue');
      if (this.status === 'stopped' || this.status === 'complete') return [];
      if (this.status === 'retry' && this.now < this.row.dueAtMs) return [];
      if (this.status === 'leased' && this.now < Date.parse(this.row.claim.leaseExpiresAt!)) return [];
      if (this.status === 'retry' || this.status === 'leased') {
        this.row.attempt++; this.row.revision++; this.row.claim.leaseFence++;
        this.row.claim.leaseToken = `synthetic-internal-lease-${this.row.claim.leaseFence}`;
        this.row.claim.leaseExpiresAt = new Date(Math.min(this.now+30000,this.grantExpires,this.row.deadlineAtMs)).toISOString();
      }
      this.status = 'leased'; return [structuredClone(this.row)];
    },
    inspect: async (item: BoundWorkerWork): Promise<WorkerGuard> => {
      this.calls.push('inspect'); this.assertCas(item); return this.overrideGuard ?? 'ready';
    },
    reconcile: async (item: BoundWorkerWork) => {
      this.calls.push('reconcile');
      if (this.reconcileFails) throw new WorkerGuardError('fenced');
      if (item.claim.version !== this.row.claim.version) this.row.revision++;
      if (this.row.claim.messageComplete) this.status = 'complete';
      return structuredClone(this.row);
    },
    defer: async (item: BoundWorkerWork, at: number) => {
      this.calls.push('defer'); this.assertCas(item); this.status = 'retry'; this.row.dueAtMs = at; this.due.push(at);
    },
    stop: async (item: BoundWorkerWork, code: WorkerStopCode) => {
      this.calls.push('stop'); this.assertCas(item); this.status = 'stopped'; this.stops.push(code);
    },
  };
  checkpoints = {
    renew: async (item: BoundWorkerWork): Promise<A2ACheckpointClaim> => {
      this.calls.push('renew'); this.assertCas(item); await this.authority.assert(item,this.now);
      if (this.badRenew) return { ...item.claim,leaseFence:item.claim.leaseFence+1 };
      this.row.claim.leaseExpiresAt = new Date(Math.min(this.now+30000,this.grantExpires,item.deadlineAtMs)).toISOString();
      return structuredClone(this.row.claim);
    },
    advance: async (item: BoundWorkerWork, step: 'profile_loaded' | 'proposals_ready'): Promise<A2ACheckpointClaim> => {
      this.calls.push(`advance:${step}`); this.assertCas(item); await this.authority.assert(item,this.now);
      if (!(this.uncertain === step && this.uncertainWithoutCommit)) {
        this.row.claim.version++; this.row.claim.checkpointStep = step;
        this.row.claim.task.status!.state = step === 'proposals_ready' ? TaskState.TASK_STATE_COMPLETED : TaskState.TASK_STATE_WORKING;
        if (step === 'proposals_ready') { this.row.claim.messageComplete = true; this.row.claim.leaseToken = null; this.row.claim.leaseExpiresAt = null; this.row.claim.leaseFence++; }
      }
      if (this.uncertain === step) throw new WorkerCommitUncertainError();
      return structuredClone(this.row.claim);
    },
  };
  options(runStep: WorkerOptions['runStep'] = async () => null): WorkerOptions {
    return { enabled:true,now:()=>this.now,storage:this.storage,authority:this.authority,checkpoints:this.checkpoints,runStep };
  }
  worker(runStep?: WorkerOptions['runStep']) { return createA2AWorker(this.options(runStep))!; }
}
beforeEach(() => { vi.stubEnv('NODE_ENV','test'); vi.clearAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('default-off bound-grant worker module', () => {
  it('does nothing without explicit test opt-in and never starts timers', () => {
    const store = new FakeStore(); const options = store.options(vi.fn());
    const timeout = vi.spyOn(globalThis,'setTimeout'); const interval = vi.spyOn(globalThis,'setInterval');
    expect(createA2AWorker({ ...options,enabled:undefined })).toBeNull();
    vi.stubEnv('NODE_ENV','production'); expect(createA2AWorker(options)).toBeNull();
    vi.stubEnv('NODE_ENV','test'); expect(createA2AWorker(options)).not.toBeNull();
    expect(store.calls).toEqual([]); expect(options.runStep).not.toHaveBeenCalled(); expect(timeout).not.toHaveBeenCalled(); expect(interval).not.toHaveBeenCalled();
  });
  it('runs only due sync work and never mutates foreign or synthetic authority items', async () => {
    const store = new FakeStore(); const runner = vi.fn(async () => null);
    store.row.dueAtMs = 2000; expect((await store.worker(runner).tick(scope)).skipped).toBe(1);
    expect(runner).not.toHaveBeenCalled(); expect(store.stops).toEqual([]);
    for (const row of [{ ...work(),principal:{ ...work().principal,customerId:'jordan' } },{ ...work(),principal:{ ...work().principal,delegationId:'synthetic-authority-1' } },{ ...work(),claim:{ ...work().claim,mode:'checkpointed' as const } }]) {
      const isolated = new FakeStore(); isolated.row = row;
      expect((await isolated.worker(runner).tick(scope)).skipped).toBe(1); expect(isolated.calls).toEqual(['takeDue']);
    }
  });
  it('advances two checkpoints, reconciles each, and awaits even an unawaited heartbeat before commit', async () => {
    const store = new FakeStore(); const steps: string[] = [];
    const worker = store.worker(async (_item,step,heartbeat) => { steps.push(step); if (step === 'profile_loaded') void heartbeat(); return null; });
    expect(await worker.tick(scope)).toEqual({ claimed:1,advanced:2,deferred:0,stopped:0,skipped:0,reconciled:2 });
    expect(steps).toEqual(['profile_loaded','proposals_ready']);
    expect(store.calls.indexOf('renew')).toBeLessThan(store.calls.indexOf('advance:profile_loaded'));
    expect(store.row.claim.messageComplete).toBe(true);
    expect((await worker.tick(scope)).claimed).toBe(0);
  });
  it('uses three attempts and increasing full-lease backoff without running future work early', async () => {
    const store = new FakeStore(); const runner = vi.fn(async () => { throw new WorkerTransientError(); }); const worker = store.worker(runner);
    expect((await worker.tick(scope)).deferred).toBe(1);
    expect((await worker.tick(scope)).claimed).toBe(0);
    store.now = 31000; expect((await worker.tick(scope)).deferred).toBe(1);
    store.now = 91000; expect((await worker.tick(scope)).stopped).toBe(1);
    expect(store.due).toEqual([31000,91000]); expect(store.stops).toEqual(['RETRY_EXHAUSTED']); expect(runner).toHaveBeenCalledTimes(3);
  });
  it.each([1000,20000])('stops at an elapsed deadline or a retry that would exceed deadline %i', async (deadline) => {
    const store = new FakeStore(); store.row.deadlineAtMs = deadline;
    const runner = vi.fn(async () => { throw new WorkerTransientError(); });
    expect((await store.worker(runner).tick(scope)).stopped).toBe(1); expect(store.due).toEqual([]);
    expect(store.stops).toEqual([deadline === 1000 ? 'DEADLINE' : 'RETRY_EXHAUSTED']);
    if (deadline === 1000) expect(runner).not.toHaveBeenCalled();
  });
  it.each(['revoked','expired'])('does not commit or fabricate a failed task after authority is %s during work', async (state) => {
    const store = new FakeStore(); store.grantExpires = 20000; const before = structuredClone(store.row.claim);
    const result = await store.worker(async () => { if (state === 'revoked') store.revoked = true; else store.now = store.grantExpires; return null; }).tick(scope);
    expect(result.advanced).toBe(0); expect(store.stops).toEqual(['AUTHORITY_ENDED']);
    expect(store.row.claim).toEqual(before);
  });
  it.each(['canceled','profile_consent_ended'] as const)('rechecks %s between computation and commit', async (guard) => {
    const store = new FakeStore();
    const result = await store.worker(async (_item,step) => { if (step === 'proposals_ready') store.overrideGuard = guard; return null; }).tick(scope);
    expect(result.advanced).toBe(1); expect(store.row.claim.checkpointStep).toBe('profile_loaded');
    expect(store.stops).toEqual([guard === 'canceled' ? 'CANCELED' : 'PROFILE_CONSENT_ENDED']);
  });
  it('does not stop or overwrite a newer fenced owner', async () => {
    const store = new FakeStore();
    const result = await store.worker(async () => { store.row.claim.leaseFence++; return null; }).tick(scope);
    expect(result.skipped).toBe(1); expect(store.stops).toEqual([]); expect(store.row.claim.version).toBe(0);
  });
  it.each(['profile_loaded','proposals_ready'] as const)('reconciles a lost %s commit response without rerunning committed work', async (step) => {
    const store = new FakeStore(); store.uncertain = step; const runner = vi.fn(async () => null);
    const result = await store.worker(runner).tick(scope);
    expect(result.reconciled).toBe(2); expect(result.advanced).toBe(1); expect(store.row.claim.version).toBe(2);
    expect(runner.mock.calls).toHaveLength(2); expect(store.stops).toEqual([]); expect(store.due).toEqual([]);
  });
  it('defers a reconciled no-progress uncertain commit instead of immediately replaying the step', async () => {
    const store = new FakeStore(); store.uncertain = 'profile_loaded'; store.uncertainWithoutCommit = true;
    const runner = vi.fn(async () => null);
    expect((await store.worker(runner).tick(scope)).deferred).toBe(1); expect(runner).toHaveBeenCalledTimes(1); expect(store.row.claim.version).toBe(0);
  });
  it('leaves uncertain state untouched when reconciliation fails and a restarted module resumes only the remaining step', async () => {
    const store = new FakeStore(); store.uncertain = 'profile_loaded'; store.reconcileFails = true;
    const first = vi.fn(async () => null);
    expect((await store.worker(first).tick(scope)).skipped).toBe(1); expect(store.stops).toEqual([]); expect(store.due).toEqual([]);
    store.reconcileFails = false; store.uncertain = undefined; store.now = 31001;
    const resumed: string[] = [];
    expect((await store.worker(async (_item,step) => { resumed.push(step); return null; }).tick(scope)).advanced).toBe(1);
    expect(resumed).toEqual(['proposals_ready']); expect(store.row.claim.version).toBe(2);
  });
  it('refuses a renewal that changes the fence before any checkpoint commit', async () => {
    const store = new FakeStore(); store.badRenew = true;
    expect((await store.worker(async (_item,_step,heartbeat) => { await heartbeat(); return null; }).tick(scope)).skipped).toBe(1);
    expect(store.row.claim.version).toBe(0); expect(store.stops).toEqual([]);
  });
  it('skips an expired canonical lease without writing a stop with the stale fence', async () => {
    const store = new FakeStore(); const before = structuredClone(store.row.claim);
    const result = await store.worker(async () => { store.now = 31000; return null; }).tick(scope);
    expect(result).toMatchObject({ skipped:1,advanced:0,stopped:0 }); expect(store.stops).toEqual([]); expect(store.row.claim).toEqual(before);
  });
  it.each([{ grant:50000,deadline:35000,until:35000 },{ grant:25000,deadline:50000,until:25000 }])('caps injected renewal to grant and deadline $until', async ({ grant,deadline,until }) => {
    const store = new FakeStore(); store.grantExpires = grant; store.row.deadlineAtMs = deadline;
    let renewedUntil = ''; const renew = store.checkpoints.renew;
    store.checkpoints.renew = async (item) => { const claim = await renew(item); renewedUntil = claim.leaseExpiresAt!; return claim; };
    await store.worker(async (_item,step,heartbeat) => { if (step === 'profile_loaded') { store.now = 15000; await heartbeat(); } return null; }).tick(scope);
    expect(renewedUntil).toBe(new Date(until).toISOString()); expect(store.row.claim.version).toBe(2);
  });
  it('checks an expired authority even when cached work still claims a future lease', async () => {
    const store = new FakeStore(); store.grantExpires = store.now; const runner = vi.fn(async () => null);
    expect((await store.worker(runner).tick(scope)).stopped).toBe(1);
    expect(runner).not.toHaveBeenCalled(); expect(store.stops).toEqual(['AUTHORITY_ENDED']);
  });
  it('rejects a one-version advance to the wrong canonical checkpoint without stale queue writes', async () => {
    const store = new FakeStore(); store.uncertain = 'profile_loaded';
    store.storage.reconcile = async () => ({ ...structuredClone(store.row),claim:{ ...structuredClone(store.row.claim),checkpointStep:'proposals_ready' } });
    const runner = vi.fn(async () => null); const result = await store.worker(runner).tick(scope);
    expect(result.skipped).toBe(1); expect(result.advanced).toBe(0); expect(runner).toHaveBeenCalledTimes(1);
    expect(store.stops).toEqual([]); expect(store.due).toEqual([]);
  });
  it.each(['stop','defer'] as const)('does not fabricate queue outcomes when %s CAS loses', async (method) => {
    const store = new FakeStore(); store.storage[method] = async () => { throw new WorkerGuardError('fenced'); };
    const runner = async () => { if (method === 'defer') throw new WorkerTransientError(); throw new Error('Step error'); };
    const result = await store.worker(runner).tick(scope);
    expect(result).toMatchObject({ skipped:1,stopped:0,deferred:0,advanced:0 });
    expect(store.row.claim.version).toBe(0); expect(store.row.claim.messageComplete).toBe(false);
  });
  it('bridges to the existing server authority and fenced checkpoint functions without constructing synthetic grants', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase'); const item = work(); const adapters = existingGrantWorkerCheckpoints();
    bridge.advance.mockResolvedValue(item.claim); bridge.renew.mockResolvedValue(item.claim);
    await adapters.authority.assert(item,1000); await adapters.checkpoints.advance(item,'profile_loaded',null); await adapters.checkpoints.renew(item);
    expect(bridge.assert).toHaveBeenCalledWith(item.principal,item.claim);
    expect(bridge.advance).toHaveBeenCalledWith(item.principal,item.claim,'profile_loaded',null);
    expect(bridge.renew).toHaveBeenCalledWith(item.principal,item.claim,item.deadlineAtMs,30);
    vi.stubEnv('AMBASSADORS_AUTH_MODE','local'); await expect(adapters.authority.assert(item,1000)).rejects.toMatchObject({ code:'UNAUTHORIZED' });
  });
  it('classifies unknown real-bridge commit errors as uncertain and stale conflicts as fenced', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase'); const item = work(); const adapters = existingGrantWorkerCheckpoints();
    bridge.advance.mockRejectedValueOnce(new AppError('INTERNAL_ERROR','Response unavailable'));
    await expect(adapters.checkpoints.advance(item,'profile_loaded',null)).rejects.toBeInstanceOf(WorkerCommitUncertainError);
    bridge.advance.mockRejectedValueOnce(new AppError('CONFLICT','Lease replaced'));
    await expect(adapters.checkpoints.advance(item,'profile_loaded',null)).rejects.toMatchObject({ guard:'fenced' });
    bridge.renew.mockRejectedValueOnce(new AppError('INTERNAL_ERROR','Response unavailable'));
    await expect(adapters.checkpoints.renew(item)).rejects.toMatchObject({ guard:'fenced' });
  });

  it.each(['UNAUTHORIZED','INVALID_INPUT','CONFLICT','NOT_FOUND','NOT_CONFIGURED'])('keeps %s deterministic at the real bridge without a retry', async (code) => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase'); const item = work(); const adapters = existingGrantWorkerCheckpoints();
    bridge.advance.mockRejectedValueOnce(new AppError(code,'Deterministic refusal'));
    if (code === 'CONFLICT' || code === 'NOT_FOUND') await expect(adapters.checkpoints.advance(item,'profile_loaded',null)).rejects.toMatchObject({ guard:'fenced' });
    else await expect(adapters.checkpoints.advance(item,'profile_loaded',null)).rejects.toMatchObject({ code });
    expect(bridge.advance).toHaveBeenCalledTimes(1);
  });

});
