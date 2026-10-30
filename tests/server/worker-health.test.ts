import { afterEach,beforeEach,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn(),configured:true,status:vi.fn()}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',isDbConfigured:()=>m.configured,rpc:m.rpc}));
vi.mock('../../src/server/notifications/local-outreach-telegram',()=>({getLocalTelegramStatus:m.status}));
import { issueSession } from '../../src/server/auth';
import { GET } from '../../src/app/api/workflows/health/route';
import { POST } from '../../src/app/api/internal/workflows/heartbeat/route';
const origin='http://127.0.0.1:3000';
const queues=['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience'].map(id=>({id,queued:1,running:2,expiredLeases:1,needsAttention:3,oldestQueuedAt:'2026-10-29T10:00:00Z'}));
const snapshot={asOf:'2026-10-29T10:01:00Z',databaseEnabled:true,lastSeenAt:null,activeProcesses:0,lastDispatch:null,selectedProcess:null,queues};
function legacySnapshot(lastDispatch:unknown=null,activeProcesses=1){return {...snapshot,lastSeenAt:snapshot.asOf,activeProcesses,lastDispatch,
 selectedProcess:{id:'11111111-1111-4111-8111-111111111111',stopped:false,lastSeenAt:snapshot.asOf,dispatchSequence:lastDispatch?1:0,observationMode:'legacy',observations:null}};}
function get(persona='manager_demo',query=''){return GET(new Request(origin+'/api/workflows/health'+query,{headers:{cookie:issueSession(persona).cookie.split(';')[0]!}}));}
const observation={processId:'11111111-1111-4111-8111-111111111111',sequence:1,stopped:false,dispatchSequence:0,lastDispatch:null};
function post(payload:unknown=observation,headers:Record<string,string>={}){return POST(new Request(origin+'/api/internal/workflows/heartbeat',{method:'POST',headers:{authorization:'Bearer unit-worker-token','content-type':'application/json',...headers},body:JSON.stringify(payload)}));}
beforeEach(()=>{
 vi.resetAllMocks();m.configured=true;m.rpc.mockResolvedValue(snapshot);m.status.mockReturnValue({enabled:true,configured:true});
 for(const [key,value] of Object.entries({AMBASSADORS_AUTH_MODE:'local',AMBASSADORS_LOCAL_DEMO:'true',AMBASSADORS_DURABLE_WORKFLOWS_ENABLED:'true',AMBASSADORS_APP_ORIGIN:origin,AMBASSADORS_SESSION_SECRET:'a'.repeat(48),AMBASSADORS_WORKFLOW_WORKER_TOKEN:'unit-worker-token',AMBASSADORS_OPERATOR_REPLIES_ENABLED:'true',AMBASSADORS_CUSTOMER_REPLIES_ENABLED:'true',AMBASSADORS_LOCAL_TELEGRAM_ENABLED:'true',TELEGRAM_BOT_TOKEN:'123456:'+ 'a'.repeat(30)}))vi.stubEnv(key,value);
});
afterEach(()=>vi.unstubAllEnvs());
it('reads one persisted snapshot and derives queue eligibility',async()=>{
 const response=await get();expect(response.status).toBe(200);const {data}=await response.json();expect(data.status).toBe('unknown');expect(data.queues.every((q:any)=>q.enabled)).toBe(true);
 expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_worker_health_v2',{});
 vi.stubEnv('AMBASSADORS_CUSTOMER_REPLIES_ENABLED','false');m.status.mockReturnValue({enabled:false,configured:false});m.rpc.mockResolvedValue({...snapshot,databaseEnabled:false});
 const next=(await (await get()).json()).data;expect(Object.fromEntries(next.queues.map((q:any)=>[q.id,q.enabled]))).toEqual({purchase_workflow:false,customer_reply:false,recommendation_refresh:false,merchant_order:false,manual_experience:true});
});
it('separates reporting, stale and disabled from dispatch failures',async()=>{
 m.rpc.mockResolvedValue(legacySnapshot({queue:'manual_experience',outcome:'error',errorCode:'INVALID_RESPONSE',observedAt:snapshot.asOf}));
 expect((await (await get()).json()).data).toMatchObject({status:'reporting',lastDispatch:{outcome:'error'}});
 m.rpc.mockResolvedValue(legacySnapshot(null,0));expect((await (await get()).json()).data.status).toBe('stale');
 vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED','false');expect((await (await get()).json()).data.status).toBe('disabled');
});
it('rejects customers, missing storage, queries and malformed database snapshots',async()=>{
 expect((await get('maya')).status).toBe(403);expect(m.rpc).not.toHaveBeenCalled();
 expect((await get('manager_demo','?customerId=maya')).status).toBe(400);
 m.configured=false;expect((await get()).status).toBe(403);m.configured=true;
 m.rpc.mockResolvedValue({...snapshot,queues:[...queues.slice(1),queues[1]]});expect((await get()).status).toBe(500);
});
it('authenticates heartbeat and strictly validates client observations',async()=>{
 m.rpc.mockResolvedValue({recorded:true});expect((await post()).status).toBe(200);
 expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_worker_heartbeat',{p_process:observation.processId,p_sequence:1,p_stopped:false,p_dispatch_sequence:0,p_dispatch:null});
 for(const payload of [{...observation,sequence:0},{...observation,extra:true},{...observation,dispatchSequence:1},{...observation,dispatchSequence:1,lastDispatch:{queue:'manual_experience',outcome:'idle',errorCode:'HTTP_ERROR'}}])expect((await post(payload)).status).toBe(400);
 expect((await post(observation,{authorization:'Bearer wrong'})).status).toBe(403);
 expect((await post(observation,{'x-forwarded-for':'8.8.8.8'})).status).toBe(403);
 vi.stubEnv('AMBASSADORS_AUTH_MODE','supabase');expect((await post()).status).toBe(403);
});

