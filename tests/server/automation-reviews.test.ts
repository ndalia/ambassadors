import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID:'northline', isDbConfigured: () => true, rpc:m.rpc }));
import { issueSession } from '../../src/server/auth';
import { GET as list } from '../../src/app/api/v1/automation-reviews/route';
import { GET as detail } from '../../src/app/api/v1/automation-reviews/[sourceKind]/[sourceId]/route';
import { POST as acknowledge } from '../../src/app/api/v1/automation-reviews/[sourceKind]/[sourceId]/acknowledge/route';
const origin='http://127.0.0.1:3000'; const sourceId='11111111-1111-4111-8111-111111111111'; const receiptId='22222222-2222-4222-8222-222222222222';
const params={ params:Promise.resolve({sourceKind:'merchant_notification',sourceId}) };
const item={sourceKind:'merchant_notification',sourceId,sourceVersion:3,customerId:'maya',customerName:'Maya',reviewPhase:'delivery',reviewHistory:[],workflowId:'purchase_confirmation',state:'needs_attention',effectiveOutcome:null,step:'done',attempt:1,reasonCode:'PROVIDER_OUTCOME_UNKNOWN',taskId:null,taskVersion:null,reasoningReceiptId:null,deliveryReceiptId:null,createdAt:'2026-10-29T00:00:00Z',updatedAt:'2026-10-29T00:00:00Z',review:{version:0,status:'unreviewed',receiptId:null,notes:null,reviewedBy:null,reviewedAt:null,canAcknowledge:true,blockedReason:null}};
const receipt={id:receiptId,sourceKind:'merchant_notification',sourceId,sourceVersion:3,customerId:'maya',reviewPhase:'delivery',reviewVersion:1,notes:'Reviewed provider evidence.',reviewedBy:'manager_demo',reviewedAt:'2026-10-29T00:00:00Z'};
const payload={expectedSourceVersion:3,expectedReviewVersion:0,notes:' Reviewed provider evidence. ',idempotencyKey:'review-command-001'};
function req(path:string, persona='manager_demo', method='GET', body?:unknown, extra:Record<string,string>={}) { return new Request(origin+path,{method,headers:{cookie:issueSession(persona).cookie.split(';')[0]!,...(method==='POST'?{origin,'content-type':'application/json'}:{}),...extra},...(body===undefined?{}:{body:JSON.stringify(body)})}); }
const endpoint=`/api/v1/automation-reviews/merchant_notification/${sourceId}`;
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv('AMBASSADORS_AUTH_MODE','local');vi.stubEnv('AMBASSADORS_LOCAL_DEMO','true');vi.stubEnv('AMBASSADORS_APP_ORIGIN',origin);vi.stubEnv('AMBASSADORS_SESSION_SECRET','a'.repeat(48));vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED','false');
  m.rpc.mockImplementation(async(name:string)=>name.endsWith('_list')?{customerId:null,filter:'unreviewed',counts:{needsReview:1,reviewedAttention:0,activity:1},total:1,limit:50,items:[item]}:name.endsWith('_get')?item:receipt);});
