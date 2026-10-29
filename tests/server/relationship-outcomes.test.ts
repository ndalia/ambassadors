import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn(),configured:true}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',isDbConfigured:()=>m.configured,rpc:m.rpc}));
import { getRelationshipOutcomes } from '../../src/server/agents/relationship-outcomes';
import { GET } from '../../src/app/api/v1/outcomes/route';
import { issueSession } from '../../src/server/auth';
const id='11111111-1111-4111-8111-111111111111',origin='http://127.0.0.1:3000';
const operator={actorId:'operator_demo',role:'operator' as const,orgId:'northline' as const,expiresAt:Date.now()+60000};
const snapshot={asOf:'2026-10-28T22:00:00.000Z',windowStart:'2026-10-27T22:00:00.000Z',periodHours:24,
 sales:{completedOrders:2},marketing:{promotionsAccepted:1,followupsAccepted:1},support:{repliesReceived:3,repliesResolved:1,operatorRepliesAccepted:1,recoveryPurchasesCompleted:1},
 backlog:{fulfillmentCases:0,unresolvedReplies:2,pendingResponses:0,responseAttention:1,acknowledgedResponseUncertainty:0,pendingRecoveryApprovals:1},attention:[{kind:'operator_response',id,customerId:'maya',customerName:'Maya',referenceId:id,replyStatus:'resolved',status:'needs_attention',reasonCode:'PROVIDER_OUTCOME_UNKNOWN',createdAt:'2026-10-28T21:59:00Z'}]};
function request(role:'operator_demo'|'manager_demo'|'maya'='operator_demo',query='') {return new Request(origin+'/api/v1/outcomes'+query,{headers:{origin,cookie:issueSession(role).cookie.split(';')[0]!}});}
beforeEach(()=>{vi.resetAllMocks();m.configured=true;vi.stubEnv('AMBASSADORS_AUTH_MODE','local');vi.stubEnv('AMBASSADORS_LOCAL_DEMO','true');vi.stubEnv('AMBASSADORS_APP_ORIGIN',origin);vi.stubEnv('AMBASSADORS_SESSION_SECRET','relationship-outcomes-unit-secret-at-least-32-chars');m.rpc.mockResolvedValue(snapshot);});
afterEach(()=>vi.unstubAllEnvs());
describe('persisted relationship outcome read',()=>{
 it('returns the single anchored whole-workspace snapshot to both staff roles',async()=>{
  for(const role of ['operator_demo','manager_demo'] as const){const response=await GET(request(role));expect(response.status).toBe(200);expect((await response.json()).data).toEqual(snapshot);}
  expect(m.rpc).toHaveBeenNthCalledWith(1,'ambassadors_local_relationship_outcomes',{p_org:'northline',p_actor:'operator_demo'});
  expect(m.rpc).toHaveBeenNthCalledWith(2,'ambassadors_local_relationship_outcomes',{p_org:'northline',p_actor:'manager_demo'});
 });
 it('denies customer, absent session, foreign tenant and nonlocal reads before the RPC',async()=>{
  expect((await GET(request('maya'))).status).toBe(403);expect((await GET(new Request(origin+'/api/v1/outcomes'))).status).toBe(403);
  await expect(getRelationshipOutcomes({...operator,orgId:'other' as never})).rejects.toMatchObject({code:'UNAUTHORIZED'});
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO','false');await expect(getRelationshipOutcomes(operator)).rejects.toMatchObject({code:'NOT_CONFIGURED'});
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('reports unavailable storage instead of zero metrics, including the authenticated HTTP read',async()=>{
  m.configured=false;await expect(getRelationshipOutcomes(operator)).rejects.toMatchObject({code:'NOT_CONFIGURED'});
  const response=await GET(request());expect(response.status).toBe(503);expect(await response.json()).toMatchObject({ok:false,error:{code:'NOT_CONFIGURED'}});expect(m.rpc).not.toHaveBeenCalled();
 });
 it('accepts no filters, scope overrides or query keys',async()=>{
  for(const query of ['?customerId=maya','?orgId=other','?since=2026-01-01','?limit=5'])expect((await GET(request('operator_demo',query))).status).toBe(400);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('projects every nested object and attention item without private content or destinations',async()=>{
  m.rpc.mockResolvedValue({...snapshot,rawText:'Private incoming reply',chatId:'secret-chat',notes:'Private review',sales:{...snapshot.sales,patch:{notes:'Private'}},
    support:{...snapshot.support,text:'Private body'},attention:[{...snapshot.attention[0],text:'Private incoming body',reviewNotes:'Private staff note',providerMessageId:'501',botDigest:'private-token-hash'}]});
  const output=await getRelationshipOutcomes(operator);expect(output).toEqual(snapshot);expect(JSON.stringify(output)).not.toMatch(/Private|secret-chat|providerMessageId|botDigest|private-token-hash/);
 });
 it('includes pending and in-progress fulfillment cases as metadata-only attention',async()=>{
  for(const status of ['pending','in_progress']){
    m.rpc.mockResolvedValueOnce({...snapshot,backlog:{...snapshot.backlog,fulfillmentCases:2},attention:[{kind:'fulfillment_case',id,customerId:'maya',customerName:'Maya',referenceId:id,replyStatus:null,status,reasonCode:null,createdAt:snapshot.asOf,summary:'Private exception evidence'}]});
    const result=await getRelationshipOutcomes(operator);expect(result.backlog.fulfillmentCases).toBe(2);expect(result.attention[0]).toMatchObject({kind:'fulfillment_case',status,referenceId:id,replyStatus:null,reasonCode:null});expect(JSON.stringify(result)).not.toContain('Private exception evidence');
  }
 });
 it('rejects oversized attention, malformed counts, unknown reason codes and inconsistent windows',async()=>{
  for(const bad of [{...snapshot,attention:Array(6).fill(snapshot.attention[0])},{...snapshot,sales:{completedOrders:-1}},{...snapshot,sales:{completedOrders:Number.MAX_SAFE_INTEGER+1}},
    {...snapshot,attention:[{...snapshot.attention[0],reasonCode:'raw private customer content'}]},{...snapshot,windowStart:'2026-10-28T21:00:00Z'}]){
    m.rpc.mockResolvedValueOnce(bad);await expect(getRelationshipOutcomes(operator)).rejects.toMatchObject({code:'INTERNAL_ERROR'});
  }
 });
 it('keeps historical results readable with all send flags disabled, and surfaces DB failures',async()=>{
  for(const flag of ['AMBASSADORS_DURABLE_WORKFLOWS_ENABLED','AMBASSADORS_OPERATOR_REPLIES_ENABLED','AMBASSADORS_LOCAL_TELEGRAM_ENABLED'])vi.stubEnv(flag,'false');
  expect(await getRelationshipOutcomes(operator)).toEqual(snapshot);m.rpc.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(getRelationshipOutcomes(operator)).rejects.toThrow('database unavailable');
 });
});
