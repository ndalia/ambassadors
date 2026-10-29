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
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });
function setup(workflowId:'purchase_confirmation'|'personalized_followup', checkpoint:Record<string,unknown> = {}) {
  for(const [key,value] of Object.entries({ AMBASSADORS_AUTH_MODE:'local', AMBASSADORS_LOCAL_DEMO:'true', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED:'true', AMBASSADORS_APP_ORIGIN:'http://localhost:3000', TELEGRAM_BOT_TOKEN:'test-telegram', OPENAI_API_KEY:'test-key' })) vi.stubEnv(key,value);
  const digest = createHash('sha256').update('test-telegram').digest('hex'); let claim:any;
  m.status.mockReturnValue({enabled:true,configured:true}); m.customer.mockResolvedValue({id:'maya',name:'Maya',consented:true});
  m.contact.mockResolvedValue({ id:ids[4], revision:1, purpose:'transactional_and_proactive', botDigest:digest, chatId:'12345' });
  m.rpc.mockImplementation(async (name:string,args:any) => {
    if(name.endsWith('_claim')) return claim={ notification:{ id:ids[0],customerId:'maya',purchaseFactId:ids[1],workflowId,state:'running',step:'preparing',version:1,attempt:1,reasonCode:null,taskId:null,taskVersion:null,reasoningReceiptId:null,deliveryReceiptId:null,createdAt:date,updatedAt:date }, purchase:fact,owner:args.p_owner,fence:1,leaseExpiresAt:date,contactId:ids[4],contactRevision:1,contactPurpose:'transactional_and_proactive',botDigest:digest,taskKey:'task-key',reasoningKey:'model-key',deliveryKey:'send-key',checkpoint:{...checkpoint} };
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
});