it.each(['purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation','purchase_workflow','merchant_order'])('accepts %s dispatch observations while retaining exactly five raw queues',async(queue)=>{
 const lastDispatch={queue,outcome:'processed',errorCode:null};m.rpc.mockResolvedValue({recorded:true});
 expect((await post({...observation,dispatchSequence:1,lastDispatch})).status).toBe(200);
 m.rpc.mockResolvedValue(legacySnapshot({...lastDispatch,observedAt:snapshot.asOf}));
 const response=await get();expect(response.status).toBe(200);const {data}=await response.json();
 expect(data.lastDispatch.queue).toBe(queue);expect(data.queues).toHaveLength(5);expect(data.queues.map((row:any)=>row.id)).toEqual(queues.map(row=>row.id));
 m.rpc.mockResolvedValue({...snapshot,queues:[...queues.slice(1),{...queues[0],id:queue}]});
 if(queue.includes('transactional')||queue.includes('recommendation'))expect((await get()).status).toBe(500);
});

it('routes complete per-dispatch snapshots to the distinct v2 heartbeat RPC',async()=>{
 const observations=[{queue:'merchant_transactional',sequence:2,outcome:'idle',errorCode:null},{queue:'purchase_recommendation',sequence:1,outcome:'error',errorCode:'HTTP_ERROR'}];
 const lastDispatch={queue:'merchant_transactional',outcome:'idle',errorCode:null};m.rpc.mockResolvedValue({recorded:true});
 expect((await post({...observation,dispatchSequence:2,lastDispatch,observations})).status).toBe(200);
 expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_worker_heartbeat_v2',{p_process:observation.processId,p_sequence:1,p_stopped:false,p_dispatch_sequence:2,p_dispatch:lastDispatch,p_observations:observations});
});

