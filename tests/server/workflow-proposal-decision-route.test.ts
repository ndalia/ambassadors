import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',isDbConfigured:()=>true,rpc:m.rpc}));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { POST } from '../../src/app/api/v1/workflows/[id]/proposal-decisions/route';
const origin='http://127.0.0.1:3000';
const input={expectedRevision:2,idempotencyKey:'workflow-keep-paused-personalized_followup-r2'};
const receipt={id:'11111111-1111-4111-8111-111111111111',proposalId:'personalized_followup-enable-r2',workflowId:'personalized_followup',expectedRevision:2,decision:'kept_paused',actorId:'manager_demo',scope:'organization',createdAt:'2026-10-29T00:00:00Z',evidence:{asOf:'2026-10-29T00:00:00Z',periodHours:24,completedPurchases:3,permittingCustomers:2}};
function request(body:unknown=input,persona:string|null='manager_demo',extra:Record<string,string>={},query=''){
 return new Request(origin+'/api/v1/workflows/personalized_followup/proposal-decisions'+query,{method:'POST',headers:{origin,'content-type':'application/json',...(persona?{cookie:issueSession(persona).cookie.split(';')[0]!}:{}),...extra},body:JSON.stringify(body)});
}
const params={params:Promise.resolve({id:'personalized_followup'})};
beforeEach(()=>{
 vi.resetAllMocks();for(const [key,value] of Object.entries({AMBASSADORS_AUTH_MODE:'local',AMBASSADORS_LOCAL_DEMO:'true',AMBASSADORS_APP_ORIGIN:origin,AMBASSADORS_SESSION_SECRET:'a'.repeat(48)}))vi.stubEnv(key,value);
 m.rpc.mockResolvedValue(receipt);
});
afterEach(()=>vi.unstubAllEnvs());
describe('workflow proposal decision boundary',()=>{
 it('records and replays the fixed keep-paused action using only server-owned authority',async()=>{
  for(let n=0;n<2;n++){const response=await POST(request(),params);expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,data:receipt});}
  expect(m.rpc).toHaveBeenCalledTimes(2);expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_decide',{p_org:'northline',p_actor:'manager_demo',p_id:'personalized_followup',p_expected_revision:2,p_key:input.idempotencyKey});
 });
 it('requires Manager authentication and the configured local same origin',async()=>{
  for(const persona of ['operator_demo','maya',null])expect((await POST(request(input,persona),params)).status).toBe(403);
  const invalidHeaders:Record<string,string>[]=[{origin:'https://evil.invalid'},{host:'evil.invalid'},{'content-type':'text/plain'}];
  for(const headers of invalidHeaders)expect((await POST(request(input,'manager_demo',headers),params)).status).toBe(headers['content-type']?400:403);
  const paused=request();vi.stubEnv('AMBASSADORS_LOCAL_DEMO','false');expect((await POST(paused,params)).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('rejects query, unknown workflow, malformed body and caller-supplied authority before RPC',async()=>{
  for(const query of ['?extra=1','?id=personalized_followup','?expectedRevision=2&expectedRevision=2'])expect((await POST(request(input,'manager_demo',{},query),params)).status).toBe(400);
  expect((await POST(request(),{params:Promise.resolve({id:'shipment_delay_update'})})).status).toBe(400);
  for(const invalid of [{...input,expectedRevision:0},{...input,expectedRevision:2.5},{...input,expectedRevision:2_147_483_648},{...input,expectedRevision:'2'},{expectedRevision:2,idempotencyKey:'short'},
   ...['proposalId','decision','actorId','orgId','customerId','scope','evidence','enabled'].map(field=>({...input,[field]:'forged'}))])expect((await POST(request(invalid),params)).status).toBe(400);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('maps a changed-key-payload conflict and fails closed on malformed or cross-bound receipts',async()=>{
  expect((await POST(request(),params)).status).toBe(200);
  m.rpc.mockRejectedValueOnce(new AppError('CONFLICT','The saved key belongs to another revision.'));
  expect((await POST(request({...input,expectedRevision:3}),params)).status).toBe(409);
  expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_proposal_decide',expect.objectContaining({p_expected_revision:3,p_key:input.idempotencyKey}));
  for(const invalid of [{...receipt,proposalId:'wrong'},{...receipt,workflowId:'purchase_confirmation',proposalId:'purchase_confirmation-enable-r2'},
   {...receipt,expectedRevision:3,proposalId:'personalized_followup-enable-r3'},{...receipt,actorId:'operator_demo'},{...receipt,scope:'customer'},
   {...receipt,evidence:{...receipt.evidence,completedPurchases:-1}},{...receipt,evidence:{...receipt.evidence,contactId:'private'}},{...receipt,rawSecret:'private'}]){
   m.rpc.mockResolvedValueOnce(invalid);const response=await POST(request(),params);expect(response.status).toBe(500);expect(JSON.stringify(await response.json())).not.toContain('private');
  }
 });
 it('accepts loopback forwarding but denies public request URLs even with a forged loopback Host',async()=>{
  const original=request();const headers=new Headers(original.headers);headers.set('host','127.0.0.1:3000');
  expect((await POST(new Request('http://localhost:3000/api/v1/workflows/personalized_followup/proposal-decisions',{method:'POST',headers,body:JSON.stringify(input)}),params)).status).toBe(200);
  m.rpc.mockClear();
  expect((await POST(new Request('https://public.invalid/api/v1/workflows/personalized_followup/proposal-decisions',{method:'POST',headers,body:JSON.stringify(input)}),params)).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
});
