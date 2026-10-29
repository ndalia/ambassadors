import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { TaskState } from '@a2a-js/sdk';
import { AppError } from '../../src/server/errors';
import { WorkerCommitUncertainError,WorkerGuardError,type BoundWorkerWork } from '../../src/server/protocols/a2a/worker-orchestrator';
const defaultRpc=vi.hoisted(()=>vi.fn());
vi.mock('../../src/server/db',()=>({rpc:defaultRpc,ORG_ID:'northline'}));
import { createTrustedQueueAdapter,createTrustedQueueWorker } from '../../src/server/protocols/a2a/trusted-queue-adapter';

const scope={orgId:'northline' as const,customerId:'maya'};
const id='10000000-0000-4000-8000-000000000001';
const agent='10000000-0000-4000-8000-000000000002';
const reference={customerAgentId:agent,messageIdHash:'a'.repeat(64),dueAtMs:1000,deadlineAtMs:200000};
function work():BoundWorkerWork {
 return {jobId:id,principal:{actorId:'personal_agent_demo',orgId:'northline',customerId:'maya',allowPurchases:false,delegationId:'10000000-0000-4000-8000-000000000003'},revision:2,attempt:1,dueAtMs:1000,deadlineAtMs:200000,leaseSeconds:30,
  claim:{task:{id:'canonical-task',contextId:'canonical-context',status:{state:TaskState.TASK_STATE_WORKING,timestamp:new Date(1000).toISOString(),message:undefined},history:[],artifacts:[],metadata:{simulated:true,transportTaskDurability:'durable_task_snapshot'}},version:0,checkpointStep:'queued',mode:'sync',claimState:'claimed',messageComplete:false,leaseToken:'synthetic-internal-lease',leaseFence:2,leaseExpiresAt:new Date(31000).toISOString(),messageIdHash:'a'.repeat(64)}};
}
function setup() {const transport=vi.fn(); const adapter=createTrustedQueueAdapter({enabled:true,transport})!; return {adapter,transport};}
beforeEach(()=>{vi.stubEnv('NODE_ENV','test');vi.clearAllMocks();});
afterEach(()=>vi.unstubAllEnvs());