afterEach(()=>vi.unstubAllEnvs());
describe('automation reviews',()=>{
  it('reads scoped metadata even when transport is disabled and returns only allowed projection',async()=>{
    m.rpc.mockResolvedValueOnce({customerId:'maya',filter:'all',counts:{needsReview:1,reviewedAttention:0,activity:1},total:1,limit:50,items:[{...item,contactId:'secret',review:{...item.review,providerToken:'secret'}}]});
    const response=await list(req('/api/v1/automation-reviews?customerId=maya&filter=all'));expect(response.status).toBe(200);expect(JSON.stringify(await response.json())).not.toContain('secret');
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_automation_reviews_list',{p_org:'northline',p_actor:'manager_demo',p_customer:'maya',p_filter:'all'});
  });
  it('requires staff for reads and manager plus same origin for acknowledgement',async()=>{
    expect((await list(req('/api/v1/automation-reviews','maya'))).status).toBe(403);
    expect((await acknowledge(req(endpoint+'/acknowledge','operator_demo','POST',payload),params)).status).toBe(403);
    expect((await acknowledge(req(endpoint+'/acknowledge','manager_demo','POST',payload,{origin:'https://evil.invalid'}),params)).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('lets operators see the same actionable count with read-only controls',async()=>{
    m.rpc.mockResolvedValueOnce({customerId:null,filter:'unreviewed',counts:{needsReview:1,reviewedAttention:0,activity:1},total:1,limit:50,items:[{...item,review:{...item.review,canAcknowledge:false,blockedReason:'MANAGER_REQUIRED'}}]});
    const response=await list(req('/api/v1/automation-reviews','operator_demo')); expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({counts:{needsReview:1},items:[{review:{canAcknowledge:false}}]});
  });
  it('rejects unknown, duplicate or malformed filters and mutation fields before RPC',async()=>{
    for(const suffix of ['?filter=unknown','?filter=all&filter=all','?customerId=','?extra=1']) expect((await list(req('/api/v1/automation-reviews'+suffix))).status).toBe(400);
    for(const invalid of [{...payload,expectedReviewVersion:1},{...payload,notes:'short'},{...payload,customerId:'jordan'},{...payload,reviewPhase:'reasoning'},{...payload,expectedSourceVersion:0}]) expect((await acknowledge(req(endpoint+'/acknowledge','manager_demo','POST',invalid),params)).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('returns an immutable receipt and leaves current state to a separate read',async()=>{
    const response=await acknowledge(req(endpoint+'/acknowledge','manager_demo','POST',payload),params);expect(response.status).toBe(200);expect((await response.json()).data).toEqual(receipt);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_automation_reviews_acknowledge',{p_org:'northline',p_actor:'manager_demo',p_source_kind:'merchant_notification',p_source_id:sourceId,p_expected_source_version:3,p_expected_review_version:0,p_notes:'Reviewed provider evidence.',p_key:'review-command-001'});
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it('treats mismatched read identity and unverifiable post-write result as internal errors',async()=>{
    m.rpc.mockResolvedValueOnce({...item,sourceId:receiptId});expect((await detail(req(endpoint),params)).status).toBe(500);
    m.rpc.mockResolvedValueOnce({...receipt,customerId:'',sourceId:receiptId});expect((await acknowledge(req(endpoint+'/acknowledge','manager_demo','POST',payload),params)).status).toBe(500);
    m.rpc.mockResolvedValueOnce({...receipt,reviewPhase:'unknown'});expect((await acknowledge(req(endpoint+'/acknowledge','manager_demo','POST',payload),params)).status).toBe(500);
  });
  it('accepts earlier phase history while validating source, customer, uniqueness and current review',async()=>{
    const prior={...receipt,reviewPhase:'reasoning'};
    m.rpc.mockResolvedValueOnce({...item,reviewHistory:[prior]}); expect((await detail(req(endpoint),params)).status).toBe(200);
    for(const history of [[{...prior,customerId:'jordan'}],[{...prior,sourceId:receiptId}],[prior,{...prior,id:sourceId}]]) {
      m.rpc.mockResolvedValueOnce({...item,reviewHistory:history});expect((await detail(req(endpoint),params)).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({...item,reviewHistory:[receipt]});expect((await detail(req(endpoint),params)).status).toBe(500);
    m.rpc.mockResolvedValueOnce({...item,reviewHistory:[receipt],review:{version:1,status:'acknowledged',receiptId:receipt.id,notes:receipt.notes,reviewedBy:receipt.reviewedBy,reviewedAt:receipt.reviewedAt,canAcknowledge:false,blockedReason:'ALREADY_ACKNOWLEDGED'}});
    expect((await detail(req(endpoint),params)).status).toBe(200);
  });
  it('shows an unknown Telegram refresh attempt count without inventing one',async()=>{
    const refresh={...item,sourceKind:'telegram_refresh',workflowId:'recommendation_refresh',attempt:null};
    m.rpc.mockResolvedValueOnce(refresh);
    const response=await detail(req(`/api/v1/automation-reviews/telegram_refresh/${sourceId}`),{params:Promise.resolve({sourceKind:'telegram_refresh',sourceId})});
    expect(response.status).toBe(200);expect((await response.json()).data.attempt).toBeNull();
  });
  it('accepts manual experiences only with their exact workflow identity and recorded attempts',async()=>{
    const manual={...item,sourceKind:'manual_experience',workflowId:'customer_experience',attempt:2};
    const route={params:Promise.resolve({sourceKind:'manual_experience',sourceId})};
    const path=`/api/v1/automation-reviews/manual_experience/${sourceId}`;
    m.rpc.mockResolvedValueOnce(manual);expect((await detail(req(path),route)).status).toBe(200);
    for(const invalid of [{...manual,workflowId:'personalized_followup'},{...manual,attempt:null},{...item,workflowId:'customer_experience'}]) {
      m.rpc.mockResolvedValueOnce(invalid);expect((await detail(req(path),route)).status).toBe(500);
    }
  });
  it('accepts transactional delay jobs under their canonical or merchant queue review authority',async()=>{
    const delay={...item,sourceKind:'purchase_workflow',workflowId:'shipment_delay_update'};
    const route={params:Promise.resolve({sourceKind:'purchase_workflow',sourceId})};
    m.rpc.mockResolvedValueOnce(delay);
    expect((await detail(req(`/api/v1/automation-reviews/purchase_workflow/${sourceId}`),route)).status).toBe(200);
    m.rpc.mockResolvedValueOnce({...delay,sourceKind:'merchant_notification'});
    expect((await detail(req(endpoint),params)).status).toBe(200);
    m.rpc.mockResolvedValueOnce({...delay,sourceKind:'merchant_notification',workflowId:'shipment_recovery_offer'});
    expect((await detail(req(endpoint),params)).status).toBe(500);
  });
});