it('strictly rejects malformed modern snapshots and never silently routes them through the legacy RPC',async()=>{
 const error={queue:'purchase_recommendation',sequence:1,outcome:'error',errorCode:'HTTP_ERROR'};
 const idle={queue:'merchant_transactional',sequence:2,outcome:'idle',errorCode:null};
 const lastDispatch={queue:idle.queue,outcome:idle.outcome,errorCode:idle.errorCode};
 const modern={...observation,dispatchSequence:2,lastDispatch,observations:[error,idle]};
 for(const invalid of [
  {...modern,observations:null},{...modern,observations:[]},{...modern,observations:[error,{...idle,queue:error.queue}]},
  {...modern,observations:[error,{...idle,sequence:1}]},{...modern,observations:[error,{...idle,sequence:3}]},
  {...modern,lastDispatch:{...lastDispatch,queue:'manual_experience'}},{...modern,dispatchSequence:0,lastDispatch:null},
  {...modern,observations:[error,{...idle,errorCode:'HTTP_ERROR'}]},{...modern,observations:[{...error,errorCode:null},idle]},
  {...modern,observations:[error,{...idle,queue:'unknown'}]},{...modern,observations:[error,{...idle,sequence:0}]},
  {...modern,observations:[error,{...idle,sequence:Number.MAX_SAFE_INTEGER+1}]},{...modern,observations:[error,{...idle,rawError:'private'}]},
  {...modern,observations:Array(10).fill(idle)},{...modern,extra:true},
 ])expect((await post(invalid)).status).toBe(400);
 expect(m.rpc).not.toHaveBeenCalled();
 expect((await post(modern,{authorization:'Bearer forged'})).status).toBe(403);
 expect((await post(modern,{'x-forwarded-for':'203.0.113.1'})).status).toBe(403);
 expect(m.rpc).not.toHaveBeenCalled();
 m.rpc.mockResolvedValue({recorded:true});expect((await post({...observation,observations:[]})).status).toBe(200);
 expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_worker_heartbeat_v2',expect.objectContaining({p_dispatch_sequence:0,p_dispatch:null,p_observations:[]}));
});
function modernSnapshot(){
 const entries=[{queue:'merchant_transactional',sequence:2,outcome:'idle',errorCode:null,observedAt:snapshot.asOf},
  {queue:'purchase_recommendation',sequence:1,outcome:'error',errorCode:'HTTP_ERROR',observedAt:'2026-10-29T10:00:00Z'}];
 return {...snapshot,lastSeenAt:snapshot.asOf,activeProcesses:1,lastDispatch:{queue:'merchant_transactional',outcome:'idle',errorCode:null,observedAt:snapshot.asOf},
  selectedProcess:{id:observation.processId,stopped:true,lastSeenAt:snapshot.asOf,dispatchSequence:2,observationMode:'per_dispatch',observations:entries}};
}
it('returns error and idle observations scoped to one selected process, even when it is stopped and another is active',async()=>{
 const result=modernSnapshot();m.rpc.mockResolvedValue(result);
 const response=await get();expect(response.status).toBe(200);const {data}=await response.json();
 expect(data).toMatchObject({status:'reporting',selectedProcess:result.selectedProcess,lastDispatch:result.lastDispatch});
 expect(data.queues).toHaveLength(5);expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_worker_health_v2',{});
});
it('fails closed on missing, mixed or unverifiable process observations without falling back to the old reader',async()=>{
 const result=modernSnapshot();const selected=result.selectedProcess;const entries=selected.observations;
 const {selectedProcess:omitted,...missing}=result;
 for(const invalid of [missing,{...result,selectedProcess:null},
  {...result,selectedProcess:{...selected,observationMode:'unknown'}},{...result,selectedProcess:{...selected,observations:null}},
  {...result,selectedProcess:{...selected,observationMode:'legacy'}},{...result,selectedProcess:{...selected,dispatchSequence:3}},
  {...result,selectedProcess:{...selected,lastSeenAt:'2026-10-29T10:00:00Z'}},{...result,selectedProcess:{...selected,id:'unknown'}},
  {...result,selectedProcess:{...selected,observations:[entries[0],{...entries[1],queue:entries[0]!.queue}]}},
  {...result,selectedProcess:{...selected,observations:[{...entries[0],observedAt:'2026-10-29T10:00:00Z'},entries[1]]}},
  {...result,selectedProcess:{...selected,observations:[{...entries[0],sequence:1},entries[1]]}},
  {...result,selectedProcess:{...selected,observations:[{...entries[0],rawError:'private'},entries[1]]}},
 ]){m.rpc.mockResolvedValueOnce(invalid);expect((await get()).status).toBe(500);}
 expect(m.rpc.mock.calls.every(([name])=>name==='ambassadors_local_worker_health_v2')).toBe(true);
 m.rpc.mockRejectedValueOnce(new Error('new reader unavailable'));expect((await get()).status).toBe(500);
 expect(m.rpc.mock.calls.every(([name])=>name==='ambassadors_local_worker_health_v2')).toBe(true);
});