describe('trusted queue adapter contract without DB',()=>{
 it('stays disabled by default/production and construction never calls RPC',()=>{
  expect(createTrustedQueueAdapter()).toBeNull();vi.stubEnv('NODE_ENV','production');expect(createTrustedQueueAdapter({enabled:true})).toBeNull();
  expect(createTrustedQueueWorker({enabled:true,now:()=>1000,runStep:async()=>null})).toBeNull();expect(defaultRpc).not.toHaveBeenCalled();
 });
 it('enrolls only a strict canonical operation locator; identity/delegation/payload cannot be supplied',async()=>{
  const {adapter,transport}=setup();transport.mockResolvedValue({jobId:id,revision:1,state:'ready'});
  await expect(adapter.enroll(reference)).resolves.toMatchObject({jobId:id,state:'ready'});
  expect(transport).toHaveBeenCalledWith('ambassadors_worker_enroll',{p_customer_agent_id:agent,p_message_id_hash:'a'.repeat(64),p_due_at:new Date(1000).toISOString(),p_deadline_at:new Date(200000).toISOString()});
  for(const extra of [{delegationId:work().principal.delegationId},{customerId:'jordan'},{orgId:'other'},{payload:{secret:'never forwarded'}}]) {
   await expect(adapter.enroll({...reference,...extra})).rejects.toMatchObject({code:'INVALID_INPUT'});
  }
  expect(transport).toHaveBeenCalledTimes(1);
 });
 it('uses server clock for due selection and derives work identity solely from the response',async()=>{
  const {adapter,transport}=setup();transport.mockResolvedValue([work()]);
  const result=await adapter.storage.takeDue(scope,999999,1);
  expect(result[0].principal).toEqual(work().principal);
  expect(transport).toHaveBeenCalledWith('ambassadors_worker_take_due',{p_customer:'maya',p_limit:1});
 });
 it.each(['foreign','legacy','duplicate','batch','task'] as const)('rejects %s work returned by storage',async(kind)=>{
  const {adapter,transport}=setup();const row=work();let rows:unknown[]=[row];
  if(kind==='foreign') row.principal.customerId='jordan';
  if(kind==='task') (row.claim as unknown as {task:null}).task=null;
  if(kind==='legacy') (row.principal as unknown as {delegationId:null}).delegationId=null;
  if(kind==='duplicate'||kind==='batch')rows=[row,row];
  transport.mockResolvedValue(rows);
  await expect(adapter.storage.takeDue(scope,1000,kind==='batch'?1:2)).rejects.toBeInstanceOf(WorkerGuardError);
 });
 it('forwards only queue ID/revision and canonical version/fence/token for guarded mutations',async()=>{
  const {adapter,transport}=setup();transport.mockResolvedValueOnce('ready').mockResolvedValueOnce({jobId:id,revision:3,state:'retry'}).mockResolvedValueOnce({jobId:id,revision:3,state:'stopped'});
  const item=work();await adapter.storage.inspect(item,1000);await adapter.storage.defer(item,32000);await adapter.storage.stop(item,'AUTHORITY_ENDED');
  for(const [,args] of transport.mock.calls){expect(args).toMatchObject({p_id:id,p_revision:2,p_version:0,p_fence:2,p_token:item.claim.leaseToken});
   for(const key of ['p_org','p_customer','p_delegation_id','p_principal','payload','privateMemory'])expect(args).not.toHaveProperty(key);
  }
 });
 it.each(['defer','stop'] as const)('does not accept a malformed %s acknowledgement or invent CAS success',async(method)=>{
  const {adapter,transport}=setup();transport.mockResolvedValue({jobId:id,revision:2,state:method==='defer'?'retry':'stopped'});
  await expect(method==='defer'?adapter.storage.defer(work(),32000):adapter.storage.stop(work(),'STEP_FAILED')).rejects.toBeInstanceOf(WorkerGuardError);
 });
 it('reconciles only the existing operation and infers the exact next checkpoint from canonical input state',async()=>{
  const {adapter,transport}=setup();const row=work();transport.mockResolvedValue(row);
  await adapter.storage.reconcile(row,1000);
  expect(transport.mock.calls[0]).toEqual(['ambassadors_worker_reconcile',expect.objectContaining({p_expected_step:'profile_loaded',p_revision:2,p_version:0,p_fence:2})]);
  transport.mockResolvedValue({...row,principal:{...row.principal,delegationId:'10000000-0000-4000-8000-000000000099'}});
  await expect(adapter.storage.reconcile(row,1000)).rejects.toBeInstanceOf(WorkerGuardError);
 });
 it.each(['UNAUTHORIZED','INVALID_INPUT','CONFLICT','NOT_FOUND','NOT_CONFIGURED'])('preserves deterministic %s on advance without retry',async(code)=>{
  const {adapter,transport}=setup();transport.mockRejectedValue(new AppError(code,'Refusal'));
  const call=adapter.checkpoints.advance(work(),'profile_loaded',null);
  if(code==='CONFLICT'||code==='NOT_FOUND')await expect(call).rejects.toMatchObject({guard:'fenced'});
  else await expect(call).rejects.toMatchObject({code});expect(transport).toHaveBeenCalledTimes(1);
 });
 it.each(['transport','malformed'] as const)('treats %s advance response as commit-uncertain, not a retryable step',async(kind)=>{
  const {adapter,transport}=setup();if(kind==='transport')transport.mockRejectedValue(new Error('Lost response'));else transport.mockResolvedValue({ok:true});
  await expect(adapter.checkpoints.advance(work(),'profile_loaded',null)).rejects.toBeInstanceOf(WorkerCommitUncertainError);
 });
 it('uses the queue-bound renewal RPC without accepting a caller deadline or adopting a newer revision',async()=>{
  const {adapter,transport}=setup();transport.mockResolvedValue(work());await adapter.checkpoints.renew(work());
  expect(transport.mock.calls[0][0]).toBe('ambassadors_worker_renew');expect(transport.mock.calls[0][1]).not.toHaveProperty('p_deadline_at');
  transport.mockResolvedValue({...work(),revision:3});await expect(adapter.checkpoints.renew(work())).rejects.toMatchObject({guard:'fenced'});
 });
 it('manually composes the actual worker with queue ports and reconciles a committed lost response exactly once',async()=>{
  let row=work();let complete=false;let lose=true;const steps:string[]=[];
  const transport=vi.fn(async(name:string,args:Record<string,unknown>)=>{
   if(name==='ambassadors_worker_take_due')return complete?[]:[structuredClone(row)];
   if(name==='ambassadors_worker_inspect')return 'ready';
   if(name==='ambassadors_worker_reconcile')return structuredClone(row);
   if(name==='ambassadors_worker_advance'){
    expect(args.p_revision).toBe(row.revision);expect(args.p_version).toBe(row.claim.version);expect(args.p_fence).toBe(row.claim.leaseFence);
    const step=args.p_step as 'profile_loaded'|'proposals_ready';row.revision++;row.claim.version++;row.claim.checkpointStep=step;
    if(step==='proposals_ready'){complete=true;row.claim.messageComplete=true;row.claim.claimState='terminal';row.claim.task.status!.state=TaskState.TASK_STATE_COMPLETED;row.claim.leaseToken=null;row.claim.leaseExpiresAt=null;row.claim.leaseFence++;}
    if(lose){lose=false;throw new Error('Commit response lost');}return structuredClone(row);
   }
   throw new Error('Unexpected RPC');
  });
  const worker=createTrustedQueueWorker({enabled:true,transport,now:()=>1000,runStep:async(_item,step)=>{steps.push(step);return null;}})!;
  expect(await worker.tick(scope)).toMatchObject({advanced:1,reconciled:2,stopped:0,deferred:0});
  expect(steps).toEqual(['profile_loaded','proposals_ready']);expect(row.claim.version).toBe(2);
  expect(transport.mock.calls.filter(([name])=>name==='ambassadors_worker_advance')).toHaveLength(2);
  expect((await worker.tick(scope)).claimed).toBe(0);
 });
});
