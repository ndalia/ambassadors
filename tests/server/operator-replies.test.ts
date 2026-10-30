import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',isDbConfigured:()=>true,rpc:m.rpc}));
import { POST as reviewResponse } from '../../src/app/api/v1/customer-replies/[id]/response/review/route';
import { GET,POST } from '../../src/app/api/v1/customer-replies/[id]/response/route';
import { createOperatorReplyProcessor } from '../../src/server/notifications/operator-reply-telegram';
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
const origin='http://127.0.0.1:3000',id='11111111-1111-4111-8111-111111111111',responseId='22222222-2222-4222-8222-222222222222',contactId='33333333-3333-4333-8333-333333333333';
const token='123456789:'+'A'.repeat(40),botDigest=createHash('sha256').update(token).digest('hex');
const body={text:'  We can help with this.\n ',expectedReplyVersion:2,idempotencyKey:'operator-response-001'};
const response={id:responseId,replyId:id,customerId:'maya',text:body.text,status:'running',createdBy:'operator_demo',createdAt:'2026-10-28T00:00:00Z',updatedAt:'2026-10-28T00:00:00Z',acceptedAt:null,reasonCode:null};
const context={params:Promise.resolve({id})};
const reviewState={version:0,status:'unreviewed',notes:null,reviewedBy:null,reviewedAt:null,canAcknowledge:false,blockedReason:'NOT_UNCERTAIN'};
function request(payload?:unknown,role:'operator_demo'|'manager_demo'|'maya'='operator_demo'){
  return new Request(`${origin}/api/v1/customer-replies/${id}/response`,{method:payload?'POST':'GET',headers:{origin,cookie:issueSession(role).cookie.split(';')[0]!,...(payload?{'content-type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
}
beforeEach(()=>{vi.resetAllMocks();for(const [key,value] of Object.entries({AMBASSADORS_AUTH_MODE:'local',AMBASSADORS_LOCAL_DEMO:'true',AMBASSADORS_LOCAL_TELEGRAM_ENABLED:'true',AMBASSADORS_OPERATOR_REPLIES_ENABLED:'true',AMBASSADORS_CUSTOMER_REPLIES_ENABLED:'true',AMBASSADORS_DURABLE_WORKFLOWS_ENABLED:'true',AMBASSADORS_APP_ORIGIN:origin,AMBASSADORS_SESSION_SECRET:'operator-response-test-secret-at-least-32-chars',TELEGRAM_BOT_TOKEN:token}))vi.stubEnv(key,value);
 m.rpc.mockImplementation(async(name:string)=>name.endsWith('_get')?{replyId:id,replyVersion:2,customerId:'maya',canRespond:true,blockedReason:null,review:reviewState,response:{...response,chatId:'private',messageId:'501'}}:{...response,status:'queued',chatId:'private',messageId:'501'});
});
afterEach(()=>vi.unstubAllEnvs());
describe('operator response HTTP boundary',()=>{
 it('queues exact plain text with only source/version/key and server bot digest',async()=>{
  const result=await POST(request(body),context);expect(result.status).toBe(200);const data=(await result.json()).data;
  expect(data.text).toBe(body.text);expect(JSON.stringify(data)).not.toMatch(/chatId|messageId|private/);
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_reply_response_enqueue',{p_org:'northline',p_actor:'operator_demo',p_reply:id,p_expected_version:2,p_text:body.text,p_key:body.idempotencyKey,p_bot_digest:botDigest});
 });
 it('denies managers/customers, arbitrary destinations and cross-origin mutations',async()=>{
  expect((await POST(request(body,'manager_demo'),context)).status).toBe(403);expect((await POST(request(body,'maya'),context)).status).toBe(403);
  for(const extra of [{chatId:'123'},{customerId:'jordan'},{parse_mode:'HTML'},{replyMessageId:'44'}])expect((await POST(request({...body,...extra}),context)).status).toBe(400);
  for(const text of ['  ','x'.repeat(4097)])expect((await POST(request({...body,text}),context)).status).toBe(400);
  const req=request(body),headers=new Headers(req.headers);headers.set('origin','https://evil.invalid');expect((await POST(new Request(req,{headers}),context)).status).toBe(403);expect(m.rpc).not.toHaveBeenCalled();
 });
 it('retains safe delivery history while sending is off and managers remain read-only',async()=>{
  vi.stubEnv('AMBASSADORS_OPERATOR_REPLIES_ENABLED','false');const result=await GET(request(),context);expect(result.status).toBe(200);const data=(await result.json()).data;expect(data.canRespond).toBe(false);expect(data.response.id).toBe(responseId);expect(data.response).not.toHaveProperty('chatId');
  expect((await POST(request(body),context)).status).toBe(503);vi.stubEnv('AMBASSADORS_OPERATOR_REPLIES_ENABLED','true');
  const manager=await GET(request(undefined,'manager_demo'),context);expect((await manager.json()).data.canRespond).toBe(false);
 });
 it('blocks queue creation under the global Telegram switch and retains coded history access',async()=>{
  vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED','false');expect((await POST(request(body),context)).status).toBe(503);expect(m.rpc).not.toHaveBeenCalled();
  const workspace=await GET(request(),context);expect((await workspace.json()).data).toMatchObject({canRespond:false,blockedReason:'TRANSPORT_DISABLED'});
  const manager=await GET(request(undefined,'manager_demo'),context);expect((await manager.json()).data.blockedReason).toBe('OPERATOR_REQUIRED');
 });
 it('surfaces source version/replay conflicts without another effect',async()=>{
  m.rpc.mockRejectedValueOnce(new AppError('CONFLICT','A response already exists.'));expect((await POST(request({...body,idempotencyKey:'another-response-key'}),context)).status).toBe(409);expect(m.rpc).toHaveBeenCalledOnce();
 });
});
describe('manager investigation acknowledgment',()=>{
 const reviewBody={expectedReviewVersion:0,notes:'  Investigated the uncertain provider outcome.  ',idempotencyKey:'response-review-001'};
 const uncertainWorkspace={replyId:id,replyVersion:2,customerId:'maya',canRespond:false,blockedReason:'RESPONSE_EXISTS',response:{...response,status:'needs_attention',reasonCode:'PROVIDER_OUTCOME_UNKNOWN'},
  review:{...reviewState,canAcknowledge:true,blockedReason:null}};
 function saved(){return{...uncertainWorkspace,review:{version:1,status:'acknowledged',notes:reviewBody.notes.trim(),reviewedBy:'manager_demo',reviewedAt:'2026-10-28T00:01:00Z',canAcknowledge:false,blockedReason:'ALREADY_ACKNOWLEDGED'},chatId:'private destination',providerEvidence:'private proof'};}
 it('records only trimmed manager review with separate version and no provider configuration',async()=>{
  for(const flag of ['AMBASSADORS_OPERATOR_REPLIES_ENABLED','AMBASSADORS_LOCAL_TELEGRAM_ENABLED','AMBASSADORS_CUSTOMER_REPLIES_ENABLED','AMBASSADORS_DURABLE_WORKFLOWS_ENABLED'])vi.stubEnv(flag,'false');
  vi.stubEnv('TELEGRAM_BOT_TOKEN','');m.rpc.mockResolvedValue(saved());
  const result=await reviewResponse(request(reviewBody,'manager_demo'),context);expect(result.status).toBe(200);const data=(await result.json()).data;
  expect(data.response.status).toBe('needs_attention');expect(data.review).toMatchObject({version:1,status:'acknowledged',notes:reviewBody.notes.trim()});expect(data.canRespond).toBe(false);
  expect(JSON.stringify(data)).not.toMatch(/private destination|private proof|chatId|providerEvidence/);
  expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_customer_reply_response_review',{p_org:'northline',p_actor:'manager_demo',p_reply:id,p_expected_review_version:0,p_notes:reviewBody.notes.trim(),p_key:reviewBody.idempotencyKey});
 });
 it('rejects operator/customer roles and malformed review bodies before the RPC',async()=>{
  for(const role of ['operator_demo','maya'] as const)expect((await reviewResponse(request(reviewBody,role),context)).status).toBe(403);
  for(const invalid of [{...reviewBody,expectedReviewVersion:1},{...reviewBody,notes:'short'},{...reviewBody,retry:true}])expect((await reviewResponse(request(invalid,'manager_demo'),context)).status).toBe(400);
  const req=request(reviewBody,'manager_demo'),headers=new Headers(req.headers);headers.set('origin','https://evil.invalid');expect((await reviewResponse(new Request(req,{headers}),context)).status).toBe(403);
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('preserves exact replay snapshots and surfaces changed-command or known-proof conflicts',async()=>{
  m.rpc.mockResolvedValue(saved());const first=(await (await reviewResponse(request(reviewBody,'manager_demo'),context)).json()).data;
  const replay=(await (await reviewResponse(request(reviewBody,'manager_demo'),context)).json()).data;expect(replay).toEqual(first);
  m.rpc.mockRejectedValueOnce(new AppError('CONFLICT','Terminal evidence committed first.'));expect((await reviewResponse(request(reviewBody,'manager_demo'),context)).status).toBe(409);
  m.rpc.mockRejectedValueOnce(new AppError('CONFLICT','Review command changed.'));expect((await reviewResponse(request({...reviewBody,notes:'Different manager investigation notes.'},'manager_demo'),context)).status).toBe(409);
  expect(m.rpc.mock.calls.every(call=>call[0]==='ambassadors_local_customer_reply_response_review')).toBe(true);
 });
 it('retains review metadata and projects terminal evidence supplied by public workspace reads',async()=>{
  m.rpc.mockResolvedValue({...saved(),response:{...response,status:'accepted',acceptedAt:'2026-10-28T00:02:00Z'},review:{...saved().review,blockedReason:'OUTCOME_KNOWN'}});
  const workspace=(await (await GET(request(undefined,'manager_demo'),context)).json()).data;expect(workspace.response.status).toBe('accepted');expect(workspace.review.status).toBe('acknowledged');expect(workspace.review.canAcknowledge).toBe(false);expect(workspace.review.blockedReason).toBe('OUTCOME_KNOWN');
  m.rpc.mockResolvedValue({...uncertainWorkspace,review:{...reviewState,canAcknowledge:true,blockedReason:null,privateEvidence:'never public'}});
  const operator=(await (await GET(request(),context)).json()).data;expect(operator.review.canAcknowledge).toBe(false);expect(operator.review.blockedReason).toBe('MANAGER_REQUIRED');expect(JSON.stringify(operator)).not.toContain('never public');
 });
});
function fixture(fetchImpl?:typeof fetch){
 let claim:any;const store={
  claim:vi.fn(async(owner:string)=>{claim={response:{...response},owner,fence:1,contactId,contactRevision:3,contactPurpose:'transactional',botDigest,chatId:'987654321',replyMessageId:'501'};return claim;}),
  guard:vi.fn(async()=>claim),reserve:vi.fn(async()=>({...claim,newlyReserved:true})),settle:vi.fn(async(_binding:unknown,outcome:any)=>outcome),
  finish:vi.fn(async()=>({...response,status:'accepted',acceptedAt:'2026-10-28T00:00:01Z'})),
 };
 const resolve=vi.fn(async()=>({id:contactId,revision:3,purpose:'transactional',botDigest,chatId:'987654321'}));
 const transport=fetchImpl??vi.fn(async()=>new Response(JSON.stringify({ok:true,result:{message_id:601,chat:{id:987654321},reply_to_message:{message_id:501}}}),{status:200}));
 const processor=createOperatorReplyProcessor({store,resolveContact:resolve as never,fetchImpl:transport});return{store,resolve,transport,processor};
}
describe('durable plain Telegram operator responses',()=>{
 it('reserves and rechecks before sending the original thread target with no fallback/formatting',async()=>{
  const f=fixture();expect(await f.processor.processNext()).toMatchObject({processed:true,state:'accepted'});
  expect(f.store.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.resolve.mock.invocationCallOrder[0]!);expect(f.resolve).toHaveBeenCalledWith('maya','transactional',{contactId,revision:3});
  const payload=JSON.parse((f.transport as any).mock.calls[0][1].body);expect(payload).toEqual({chat_id:'987654321',text:body.text,reply_parameters:{message_id:501,allow_sending_without_reply:false}});
  expect(f.store.settle).toHaveBeenCalledWith(expect.anything(),{status:'accepted',messageId:'601',errorCode:null});expect(f.store.settle.mock.invocationCallOrder[0]).toBeLessThan(f.store.finish.mock.invocationCallOrder[0]!);
 });
 it('never sends on reservation replay or current contact/policy loss',async()=>{
  const replay=fixture();replay.store.reserve.mockImplementation(async()=>({...await replay.store.guard(),newlyReserved:false}));await replay.processor.processNext();expect(replay.transport).not.toHaveBeenCalled();
  const changed=fixture();changed.resolve.mockResolvedValue(null as never);await changed.processor.processNext();expect(changed.transport).not.toHaveBeenCalled();expect(changed.store.settle).toHaveBeenCalledWith(expect.anything(),{status:'failed',messageId:null,errorCode:'CONTACT_CHANGED'});
  const stopped=fixture();stopped.store.guard.mockImplementation(async()=>({...await stopped.store.claim('44444444-4444-4444-8444-444444444444'),response:{...response,status:'skipped'}}));expect((await stopped.processor.processNext()).state).toBe('skipped');expect(stopped.transport).not.toHaveBeenCalled();
 });
 it('records uncertain network/malformed/mismatched targets as unknown and definitive rejection as failed',async()=>{
  const responses=[new Error('network'),new Response('bad json',{status:200}),new Response(JSON.stringify({ok:true,result:{message_id:601,chat:{id:987654321},reply_to_message:{message_id:999}}}),{status:200}),new Response('{}',{status:400})];
  for(const value of responses){const fetcher=vi.fn(async()=>{if(value instanceof Error)throw value;return value;});const f=fixture(fetcher as never);await f.processor.processNext();expect(f.store.settle).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({status:value instanceof Response&&value.status===400?'failed':'unknown'}));expect(fetcher).toHaveBeenCalledOnce();}
 });
 it('rechecks the lease after a slow contact read before any provider request',async()=>{
  const f=fixture();f.resolve.mockImplementation(async()=>{f.store.guard.mockRejectedValueOnce(new AppError('CONFLICT','Lease expired during contact read'));return{id:contactId,revision:3,purpose:'transactional',botDigest,chatId:'987654321'};});
  await expect(f.processor.processNext()).rejects.toMatchObject({code:'CONFLICT'});expect(f.transport).not.toHaveBeenCalled();expect(f.store.settle).not.toHaveBeenCalled();
 });
 it('persists accepted evidence before a lost lease prevents completion, with no new send',async()=>{
  const f=fixture();f.store.finish.mockRejectedValueOnce(new AppError('CONFLICT','Lease lost'));expect(await f.processor.processNext()).toEqual({processed:true,responseId});expect(f.store.settle).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({status:'accepted'}));expect(f.transport).toHaveBeenCalledOnce();
 });
 it('does not claim, reserve or send when Telegram is globally disabled',async()=>{
  const f=fixture();vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED','false');await expect(f.processor.processNext()).rejects.toMatchObject({code:'NOT_CONFIGURED'});
  expect(f.store.claim).not.toHaveBeenCalled();expect(f.store.reserve).not.toHaveBeenCalled();expect(f.transport).not.toHaveBeenCalled();
 });
 it('does not claim while disabled, and never fetches with a different configured bot',async()=>{
  const f=fixture();vi.stubEnv('AMBASSADORS_OPERATOR_REPLIES_ENABLED','false');await expect(f.processor.processNext()).rejects.toMatchObject({code:'NOT_CONFIGURED'});expect(f.store.claim).not.toHaveBeenCalled();vi.stubEnv('AMBASSADORS_OPERATOR_REPLIES_ENABLED','true');
  vi.stubEnv('TELEGRAM_BOT_TOKEN','999999999:'+'B'.repeat(40));await f.processor.processNext();expect(f.transport).not.toHaveBeenCalled();
 });
});
describe('supervised fixed lane dispatch',()=>{
 it('dispatches all seven fixed lane selectors without exposing credentials',()=>{
  const preload=`let calls=[];globalThis.fetch=async url=>{if(new URL(url).pathname.endsWith('/heartbeat'))return new Response(JSON.stringify({ok:true,data:{recorded:true}}),{status:200});calls.push(new URL(url).pathname+new URL(url).search);if(calls.length===7)process.emit('SIGTERM');return new Response(JSON.stringify({ok:true,data:{processed:true}}),{status:200})};process.on('exit',()=>process.stdout.write(JSON.stringify(calls)));`;
  const script=fileURLToPath(new URL('../../scripts/workflow-worker.mjs',import.meta.url));
  const run=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),script],{encoding:'utf8',timeout:5000,env:{...process.env,AMBASSADORS_WORKFLOW_WORKER_TOKEN:'unit-worker-secret-only'}});
  expect(run.status).toBe(0);expect(JSON.parse(run.stdout)).toEqual(['/api/internal/workflows/run?queue=purchase_transactional','/api/internal/workflows/run?queue=purchase_recommendation','/api/internal/workflows/run?queue=customer_reply','/api/internal/workflows/run?queue=recommendation_refresh','/api/internal/workflows/run?queue=merchant_transactional','/api/internal/workflows/run?queue=merchant_recommendation','/api/internal/workflows/run?queue=manual_experience']);expect(run.stdout).not.toContain('unit-worker-secret-only');
 });
});
