import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',isDbConfigured:()=>true,rpc:m.rpc}));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { POST } from '../../src/app/api/v1/workflows/[id]/proposal-activations/route';
import { GET } from '../../src/app/api/v1/workflows/[id]/proposal-activations/outcome/route';
const origin='http://127.0.0.1:3000';const path='/api/v1/workflows/personalized_followup/proposal-activations';
const at='2026-10-29T00:00:00Z';const input={expectedRevision:2,idempotencyKey:'workflow-enable-personalized-followup-intent-001'};
const activation={id:'11111111-1111-4111-8111-111111111111',proposalId:'personalized_followup-enable-r2',workflowId:'personalized_followup',expectedRevision:2,action:'activated',actorId:'manager_demo',scope:'organization',createdAt:at,
 before:{enabled:false,revision:2},after:{enabled:true,revision:3},evidence:{asOf:at,periodHours:24,completedPurchases:3,permittingCustomers:2}};
const command={id:'22222222-2222-4222-8222-222222222222',proposalId:activation.proposalId,workflowId:activation.workflowId,expectedRevision:2,idempotencyKey:input.idempotencyKey,actorId:'manager_demo',scope:'organization',createdAt:at,status:'activated',reasonCode:null,activation};
const params={params:Promise.resolve({id:'personalized_followup'})};
function request(method='POST',body:unknown=input,persona:string|null='manager_demo',query='',extra:Record<string,string>={}){
 return new Request(origin+path+(method==='GET'?'/outcome':'')+query,{method,headers:{...(method==='POST'?{origin,'content-type':'application/json'}:{}),...(persona?{cookie:issueSession(persona).cookie.split(';')[0]!}:{}),...extra},...(method==='POST'?{body:JSON.stringify(body)}:{})});
}
const query=`?expectedRevision=2&idempotencyKey=${input.idempotencyKey}`;
beforeEach(()=>{
 vi.resetAllMocks();for(const [key,value] of Object.entries({AMBASSADORS_AUTH_MODE:'local',AMBASSADORS_LOCAL_DEMO:'true',AMBASSADORS_APP_ORIGIN:origin,AMBASSADORS_SESSION_SECRET:'a'.repeat(48)}))vi.stubEnv(key,value);
 m.rpc.mockImplementation(async(name:string)=>name.endsWith('_outcome')?{command}:command);
});
afterEach(()=>vi.unstubAllEnvs());
describe('workflow proposal activation routes',()=>{
 it('returns a bound positive terminal command and replays only the attributed activation RPC',async()=>{
  for(let n=0;n<2;n++){const response=await POST(request(),params);expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,data:command});}
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_activate',{p_org:'northline',p_actor:'manager_demo',p_id:'personalized_followup',p_expected_revision:2,p_key:input.idempotencyKey});
  expect(m.rpc.mock.calls.every(([name])=>name==='ambassadors_local_workflow_proposal_activate')).toBe(true);
 });
 it.each(['RULE_CHANGED','KEPT_PAUSED','INSUFFICIENT_EVIDENCE'])('returns saved %s not_applied with HTTP200',async(reasonCode)=>{
  const refused={...command,status:'not_applied',reasonCode,activation:null};m.rpc.mockResolvedValueOnce(refused);
  const response=await POST(request(),params);expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,data:refused});
 });
 it('denies non-Managers, missing sessions and cross-origin mutations before RPC',async()=>{
  for(const persona of ['operator_demo','maya',null])expect((await POST(request('POST',input,persona),params)).status).toBe(403);
  for(const extra of [{origin:'https://evil.invalid'},{host:'evil.invalid'},{'sec-fetch-site':'cross-site'}] as Record<string,string>[])expect((await POST(request('POST',input,'manager_demo','',extra),params)).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('rejects every caller authority field, query, unknown workflow and invalid source revision',async()=>{
  for(const suffix of ['?extra=1','?expectedRevision=2'])expect((await POST(request('POST',input,'manager_demo',suffix),params)).status).toBe(400);
  expect((await POST(request(),{params:Promise.resolve({id:'shipment_delay_update'})})).status).toBe(400);
  for(const body of [{...input,expectedRevision:0},{...input,expectedRevision:2.5},{...input,expectedRevision:'2'},{...input,expectedRevision:2_147_483_647},{...input,idempotencyKey:'short'},
   ...['enabled','proposalId','action','actorId','orgId','customerId','evidence','before','after'].map(field=>({...input,[field]:'forged'}))])expect((await POST(request('POST',body),params)).status).toBe(400);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('keeps generic errors unresolved and never silently activates through the manual update endpoint',async()=>{
  for(const error of [new AppError('CONFLICT','Isolation or saved-key binding conflict.'),new Error('Capability unavailable')]){
   m.rpc.mockRejectedValueOnce(error);const response=await POST(request(),params);expect(response.status).toBe(error instanceof AppError?409:500);
   expect((await response.json()).ok).toBe(false);
  }
  expect(m.rpc).toHaveBeenCalledTimes(2);expect(m.rpc.mock.calls.every(([name])=>name==='ambassadors_local_workflow_proposal_activate')).toBe(true);
 });
 it('fails closed on positive or negative command key/source/status and receipt mismatches',async()=>{
  for(const invalid of [{...command,idempotencyKey:'another-valid-key'},{...command,proposalId:'wrong'},
   {...command,workflowId:'purchase_confirmation'},{...command,expectedRevision:3},{...command,actorId:'operator_demo'},{...command,scope:'customer'},
   {...command,activation:null},{...command,reasonCode:'RULE_CHANGED'},{...command,status:'not_applied',reasonCode:null,activation:null},
   {...command,status:'not_applied',reasonCode:'RULE_CHANGED'},{...command,activation:{...activation,after:{enabled:true,revision:4}}},
   {...command,activation:{...activation,evidence:{...activation.evidence,rawContact:'private'}}}]){
   m.rpc.mockResolvedValueOnce(invalid);const response=await POST(request(),params);expect(response.status).toBe(500);expect(JSON.stringify(await response.json())).not.toContain('private');
  }
 });
 it('permits Manager and Operator outcome reads without accepting caller-selected command ownership',async()=>{
  for(const persona of ['manager_demo','operator_demo']){const response=await GET(request('GET',undefined,persona,query),params);expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,data:{command}});}
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_activation_outcome',{p_org:'northline',p_id:'personalized_followup',p_expected_revision:2,p_key:input.idempotencyKey});
  expect(m.rpc.mock.calls.every(([,args])=>!('p_actor' in args))).toBe(true);
  for(const persona of ['maya',null])expect((await GET(request('GET',undefined,persona,query),params)).status).toBe(403);
  expect(m.rpc).toHaveBeenCalledTimes(2);
 });
 it('returns null outcome without inventing a terminal refusal and validates exact-key positive and negative proof',async()=>{
  m.rpc.mockResolvedValueOnce({command:null});const response=await GET(request('GET',undefined,'operator_demo',query),params);
  expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,data:{command:null}});
  const refused={...command,status:'not_applied',reasonCode:'KEPT_PAUSED',activation:null};m.rpc.mockResolvedValueOnce({command:refused});
  expect((await (await GET(request('GET',undefined,'operator_demo',query),params)).json()).data.command).toEqual(refused);
  for(const invalid of [{},{command:null,extra:true},{command:{...command,idempotencyKey:'another-valid-key'}},{command:{...command,expectedRevision:3}}]){
   m.rpc.mockResolvedValueOnce(invalid);expect((await GET(request('GET',undefined,'operator_demo',query),params)).status).toBe(500);
  }
 });
 it('requires canonical decimal revision and exactly one bounded key with no additional outcome query',async()=>{
  for(const suffix of ['', '?expectedRevision=2',`?idempotencyKey=${input.idempotencyKey}`,query+'&extra=1',query+'&expectedRevision=2',query+'&idempotencyKey=another-valid-key',query+'&actorId=manager_demo'])expect((await GET(request('GET',undefined,'manager_demo',suffix),params)).status).toBe(400);
  for(const value of ['0','-1','02','2.0','2e0','%2B2','%202','2147483647','999999999999999999999999'])expect((await GET(request('GET',undefined,'manager_demo',`?expectedRevision=${value}&idempotencyKey=${input.idempotencyKey}`),params)).status).toBe(400);
  expect((await GET(request('GET',undefined,'manager_demo','?expectedRevision=2&idempotencyKey=short'),params)).status).toBe(400);
  expect((await GET(request('GET',undefined,'manager_demo',query),{params:Promise.resolve({id:'unknown'})})).status).toBe(400);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('applies local URL/Host boundaries to both routes and allows Next loopback normalization',async()=>{
  for(const method of ['POST','GET']){
   const original=request(method,input,'manager_demo',method==='GET'?query:'');const headers=new Headers(original.headers);headers.set('host','127.0.0.1:3000');
   const suffix=method==='GET'?'/outcome'+query:'';const options={method,headers,...(method==='POST'?{body:JSON.stringify(input)}:{})};
   const normalized=new Request('http://localhost:3000'+path+suffix,options);
   expect((await (method==='POST'?POST(normalized,params):GET(normalized,params))).status).toBe(200);
   m.rpc.mockClear();const external=new Request('http://public.invalid'+path+suffix,options);
   expect((await (method==='POST'?POST(external,params):GET(external,params))).status).toBe(403);expect(m.rpc).not.toHaveBeenCalled();
  }
 });
});
