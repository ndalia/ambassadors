import { z } from 'zod';
import { rpc } from '../../db';
import { AppError } from '../../errors';
import { parseA2ACheckpointClaim } from './checkpoint-service';
import { nextSyncCheckpoint } from './coordinator-policy';
import { createA2AWorker, WorkerCommitUncertainError, WorkerGuardError, type BoundWorkerWork, type WorkerCheckpoints, type WorkerGuard, type WorkerOptions, type WorkerScope, type WorkerStorage } from './worker-orchestrator';

const uuid = z.string().uuid();
const timestamp = z.number().int().nonnegative().max(8640000000000000);
const enrollment = z.object({ customerAgentId:uuid,messageIdHash:z.string().regex(/^[a-f0-9]{64}$/),dueAtMs:timestamp,deadlineAtMs:timestamp }).strict();
const workSchema = z.object({
  jobId:uuid,revision:z.number().int().positive().safe(),attempt:z.number().int().min(1).max(3),
  dueAtMs:timestamp,deadlineAtMs:timestamp,leaseSeconds:z.number().int().min(10).max(60),
  principal:z.object({ actorId:z.literal('personal_agent_demo'),orgId:z.literal('northline'),customerId:z.enum(['maya','jordan','priya']),
    delegationId:uuid,allowPurchases:z.literal(false) }).strict(),
  claim:z.object({ messageIdHash:z.string().regex(/^[a-f0-9]{64}$/) }).passthrough(),
}).strict();
const ackSchema = z.object({ jobId:uuid,revision:z.number().int().positive().safe(),state:z.enum(['ready','leased','retry','completed','stopped']) }).strict();
const guards = new Set<WorkerGuard>(['ready','busy','not_due','terminal','canceled','profile_consent_ended','fenced']);
type Transport = (name:string,args:Record<string,unknown>)=>Promise<unknown>;

function parsedWork(value: unknown, previous?: BoundWorkerWork): BoundWorkerWork {
  const parsed = workSchema.safeParse(value);
  if (!parsed.success) throw new WorkerGuardError('fenced');
  const data = parsed.data;
  let claim;
  try { claim=parseA2ACheckpointClaim(data.claim,data.claim.messageIdHash); } catch { throw new WorkerGuardError('fenced'); }
  const item: BoundWorkerWork = { ...data,claim };
  if (claim.mode!=='sync' || data.dueAtMs>=data.deadlineAtMs || (previous && (
    item.jobId!==previous.jobId || item.principal.orgId!==previous.principal.orgId
    || item.principal.customerId!==previous.principal.customerId || item.principal.delegationId!==previous.principal.delegationId
    || item.claim.messageIdHash!==previous.claim.messageIdHash || item.claim.task.id!==previous.claim.task.id
    || item.claim.task.contextId!==previous.claim.task.contextId || item.deadlineAtMs!==previous.deadlineAtMs
    || item.leaseSeconds!==previous.leaseSeconds || item.attempt!==previous.attempt))) throw new WorkerGuardError('fenced');
  return item;
}
function locator(work: BoundWorkerWork) {
  if (!uuid.safeParse(work.jobId).success || !Number.isSafeInteger(work.revision) || work.revision<1
    || !Number.isSafeInteger(work.claim.version) || work.claim.version<0
    || !Number.isSafeInteger(work.claim.leaseFence) || work.claim.leaseFence<1 || !work.claim.leaseToken) throw new WorkerGuardError('fenced');
  return { p_id:work.jobId,p_revision:work.revision,p_version:work.claim.version,p_fence:work.claim.leaseFence,p_token:work.claim.leaseToken };
}
function deterministic(error:unknown): never {
  if (error instanceof AppError && ['CONFLICT','NOT_FOUND'].includes(error.code)) throw new WorkerGuardError('fenced');
  throw error;
}
function assertAck(value:unknown,work:BoundWorkerWork,state:'retry'|'stopped') {
  const parsed=ackSchema.safeParse(value);
  if (!parsed.success || parsed.data.jobId!==work.jobId || parsed.data.revision!==work.revision+1 || parsed.data.state!==state) throw new WorkerGuardError('fenced');
}

