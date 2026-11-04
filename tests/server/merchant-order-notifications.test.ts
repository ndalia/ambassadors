import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), status: vi.fn(), customer: vi.fn(), contact: vi.fn(), create: vi.fn(), advance: vi.fn(), task: vi.fn(), reasoning: vi.fn(), generate: vi.fn(), preview: vi.fn(), send: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID:'northline', isDbConfigured: () => true, rpc:m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer:m.customer }));
vi.mock('../../src/server/agents/customer-agent', () => ({ createTask:m.create, advanceTask:m.advance, getTask:m.task }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getOptionalTaskReasoning:m.reasoning, generateTaskReasoning:m.generate }));
vi.mock('../../src/server/notifications/telegram-contacts', () => ({ resolveTelegramContact:m.contact }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus:m.status, getPreview:m.preview, send:m.send }) }));
import { processNextMerchantOrderNotification } from '../../src/server/agents/merchant-order-notifications';
const ids = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555'];
const date = '2026-10-28T12:00:00Z';
const fact = { id:ids[1], customerId:'maya', externalOrderId:'merchant-one', productId:'denim', productName:'Denim', quantity:2, paidTotalCents:4400, currency:'USD', source:'merchant_reported', occurredAt:date, receivedAt:date };
const task = { id:ids[2], state:'input_required', version:2, stale:false, checkpoint:{step:'proposals_ready'} };
const ready = { id:ids[3], status:'ready', taskVersion:2, result:{candidateRationales:[{productId:'one'}]} };
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetAllMocks(); });
function setup(workflowId:'purchase_confirmation'|'personalized_followup'|'shipment_delay_update', checkpoint:Record<string,unknown> = {}) {
  for(const [key,value] of Object.entries({ AMBASSADORS_AUTH_MODE:'local', AMBASSADORS_LOCAL_DEMO:'true', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED:'true', AMBASSADORS_APP_ORIGIN:'http://localhost:3000', TELEGRAM_BOT_TOKEN:'test-telegram', OPENAI_API_KEY:'test-key' })) vi.stubEnv(key,value);
  const digest = createHash('sha256').update('test-telegram').digest('hex'); let claim:any;
  m.status.mockReturnValue({enabled:true,configured:true}); m.customer.mockResolvedValue({id:'maya',name:'Maya',consented:true});
  m.contact.mockResolvedValue({ id:ids[4], revision:1, purpose:'transactional_and_proactive', botDigest:digest, chatId:'12345' });
  m.rpc.mockImplementation(async (name:string,args:any) => {
    const claimAt = Date.now();
    if(name.endsWith('_claim')||name.endsWith('_claim_lane')) return claim={ notification:{ id:ids[0],customerId:'maya',purchaseFactId:ids[1],workflowId,
      ...(workflowId==='shipment_delay_update'?{sourceDelayId:'66666666-6666-4666-8666-666666666666'}:{}),
      state:'running',step:'preparing',version:1,attempt:1,reasonCode:null,taskId:null,taskVersion:null,reasoningReceiptId:null,deliveryReceiptId:null,createdAt:date,updatedAt:date },
      purchase:workflowId==='shipment_delay_update'?{...fact,occurredAt:new Date(claimAt-2*86400000).toISOString()}:fact,
      ...(workflowId==='shipment_delay_update'?{delay:{id:'66666666-6666-4666-8666-666666666666',customerId:'maya',purchaseFactId:fact.id,
        externalOrderId:fact.externalOrderId,productName:fact.productName,occurredAt:new Date(claimAt-1000).toISOString(),
        receivedAt:new Date(claimAt).toISOString(),expiresAt:new Date(claimAt+86400000-1000).toISOString(),notificationId:ids[0]}}:{}),
      owner:args.p_owner,fence:1,leaseExpiresAt:date,contactId:ids[4],contactRevision:1,contactPurpose:'transactional_and_proactive',botDigest:digest,taskKey:'task-key',reasoningKey:'model-key',deliveryKey:'send-key',checkpoint:{...checkpoint} };
    if(name.endsWith('_guard')) return claim;
    if(name.endsWith('_checkpoint')) {claim={...claim,checkpoint:{...claim.checkpoint,...args.p_checkpoint}};return claim;}
    if(name.endsWith('_confirmation_reserve')) return {...claim,reservationId:ids[3],newlyReserved:true};
    if(name.endsWith('_confirmation_settle')) return claim.notification;
    if(name.endsWith('_finish')) return {state:args.p_state};
    throw new Error(name);
  });
  m.create.mockResolvedValue(task);m.task.mockResolvedValue(task);m.reasoning.mockResolvedValue(ready);m.preview.mockResolvedValue({productCards:[{productId:'one'}]});m.send.mockResolvedValue({id:ids[3],status:'accepted'});
}
describe('merchant order notification worker', () => {
  it.each([['purchase_confirmation','transactional'],['shipment_delay_update','transactional'],['personalized_followup','recommendation']] as const)('claims %s only in fixed %s lane with stable keys',async(workflow,lane)=>{
    setup(workflow);const transport=vi.fn(async()=>new Response(JSON.stringify({ok:true,result:{message_id:42,chat:{id:12345}}}),{status:200}));vi.stubGlobal('fetch',transport);
    expect(await processNextMerchantOrderNotification(lane)).toMatchObject({processed:true,state:'accepted'});
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_claim_lane',{p_owner:expect.any(String),p_lease_seconds:120,p_lane:lane});
    expect(m.rpc.mock.calls.some(([name])=>name==='ambassadors_local_merchant_order_claim')).toBe(false);
    if(lane==='transactional')for(const mock of [m.create,m.advance,m.task,m.reasoning,m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
    else{expect(m.create).toHaveBeenCalledWith(expect.anything(),{kind:'prepare_recommendations',idempotencyKey:'task-key'});expect(m.send).toHaveBeenCalledWith(expect.any(Request),task.id,{expectedVersion:2,idempotencyKey:'send-key'});}
  });
  it('rejects invalid lanes before claim and wrong-lane claims before customer, model or delivery',async()=>{
    setup('personalized_followup');const transport=vi.fn();vi.stubGlobal('fetch',transport);
    await expect(processNextMerchantOrderNotification('all' as never)).rejects.toMatchObject({code:'INVALID_INPUT'});expect(m.rpc).not.toHaveBeenCalled();
    await expect(processNextMerchantOrderNotification('transactional')).rejects.toMatchObject({code:'INTERNAL_ERROR'});
    expect(m.customer).not.toHaveBeenCalled();for(const mock of [m.create,m.task,m.generate,m.preview,m.send,transport])expect(mock).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledOnce();
  });
  it.each(['guard','checkpoint'] as const)('retains the original merchant lane classification across %s',async(step)=>{
    setup('personalized_followup');const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_'+step))return {...result,notification:{...result.notification,workflowId:'purchase_confirmation'}};return result;});
    await processNextMerchantOrderNotification('recommendation');
    expect(m.generate).not.toHaveBeenCalled();expect(m.preview).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
    expect(m.rpc.mock.calls.some(([name])=>name.endsWith('_confirmation_reserve'))).toBe(false);
  });
  it('reserves, rechecks contact and records a transactional confirmation', async () => {
    setup('purchase_confirmation'); const fetchMock=vi.fn(async(_url: string, _init: RequestInit)=>new Response(JSON.stringify({ok:true,result:{message_id:42,chat:{id:12345}}}),{status:200})); vi.stubGlobal('fetch',fetchMock);
    expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'accepted'});
    const sent=JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);expect(sent.text).toBe('Hi Maya, order merchant-one is confirmed: 2 × Denim. Total $44.00.');
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_confirmation_settle',expect.objectContaining({p_status:'accepted',p_message_id:'42'}));expect(m.generate).not.toHaveBeenCalled();
  });
  it('records ambiguous provider failure without retrying or fabricating acceptance', async () => {
    setup('purchase_confirmation'); const fetchMock=vi.fn(async()=>{throw new Error('network');});vi.stubGlobal('fetch',fetchMock);
    expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'needs_attention'});
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_confirmation_settle',expect.objectContaining({p_status:'unknown',p_message_id:null}));expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('uses stable task and ready reasoning before sending bounded follow-up cards', async () => {
    setup('personalized_followup');expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'accepted'});
    expect(m.create).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({idempotencyKey:'task-key'}));
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_checkpoint',expect.objectContaining({p_checkpoint:{deliveryStarted:true,requiredProductIds:['one']}}));
    expect(m.send).toHaveBeenCalledOnce();
  });
  it('never starts a model on a changed contact and never retries an uncertain reservation', async () => {
    setup('personalized_followup');m.reasoning.mockResolvedValueOnce(null);m.contact.mockResolvedValueOnce(null);
    await processNextMerchantOrderNotification();expect(m.generate).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
    vi.resetAllMocks();setup('personalized_followup',{taskId:ids[2],taskVersion:2,modelStarted:true});m.reasoning.mockResolvedValue(null);
    expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'needs_attention'});expect(m.generate).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
  });
  it('does not claim without configured transport or call providers after token rotation', async () => {
    setup('purchase_confirmation'); m.status.mockReturnValueOnce({enabled:false,configured:false});
    await expect(processNextMerchantOrderNotification()).rejects.toMatchObject({code:'NOT_CONFIGURED'}); expect(m.rpc).not.toHaveBeenCalled();
    const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    m.status.mockImplementationOnce(() => ({enabled:true,configured:true})).mockImplementationOnce(() => { process.env.TELEGRAM_BOT_TOKEN='rotated'; return {enabled:true,configured:true}; });
    await processNextMerchantOrderNotification();expect(fetchMock).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();
  });
  it.each(['rotate', 'disable'] as const)('stops model work if transport changes while contact resolves: %s', async change => {
    setup('personalized_followup'); m.reasoning.mockResolvedValueOnce(null);
    const contact = await m.contact(); m.contact.mockClear();
    m.contact.mockImplementationOnce(async () => { await Promise.resolve(); if (change === 'rotate') process.env.TELEGRAM_BOT_TOKEN = 'rotated'; else m.status.mockReturnValue({enabled:false,configured:false}); return contact; });
    await processNextMerchantOrderNotification();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it.each(['rotate', 'disable'] as const)('stops confirmation if transport changes during the final guard: %s', async change => {
    setup('purchase_confirmation'); const fetchMock=vi.fn(); vi.stubGlobal('fetch',fetchMock);
    const original = m.rpc.getMockImplementation()!; let guards = 0;
    m.rpc.mockImplementation(async (name:string, args:any) => {
      const result = await original(name,args);
      if (name.endsWith('_guard') && ++guards === 4) { if (change === 'rotate') process.env.TELEGRAM_BOT_TOKEN = 'rotated'; else m.status.mockReturnValue({enabled:false,configured:false}); }
      return result;
    });
    await processNextMerchantOrderNotification();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a factual transactional merchant-delay notice without model, task, offer or canonical recovery work', async () => {
    setup('shipment_delay_update'); vi.stubEnv('OPENAI_API_KEY', ''); vi.stubEnv('AMBASSADORS_ZAPIER_SHIPMENT_DELAYS_ENABLED', 'false');
    const fetchMock=vi.fn(async(_url:string,_init:RequestInit)=>Response.json({ok:true,result:{message_id:42,chat:{id:12345}}}));vi.stubGlobal('fetch',fetchMock);
    expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'accepted'});
    const [url,init]=fetchMock.mock.calls[0];expect(url.endsWith('/sendMessage')).toBe(true);
    const body=JSON.parse(init.body as string);expect(Object.keys(body).sort()).toEqual(['chat_id','text']);
    expect(body.text).toBe('Hi Maya, the shipment for order merchant-one (2 × Denim) has been reported as delayed. We’re sorry for the delay.');
    expect(body.text).not.toMatch(/\$|offer|discount|recommend|ETA|storefront|review|click|purchase/i);
    expect(m.contact).toHaveBeenCalledWith('maya','transactional',{contactId:ids[4],revision:1});
    expect(m.create).not.toHaveBeenCalled();expect(m.task).not.toHaveBeenCalled();expect(m.advance).not.toHaveBeenCalled();
    expect(m.generate).not.toHaveBeenCalled();expect(m.reasoning).not.toHaveBeenCalled();expect(m.preview).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_confirmation_settle',expect.objectContaining({p_status:'accepted',p_message_id:'42'}));
  });

  it.each(['none or consent withdrawn','relinked','purpose changed','bot changed'])('blocks a merchant-delay notice on %s without any provider or recommendation effect',async kind=>{
    setup('shipment_delay_update');const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    if(kind==='none or consent withdrawn')m.contact.mockResolvedValue(null);
    else {const contact=await m.contact();m.contact.mockClear();m.contact.mockResolvedValue({...contact,
      ...(kind==='relinked'?{revision:2}:kind==='purpose changed'?{purpose:'transactional'}:{botDigest:'b'.repeat(64)})});}
    await processNextMerchantOrderNotification();expect(fetchMock).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();
  });

  it.each(['rotate','disable','durable disabled','deadline passed'])('rechecks merchant-delay dispatch during the final guard: %s',async change=>{
    const started=Date.now();const clock=vi.spyOn(Date,'now').mockReturnValue(started);
    setup('shipment_delay_update');const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    const original=m.rpc.getMockImplementation()!;let guards=0;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);
      if(name.endsWith('_guard')&&++guards===4){
        if(change==='rotate')process.env.TELEGRAM_BOT_TOKEN='rotated';
        else if(change==='disable')m.status.mockReturnValue({enabled:false,configured:false});
        else if(change==='durable disabled')process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED='false';
        else clock.mockReturnValue(started+86400000);
      }return result;});
    await processNextMerchantOrderNotification();expect(fetchMock).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();
  });

  it('rechecks exact chat binding after its owned delay reservation',async()=>{
    setup('shipment_delay_update');const contact=await m.contact();m.contact.mockClear();
    m.contact.mockResolvedValueOnce(contact).mockResolvedValueOnce({...contact,chatId:'999'});
    const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    await processNextMerchantOrderNotification();expect(fetchMock).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();
  });

  it('never resends an existing owned merchant-delay reservation',async()=>{
    setup('shipment_delay_update');const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);return name.endsWith('_confirmation_reserve')?{...result,newlyReserved:false}:result;});
    const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'needs_attention'});expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['refused','unknown'])('records %s merchant-delay evidence and never falls through to recommendations',async outcome=>{
    setup('shipment_delay_update');const fetchMock=outcome==='refused'?vi.fn(async()=>Response.json({ok:false},{status:403})):vi.fn(async()=>{throw new Error('Response lost.');});vi.stubGlobal('fetch',fetchMock);
    expect(await processNextMerchantOrderNotification()).toEqual({processed:true,state:'needs_attention'});
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_confirmation_settle',expect.objectContaining({p_status:outcome==='refused'?'failed':'unknown',p_message_id:null}));
    expect(m.create).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('persists accepted delay evidence after the original lease, policy and deadline cease to authorize sends',async()=>{
    const started=Date.now();const clock=vi.spyOn(Date,'now').mockReturnValue(started);
    setup('shipment_delay_update');let lost=false;const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{if(lost&&(name.endsWith('_guard')||name.endsWith('_finish')))throw new Error('Lease lost.');return original(name,args);});
    const fetchMock=vi.fn(async()=>{lost=true;clock.mockReturnValue(started+2*86400000);m.contact.mockResolvedValue(null);m.status.mockReturnValue({enabled:false,configured:false});return Response.json({ok:true,result:{message_id:42,chat:{id:12345}}});});vi.stubGlobal('fetch',fetchMock);
    await processNextMerchantOrderNotification();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_merchant_order_confirmation_settle',expect.objectContaining({p_reservation:ids[3],p_status:'accepted',p_message_id:'42'}));
    expect(fetchMock).toHaveBeenCalledOnce();expect(m.generate).not.toHaveBeenCalled();
  });

  it.each(['missing delay source','wrong delay source','wrong purchase','wrong customer','wrong decision','unknown kind'])('rejects %s claim authority before provider/model work',async invalid=>{
    setup('shipment_delay_update');const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_claim')){
      if(invalid==='missing delay source')delete result.notification.sourceDelayId;
      if(invalid==='wrong delay source')result.notification.sourceDelayId=ids[4];
      if(invalid==='wrong purchase')result.delay.purchaseFactId=ids[4];
      if(invalid==='wrong customer')result.delay.customerId='jordan';
      if(invalid==='wrong decision')result.delay.notificationId=ids[4];
      if(invalid==='unknown kind')result.notification.workflowId='unknown_future_kind';
    }return result;});
    const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    await expect(processNextMerchantOrderNotification()).rejects.toMatchObject({code:'INTERNAL_ERROR'});expect(fetchMock).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();
  });

  it('rejects a changed delay authority during a guard rather than using its new destination or source',async()=>{
    setup('shipment_delay_update');const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_guard'))return {...result,deliveryKey:'changed-delivery-key'};return result;});
    const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
    await processNextMerchantOrderNotification();expect(fetchMock).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();
  });
});
