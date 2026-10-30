import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), create: vi.fn(), advance: vi.fn(), task: vi.fn(), reasoning: vi.fn(), generate: vi.fn(), preview: vi.fn(), send: vi.fn(), contact: vi.fn(), status: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: m.rpc }));
vi.mock('../../src/server/agents/customer-agent', () => ({ createTask: m.create, advanceTask: m.advance, getTask: m.task }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getOptionalTaskReasoning: m.reasoning, generateTaskReasoning: m.generate }));
vi.mock('../../src/server/notifications/telegram-contacts', () => ({ resolveTelegramContact: m.contact }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus: m.status, getPreview: m.preview, send: m.send }) }));
import type { CustomerAgentTask } from '../../src/server/agents/customer-agent';
import { AppError } from '../../src/server/errors';
import { processNextTelegramFeedbackRefresh } from '../../src/server/agents/telegram-feedback-refresh';
const id = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const reasoningId = '33333333-3333-4333-8333-333333333333';
const contactId = '44444444-4444-4444-8444-444444444444';
const ready = { id: reasoningId, status: 'ready', taskVersion: 2, result: { candidateRationales: [{ productId: 'one' }] } };
const task: CustomerAgentTask = { id: taskId, agentId: '66666666-6666-4666-8666-666666666666', customerId: 'maya', kind: 'prepare_recommendations',
  state: 'input_required', version: 2, brainRevision: 3, memoryConsentId: null, stale: false,
  checkpoint: { step: 'proposals_ready', brainRevision: 3, memoryConsentId: null, proposals: { proposals: [{ productId: 'one', priceCents: 5000, rationale: 'Saved preference match.' }], requiresCustomerApproval: true, simulated: true } },
  receipt: { id: 'task-receipt', taskId, kind: 'customer_agent_task', action: 'checkpoint_advanced', status: 'persisted', createdAt: '2026-10-29T00:00:00Z' },
  createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:00:00Z' };
const emptyTask: CustomerAgentTask = { ...task, checkpoint: { ...task.checkpoint!, proposals: { proposals: [], requiresCustomerApproval: true, simulated: true } } };
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
function setup(checkpoint: Record<string, unknown> = {}, guardStates: string[] = []) {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://localhost:3000');
  vi.stubEnv('OPENAI_API_KEY', 'unit-test-key');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit-telegram-token');
  const digest = createHash('sha256').update('unit-telegram-token').digest('hex');
  m.status.mockReturnValue({ enabled: true, configured: true });
  m.contact.mockResolvedValue({ id: contactId, revision: 1, purpose: 'transactional_and_proactive', botDigest: digest });
  let claim: any;
  m.rpc.mockImplementation(async (name: string, args: any) => {
    if (name.endsWith('_claim')) return claim = { command: { id, customerId: 'maya', state: 'running' }, owner: args.p_owner, fence: 1, leaseExpiresAt: '2026-01-01T00:00:00Z', contactId, contactRevision: 1, contactPurpose: 'transactional_and_proactive', botDigest: digest, taskKey: 'task-key', reasoningKey: 'reason-key', deliveryKey: 'delivery-key', checkpoint: { ...checkpoint } };
    if (name.endsWith('_guard')) { const state = guardStates.shift(); if (state) claim = { ...claim, command: { ...claim.command, state }, leaseExpiresAt: null }; return claim; }
    if (name.endsWith('_checkpoint')) { claim = { ...claim, checkpoint: { ...claim.checkpoint, ...args.p_checkpoint } }; return claim; }
    if (name.endsWith('_finish')) return { state: args.p_state };
    throw new Error(name);
  });
  m.create.mockResolvedValue(task); m.task.mockResolvedValue(task); m.reasoning.mockResolvedValue(ready);
  m.preview.mockResolvedValue({ productCards: [{ productId: 'one' }] }); m.send.mockResolvedValue({ id: '55555555-5555-4555-8555-555555555555', status: 'accepted' });
}
describe('Telegram feedback refresh worker', () => {
  it.each(['', 'unit-test-key'])('finishes a current explicit empty result without model preparation (model key: %j)', async key => {
    setup();vi.stubEnv('OPENAI_API_KEY',key);m.create.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);
    m.generate.mockRejectedValue(new AppError('NOT_FOUND','No eligible recommendation is available.'));
    expect(await processNextTelegramFeedbackRefresh()).toEqual({processed:true,state:'skipped'});
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_feedback_refresh_finish',expect.objectContaining({p_state:'skipped',p_reason:'NO_RECOMMENDATIONS'}));
    const checkpoints=m.rpc.mock.calls.filter(([name])=>name.endsWith('_checkpoint')).map(([,args])=>args.p_checkpoint);
    expect(checkpoints).toEqual([{taskId,taskVersion:2}]);
    expect(m.reasoning).toHaveBeenCalledOnce();for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it.each([undefined,null,{},[],{proposals:null},{proposals:{}},{proposals:[]},{proposals:[],requiresCustomerApproval:false,simulated:true}])('does not label malformed or missing proposal data as an empty outcome: %j',async proposals=>{
    setup();vi.stubEnv('OPENAI_API_KEY','');m.create.mockResolvedValue({...emptyTask,checkpoint:{...emptyTask.checkpoint,proposals}});m.reasoning.mockResolvedValue(null);
    await processNextTelegramFeedbackRefresh();
    expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
    for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it.each(['customer','kind','stale','saved task version'] as const)('rejects invalid current task %s before empty classification',async changed=>{
    setup(changed==='saved task version'?{taskId,taskVersion:1}:{});m.reasoning.mockResolvedValue(null);
    m.create.mockResolvedValue({...emptyTask,...(changed==='customer'?{customerId:'other'}:changed==='kind'?{kind:'unknown'}:changed==='stale'?{stale:true}:{})});
    m.task.mockResolvedValue(emptyTask);
    await processNextTelegramFeedbackRefresh();
    expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
    expect(m.reasoning).not.toHaveBeenCalled();for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it.each(['taskId','taskVersion'] as const)('verifies the returned saved checkpoint %s before reading optional reasoning',async field=>{
    setup();m.create.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_checkpoint'))return {...result,checkpoint:{...result.checkpoint,[field]:field==='taskId'?contactId:3}};return result;});
    await processNextTelegramFeedbackRefresh();expect(m.reasoning).not.toHaveBeenCalled();
    expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
    for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it('does not turn an unreadable or malformed optional reasoning result into an empty outcome',async()=>{
    for(const malformed of ['throw','undefined']){
      vi.resetAllMocks();setup();vi.stubEnv('OPENAI_API_KEY','');m.create.mockResolvedValue(emptyTask);
      if(malformed==='throw')m.reasoning.mockRejectedValue(new AppError('INTERNAL_ERROR','Invalid saved reasoning.'));else m.reasoning.mockResolvedValue(undefined);
      await processNextTelegramFeedbackRefresh();
      expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
      for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
    }
  });
  it.each([{modelStarted:true},{deliveryStarted:true},{reasoningReceiptId:reasoningId},{deliveryReceiptId:reasoningId},{requiredProductIds:[]}])('does not classify prior activity as clean empty: %j',async prior=>{
    setup({taskId,taskVersion:2,...prior});m.task.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);
    m.generate.mockRejectedValue(new AppError('NOT_FOUND','No eligible recommendation is available.'));
    expect(await processNextTelegramFeedbackRefresh()).toEqual({processed:true,state:'needs_attention'});
    expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
    expect(m.preview).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
  });
  it.each(['reasoningReceiptId','deliveryReceiptId'] as const)('does not classify a bound command %s as clean empty',async field=>{
    setup();m.create.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);m.generate.mockRejectedValue(new AppError('NOT_FOUND','Empty task preflight.'));
    const original=m.rpc.getMockImplementation()!;m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(result?.command)result.command[field]=reasoningId;return result;});
    expect(await processNextTelegramFeedbackRefresh()).toEqual({processed:true,state:'needs_attention'});
    expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
    expect(m.send).not.toHaveBeenCalled();
  });
  it.each(['task binding','model flag'] as const)('rechecks %s returned by the final empty-result guard',async changed=>{
    setup();m.create.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);const original=m.rpc.getMockImplementation()!;let guards=0;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_guard')&&++guards===2)return {...result,checkpoint:{...result.checkpoint,...(changed==='task binding'?{taskVersion:3}:{modelStarted:true})}};return result;});
    await processNextTelegramFeedbackRefresh();
    expect(m.rpc.mock.calls.some(([name,args])=>name.endsWith('_finish')&&args.p_reason==='NO_RECOMMENDATIONS')).toBe(false);
    for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it.each(['skipped','accepted'] as const)('lets final policy or accepted-proof guard state %s win before empty finish',async state=>{
    setup({},['running',state]);m.create.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({processed:true,state});
    expect(m.rpc.mock.calls.some(([name])=>name.endsWith('_finish'))).toBe(false);
    for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it.each(['accepted','needs_attention'] as const)('returns the authoritative SQL finish state %s instead of inventing a skipped result',async state=>{
    setup();m.create.mockResolvedValue(emptyTask);m.reasoning.mockResolvedValue(null);const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>name.endsWith('_finish')?{state}:original(name,args));
    expect(await processNextTelegramFeedbackRefresh()).toEqual({processed:true,state});
    for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it('retains saved reasoning and delivery proof reconciliation even if task proposals are empty',async()=>{
    setup({taskId,taskVersion:2,modelStarted:true,reasoningReceiptId:reasoningId,deliveryStarted:true,requiredProductIds:['one']});m.task.mockResolvedValue(emptyTask);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({processed:true,state:'accepted'});
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_feedback_refresh_finish',expect.objectContaining({p_state:'accepted',p_reason:null}));
    for(const mock of [m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it('creates a new task and records model and required cards before delivery', async () => {
    setup(); m.reasoning.mockResolvedValueOnce(null); m.generate.mockResolvedValue(ready);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'accepted' });
    const calls = m.rpc.mock.calls.filter(call => call[0].endsWith('_checkpoint')).map(call => call[1].p_checkpoint);
    expect(calls).toContainEqual({ modelStarted: true });
    expect(calls).toContainEqual({ deliveryStarted: true, requiredProductIds: ['one'] });
    expect(m.generate).toHaveBeenCalledOnce(); expect(m.send).toHaveBeenCalledOnce();
  });
  it('never repeats an unverified model reservation', async () => {
    setup({ taskId, taskVersion: 2, modelStarted: true }); m.reasoning.mockResolvedValue(null);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'needs_attention' });
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('stops before model and Telegram when the captured policy changes', async () => {
    setup({}, ['skipped']);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'skipped' });
    expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('does not claim while Telegram is disabled or call the model after token rotation', async () => {
    setup(); m.status.mockReturnValueOnce({ enabled: false, configured: true });
    await expect(processNextTelegramFeedbackRefresh()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    m.status.mockReturnValueOnce({ enabled: true, configured: false });
    await expect(processNextTelegramFeedbackRefresh()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    m.reasoning.mockResolvedValueOnce(null);
    m.status.mockImplementationOnce(() => ({ enabled: true, configured: true })).mockImplementationOnce(() => { process.env.TELEGRAM_BOT_TOKEN = 'rotated'; return { enabled: true, configured: true }; });
    await processNextTelegramFeedbackRefresh();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('does not call the model when the bound proactive contact no longer resolves', async () => {
    setup(); m.reasoning.mockResolvedValueOnce(null); m.contact.mockResolvedValueOnce(null);
    await processNextTelegramFeedbackRefresh();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it.each(['rotate', 'disable'] as const)('stops model work if transport changes during contact resolution: %s', async change => {
    setup(); m.reasoning.mockResolvedValueOnce(null);
    const contact = await m.contact(); m.contact.mockClear();
    m.contact.mockImplementationOnce(async () => { await Promise.resolve(); if (change === 'rotate') process.env.TELEGRAM_BOT_TOKEN = 'rotated'; else m.status.mockReturnValue({ enabled:false, configured:false }); return contact; });
    await processNextTelegramFeedbackRefresh();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('reconciles an interrupted delivery without sending again', async () => {
    setup({ taskId, taskVersion: 2, modelStarted: true, reasoningReceiptId: reasoningId, deliveryStarted: true, requiredProductIds: ['one'] });
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'accepted' });
    expect(m.send).not.toHaveBeenCalled();
  });
});