/** Internal, test-gated adapter. Construction performs no RPC and registers nothing. */
export function createTrustedQueueAdapter(options:{ enabled?:boolean; transport?:Transport } = {}) {
  if (process.env.NODE_ENV!=='test' || options.enabled!==true) return null;
  const transport=options.transport??rpc;
  const call:Transport=async (name,args)=> { try { return await transport(name,args); } catch(error) { return deterministic(error); } };
  const storage:WorkerStorage={
    async takeDue(scope:WorkerScope,_nowMs:number,limit:number) {
      if (scope.orgId!=='northline' || !['maya','jordan','priya'].includes(scope.customerId) || !Number.isInteger(limit) || limit<1 || limit>100) throw new WorkerGuardError('fenced');
      const result=await call('ambassadors_worker_take_due',{ p_customer:scope.customerId,p_limit:limit });
      if (!Array.isArray(result) || result.length>limit) throw new WorkerGuardError('fenced');
      const items=result.map(value=>parsedWork(value));
      if (new Set(items.map(item=>item.jobId)).size!==items.length || items.some(item=>item.principal.orgId!==scope.orgId || item.principal.customerId!==scope.customerId)) throw new WorkerGuardError('fenced');
      return items;
    },
    async inspect(work) {
      const guard=await call('ambassadors_worker_inspect',locator(work));
      if (typeof guard!=='string' || !guards.has(guard as WorkerGuard)) throw new WorkerGuardError('fenced');
      return guard as WorkerGuard;
    },
    async reconcile(work) {
      const expected=nextSyncCheckpoint(work.claim);
      if (!expected) throw new WorkerGuardError('fenced');
      const recovered=parsedWork(await call('ambassadors_worker_reconcile',{ ...locator(work),p_expected_step:expected }),work);
      if(recovered.revision<work.revision || recovered.revision>work.revision+1) throw new WorkerGuardError('fenced');
      return recovered;
    },
    async defer(work,nextAttemptAtMs) {
      if (!timestamp.safeParse(nextAttemptAtMs).success) throw new WorkerGuardError('fenced');
      assertAck(await call('ambassadors_worker_defer',{ ...locator(work),p_requested_at:new Date(nextAttemptAtMs).toISOString() }),work,'retry');
    },
    async stop(work,code) { assertAck(await call('ambassadors_worker_stop',{ ...locator(work),p_code:code }),work,'stopped'); },
  };
  const checkpoints:WorkerCheckpoints={
    async advance(work,step,response) {
      const args={ ...locator(work),p_step:step,p_response:response };
      let value:unknown;
      try { value=await transport('ambassadors_worker_advance',args); }
      catch(error) {
        if (error instanceof AppError && ['UNAUTHORIZED','INVALID_INPUT','NOT_CONFIGURED'].includes(error.code)) throw error;
        if (error instanceof AppError && ['CONFLICT','NOT_FOUND'].includes(error.code)) throw new WorkerGuardError('fenced');
        throw new WorkerCommitUncertainError();
      }
      try {
        const advanced=parsedWork(value,work);
        if(advanced.revision!==work.revision+1 || advanced.claim.version!==work.claim.version+1 || advanced.claim.checkpointStep!==step) throw new Error('Ambiguous checkpoint');
        return advanced.claim;
      } catch { throw new WorkerCommitUncertainError(); }
    },
    async renew(work) {
      try { const renewed=parsedWork(await call('ambassadors_worker_renew',locator(work)),work);
        if(renewed.revision!==work.revision || renewed.claim.version!==work.claim.version || renewed.claim.leaseFence!==work.claim.leaseFence || renewed.claim.leaseToken!==work.claim.leaseToken) throw new WorkerGuardError('fenced');
        return renewed.claim; }
      catch(error) { if (error instanceof AppError && error.code==='UNAUTHORIZED') throw error; throw new WorkerGuardError('fenced'); }
    },
  };
  return {
    storage,checkpoints,
    authority:{ async assert(work:BoundWorkerWork,nowMs:number) { const guard=await storage.inspect(work,nowMs); if(guard!=='ready') throw new WorkerGuardError(guard); } },
    async enroll(input:z.input<typeof enrollment>) {
      const parsed=enrollment.safeParse(input);
      if (!parsed.success || parsed.data.dueAtMs>=parsed.data.deadlineAtMs) throw new AppError('INVALID_INPUT','A trusted operation reference and bounded limits are required.');
      const value=parsed.data;
      const ack=ackSchema.safeParse(await call('ambassadors_worker_enroll',{ p_customer_agent_id:value.customerAgentId,p_message_id_hash:value.messageIdHash,
        p_due_at:new Date(value.dueAtMs).toISOString(),p_deadline_at:new Date(value.deadlineAtMs).toISOString() }));
      if(!ack.success) throw new WorkerGuardError('fenced');
      return ack.data;
    },
  };
}

/** Explicit manual composition only. No caller invokes this from any app route. */
export function createTrustedQueueWorker(options:Pick<WorkerOptions,'enabled'|'now'|'runStep'> & {transport?:Transport}) {
  const adapter=createTrustedQueueAdapter(options);
  if(!adapter) return null;
  return createA2AWorker({ ...options,...adapter });
}
