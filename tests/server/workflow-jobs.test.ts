import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const m = vi.hoisted(() => ({ rpc: vi.fn(), customer: vi.fn(), bootstrap: vi.fn(), create: vi.fn(), getTask: vi.fn(), advance: vi.fn(), reasoning: vi.fn(), generate: vi.fn(), send: vi.fn(), preview: vi.fn(), config: vi.fn(), reserve: vi.fn(), authorize: vi.fn(), settle: vi.fn(), confirmation: vi.fn(), recovery: vi.fn(), delay: vi.fn(), resolveContact: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: m.customer }));
vi.mock('../../src/server/agents/customer-agent', () => ({ bootstrap: m.bootstrap, createTask: m.create, getTask: m.getTask, advanceTask: m.advance }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getOptionalTaskReasoning: m.reasoning, generateTaskReasoning: m.generate }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus: m.config, getPreview: m.preview, send: m.send }) }));
vi.mock('../../src/server/notifications/recovery-offer-telegram', () => ({ sendRecoveryOfferTelegram: m.recovery }));
vi.mock('../../src/server/notifications/shipment-delay-telegram', () => ({ sendShipmentDelayTelegram: m.delay }));
vi.mock('../../src/server/notifications/telegram-contacts', () => ({ resolveTelegramContact: m.resolveContact }));
vi.mock('../../src/server/workflows', () => ({ reservePurchaseWorkflow: m.reserve, authorizePurchaseWorkflow: m.authorize, settlePurchaseWorkflow: m.settle, sendPurchaseConfirmation: m.confirmation }));
import { processNextWorkflowJob, controlWorkflowJob, getPurchaseDispatch } from '../../src/server/workflow-jobs';
import { AppError } from '../../src/server/errors';
const customer = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const base = { id: 'job-id', customerId: 'maya', workflowId: 'personalized_followup', sourceReceiptId: 'source-receipt', state: 'running',
  contactId: '00000000-0000-4000-8000-000000000001', contactRevision: 1, contactPurpose: 'transactional_and_proactive' };
let claim: any;
let claims: string[];
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://127.0.0.1:3000'); vi.stubEnv('OPENAI_API_KEY', 'mock-only-key');
  claim = { job: { ...base }, fence: 1, leaseOwner: 'owner', data: { taskId: 'task-id', taskVersion: 2 }, modelStarted: false, deliveryStarted: false, effectInflight: false };
  claims = [];
  m.rpc.mockImplementation(async (name: string, args: any) => {
    claims.push(name);
    if (name.endsWith('_claim') || name.endsWith('_claim_lane')) { claim.leaseOwner = args.p_owner; return structuredClone(claim); }
    if (name.endsWith('_guard')) return structuredClone(claim);
    if (name.endsWith('_checkpoint')) { claim.data = { ...claim.data, ...args.p_data }; if (args.p_state) claim.job.state = args.p_state; return structuredClone(claim); }
    if (name.endsWith('_detail')) return { job: claim.job, events: [] };
    throw new Error(`Unexpected RPC ${name}`);
  });
  m.customer.mockResolvedValue({ id: 'maya', consented: true });
  m.getTask.mockResolvedValue({ id: 'task-id', version: 2, state: 'input_required', stale: false });
  m.reasoning.mockResolvedValue({ id: 'ready-receipt', status: 'ready' });
  m.generate.mockResolvedValue({ id: 'new-reasoning', status: 'ready' });
  m.config.mockReturnValue({ configured: true });
  m.resolveContact.mockResolvedValue({ id: base.contactId, customerId: 'maya', mode: 'shared_demo', status: 'active',
    purpose: 'transactional_and_proactive', revision: 1, botDigest: 'b'.repeat(64), chatId: '1234', recipientLabel: '…1234' });
  m.preview.mockResolvedValue({ productCards: [{ productId: 'product-a' }, { productId: 'product-b' }] });
  m.reserve.mockResolvedValue({ id: 'workflow-receipt', status: 'sending', newlyReserved: true });
  m.authorize.mockResolvedValue(true); m.send.mockResolvedValue({ id: 'telegram-receipt', status: 'accepted' });
  m.confirmation.mockResolvedValue({ status: 'accepted', receiptId: 'confirmation-receipt' });
  m.recovery.mockResolvedValue({ id: 'recovery-delivery', status: 'accepted' });
  m.delay.mockResolvedValue({ id: 'delay-delivery', status: 'accepted' });
});
afterEach(() => vi.unstubAllEnvs());
describe('durable purchase worker composition', () => {
  it('resumes saved ready reasoning after restart without another model call or key', async () => {
    vi.stubEnv('OPENAI_API_KEY', ''); claim.data.reasoningReady = true; claim.modelStarted = true;
    expect(await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).toMatchObject({ state: 'accepted' });
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).toHaveBeenCalledOnce();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_job_checkpoint', expect.objectContaining({ p_data: expect.objectContaining({ requiredProductIds: ['product-a', 'product-b'] }) }));
  });
  it('checks policy before local preparation and never runs an ineligible job', async () => {
    m.rpc.mockImplementation(async (name: string, args: any) => name.endsWith('_claim') ? { ...claim, leaseOwner: args.p_owner } : { ...claim, job: { ...claim.job, state: 'skipped' } });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('skipped');
    expect(m.customer).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('never sends a different task for another unresolved workflow reservation', async () => {
    m.reserve.mockResolvedValue({ id: 'legacy-workflow', status: 'sending', newlyReserved: false });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('needs_attention');
    expect(m.send).not.toHaveBeenCalled();
  });
  it('stops before provider work on changed task/brain and never repeats unknown model output', async () => {
    m.getTask.mockResolvedValue({ id: 'task-id', version: 2, state: 'input_required', stale: true });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('failed');
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
    claim.job.state = 'running'; m.getTask.mockResolvedValue({ id: 'task-id', version: 2, state: 'input_required', stale: false }); m.reasoning.mockResolvedValue({ status: 'unknown' });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('needs_attention');
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('leaves uncertain Telegram cards for attention rather than claiming complete delivery', async () => {
    m.send.mockResolvedValue({ id: 'telegram-receipt', status: 'unknown' });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('needs_attention');
    expect(m.settle).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'maya', role: 'customer' }), expect.anything(), 'unknown', expect.anything());
  });
  it('delivers an approved recovery offer without model work or a global Telegram chat', async () => {
    claim.job = { ...claim.job, workflowId: 'shipment_recovery_offer', sourceOfferId: 'offer-id', sourceOfferVersion: 2 };
    claim.data = { recovery: { customerFirstName: 'Maya', originalProductName: 'Delayed Trench', offerProductId: 'cardigan-cream-01',
      offerProductName: 'Soft Knit Cardigan', priceCents: 9000, catalogPriceCents: 10000, expiresAt: '2026-10-29T12:00:00Z' } };
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('accepted');
    expect(m.recovery).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-id', offerId: 'offer-id', offerVersion: 2, customerId: 'maya' }),
      expect.objectContaining({ beforeEffect: expect.any(Function) }));
    expect(m.generate).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });
  it('skips recovery jobs when the explicit recovery feature flag is off', async () => {
    vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'false');
    claim.job = { ...claim.job, workflowId: 'shipment_recovery_offer', sourceOfferId: 'offer-id', sourceOfferVersion: 2 };
    claim.data = { recovery: { customerFirstName: 'Maya', originalProductName: 'Delayed Trench', offerProductId: 'cardigan-cream-01',
      offerProductName: 'Soft Knit Cardigan', priceCents: 9000, catalogPriceCents: 10000, expiresAt: '2026-10-29T12:00:00Z' } };
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('skipped');
    expect(m.recovery).not.toHaveBeenCalled();
  });
  it('delivers a shipment-delay update from original report context without agents, models or offers', async () => {
    claim.job = { ...claim.job, workflowId: 'shipment_delay_update', sourceCaseId: 'case-id', sourceReportVersion: 1, contactPurpose: 'transactional' };
    claim.data = { delay: { customerFirstName: 'Maya', originalProductName: 'Original Trench' } };
    vi.stubEnv('OPENAI_API_KEY', ''); vi.stubEnv('AMBASSADORS_RECOVERY_OFFERS_ENABLED', 'false');
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('accepted');
    expect(m.delay).toHaveBeenCalledWith({ jobId: 'job-id', owner: expect.any(String), fence: 1, caseId: 'case-id', reportVersion: 1,
      customerId: 'maya', customerFirstName: 'Maya', originalProductName: 'Original Trench',
      contactId: base.contactId, contactRevision: 1, contactPurpose: 'transactional' }, expect.objectContaining({ beforeEffect: expect.any(Function) }));
    expect(m.bootstrap).not.toHaveBeenCalled(); expect(m.create).not.toHaveBeenCalled(); expect(m.getTask).not.toHaveBeenCalled();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.reasoning).not.toHaveBeenCalled(); expect(m.recovery).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled(); expect(m.reserve).not.toHaveBeenCalled(); expect(m.config).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_job_checkpoint', expect.objectContaining({ p_state: 'accepted', p_data: { deliveryReceiptId: 'delay-delivery' } }));
  });
  it.each(['CONSENT_REQUIRED', 'NOT_CONFIGURED'])('makes a policy-disabled delay notice visibly skipped: %s', async code => {
    claim.job = { ...claim.job, workflowId: 'shipment_delay_update', sourceCaseId: 'case-id', sourceReportVersion: 1 };
    claim.data = { delay: { customerFirstName: 'Maya', originalProductName: 'Original Trench' } };
    m.delay.mockRejectedValueOnce(new AppError(code, 'Current contact or transport policy blocks delivery.'));
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('skipped');
    expect(m.generate).not.toHaveBeenCalled(); expect(m.bootstrap).not.toHaveBeenCalled();
  });
  it.each(['failed', 'unknown'])('keeps a delay %s outcome for review without generating a recommendation fallback', async status => {
    claim.job = { ...claim.job, workflowId: 'shipment_delay_update', sourceCaseId: 'case-id', sourceReportVersion: 1 };
    claim.data = { delay: { customerFirstName: 'Maya', originalProductName: 'Original Trench' } };
    m.delay.mockResolvedValueOnce({ id: 'delay-delivery', status });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('needs_attention');
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_job_checkpoint', expect.objectContaining({ p_data: { deliveryReceiptId: 'delay-delivery' },
      p_reason_code: status === 'failed' ? 'DELIVERY_FAILED' : 'DELIVERY_UNVERIFIED' }));
    expect(m.bootstrap).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled();
  });
  it.each(['missing case', 'wrong report version', 'missing original context'])('skips a delay job with %s before sending', async invalid => {
    claim.job = { ...claim.job, workflowId: 'shipment_delay_update', sourceCaseId: 'case-id', sourceReportVersion: 1 };
    claim.data = { delay: { customerFirstName: 'Maya', originalProductName: 'Original Trench' } };
    if (invalid === 'missing case') delete claim.job.sourceCaseId;
    if (invalid === 'wrong report version') claim.job.sourceReportVersion = 2;
    if (invalid === 'missing original context') delete claim.data.delay;
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('skipped');
    expect(m.delay).not.toHaveBeenCalled(); expect(m.bootstrap).not.toHaveBeenCalled();
  });
  it('retains wrapper cancellation after a late accepted delay outcome', async () => {
    claim.job = { ...claim.job, workflowId: 'shipment_delay_update', sourceCaseId: 'case-id', sourceReportVersion: 1 };
    claim.data = { delay: { customerFirstName: 'Maya', originalProductName: 'Original Trench' } };
    m.delay.mockImplementationOnce(async (_input, hooks) => {
      await hooks.beforeEffect(); claim.job.state = 'cancelled'; return { id: 'accepted-delay-evidence', status: 'accepted' };
    });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('cancelled');
    expect(m.rpc.mock.calls.some(([name, args]) => name.endsWith('_checkpoint') && args.p_state === 'accepted')).toBe(false);
  });
  it('reconciles accepted delay proof before current customer policy or any provider path', async () => {
    claim.job.workflowId = 'shipment_delay_update';
    m.rpc.mockImplementation(async (name: string, args: any) => name.endsWith('_claim') ? { ...claim, leaseOwner: args.p_owner } : { ...claim, job: { ...claim.job, state: 'accepted' } });
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('accepted');
    expect(m.customer).not.toHaveBeenCalled(); expect(m.delay).not.toHaveBeenCalled(); expect(m.bootstrap).not.toHaveBeenCalled();
  });
  it('fails closed for an unknown workflow kind before any agent or model call', async () => {
    claim.job.workflowId = 'future_unrecognized_workflow';
    expect((await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).state).toBe('failed');
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_job_checkpoint', expect.objectContaining({ p_state: 'failed', p_reason_code: 'UNSUPPORTED_WORKFLOW' }));
    expect(m.customer).not.toHaveBeenCalled(); expect(m.bootstrap).not.toHaveBeenCalled(); expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled();
    expect(m.getTask).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled(); expect(m.delay).not.toHaveBeenCalled();
  });
  it.each([
    ['purchase_confirmation','transactional'],['shipment_delay_update','transactional'],
    ['personalized_followup','recommendation'],['shipment_recovery_offer','recommendation'],
  ] as const)('claims %s through its fixed %s lane with unchanged provider identity',async(workflowId,lane)=>{
    claim.job.workflowId=workflowId;
    if(workflowId==='shipment_delay_update'){claim.job.sourceCaseId='case-id';claim.job.sourceReportVersion=1;claim.data={delay:{customerFirstName:'Maya',originalProductName:'Original Trench'}};}
    if(workflowId==='shipment_recovery_offer'){claim.job.sourceOfferId='offer-id';claim.job.sourceOfferVersion=2;claim.data={recovery:{customerFirstName:'Maya',originalProductName:'Original Trench',offerProductId:'offer-product',offerProductName:'Cardigan',priceCents:5000,catalogPriceCents:6000,expiresAt:'2026-12-01T00:00:00Z'}};}
    expect(await processNextWorkflowJob(new Request('http://127.0.0.1:3000'),lane)).toMatchObject({processed:true,state:'accepted'});
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_jobs_claim_lane',{p_owner:expect.any(String),p_lease_seconds:120,p_lane:lane});
    expect(m.rpc.mock.calls.some(([name])=>name==='ambassadors_local_workflow_jobs_claim')).toBe(false);
    if(lane==='transactional')for(const mock of [m.bootstrap,m.create,m.getTask,m.advance,m.reasoning,m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
    if(workflowId==='personalized_followup')expect(m.send).toHaveBeenCalledWith(expect.any(Request),'task-id',{expectedVersion:2,idempotencyKey:'job-job-id-telegram'});
    if(workflowId==='purchase_confirmation')expect(m.confirmation).toHaveBeenCalledWith(expect.objectContaining({customerId:'maya'}),'source-receipt',fetch,expect.anything());
  });
  it('rejects invalid lane arguments before claiming and wrong-lane or unknown claims before customer/effects',async()=>{
    await expect(processNextWorkflowJob(new Request('http://127.0.0.1'), 'all' as never)).rejects.toMatchObject({code:'INVALID_INPUT'});
    expect(m.rpc).not.toHaveBeenCalled();
    for(const workflowId of ['personalized_followup','future_workflow']){
      claim.job.workflowId=workflowId;
      await expect(processNextWorkflowJob(new Request('http://127.0.0.1'),'transactional')).rejects.toMatchObject({code:'INTERNAL_ERROR'});
    }
    expect(m.customer).not.toHaveBeenCalled();expect(m.bootstrap).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();expect(m.confirmation).not.toHaveBeenCalled();expect(m.delay).not.toHaveBeenCalled();
    expect(m.rpc.mock.calls.every(([name])=>name.endsWith('_claim_lane'))).toBe(true);
  });
  it('continues a confirmation when the policy guard refreshes the enabled rule revision',async()=>{
    claim.job.workflowId='purchase_confirmation';claim.job.ruleRevision=1;
    const original=m.rpc.getMockImplementation()!;let refreshed=false;
    m.rpc.mockImplementation(async(name:string,args:any)=>{
      if(name.endsWith('_guard')&&!refreshed){refreshed=true;claim.job.ruleRevision=2;}
      return original(name,args);
    });
    expect(await processNextWorkflowJob(new Request('http://127.0.0.1:3000'),'transactional')).toMatchObject({processed:true,state:'accepted'});
    expect(refreshed).toBe(true);expect(claim.job.ruleRevision).toBe(2);
    expect(m.confirmation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({customerId:'maya'}),'source-receipt',fetch,expect.anything());
    for(const mock of [m.bootstrap,m.create,m.getTask,m.advance,m.reasoning,m.generate,m.preview,m.send])expect(mock).not.toHaveBeenCalled();
  });
  it.each(['workflowId','customerId','sourceReceiptId','contactId','owner','fence'] as const)('rejects changed guard %s before customer or provider work',async(field)=>{
    claim.job.workflowId='purchase_confirmation';const original=m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_guard'))return field==='owner'?{...result,leaseOwner:'another-owner'}:field==='fence'?{...result,fence:99}:{...result,job:{...result.job,[field]:field==='workflowId'?'personalized_followup':'other-source'}};return result;});
    await processNextWorkflowJob(new Request('http://127.0.0.1'),'transactional');
    expect(m.customer).not.toHaveBeenCalled();expect(m.bootstrap).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();expect(m.confirmation).not.toHaveBeenCalled();
  });
  it('rejects a changed checkpoint classification before model, cards or transactional delivery',async()=>{
    claim.job.workflowId='purchase_confirmation';const original=m.rpc.getMockImplementation()!;let changed=false;
    m.rpc.mockImplementation(async(name:string,args:any)=>{const result=await original(name,args);if(name.endsWith('_checkpoint')&&!changed){changed=true;return {...result,job:{...result.job,workflowId:'personalized_followup'}};}return result;});
    await processNextWorkflowJob(new Request('http://127.0.0.1'),'transactional');
    expect(m.bootstrap).not.toHaveBeenCalled();expect(m.generate).not.toHaveBeenCalled();expect(m.preview).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();expect(m.confirmation).not.toHaveBeenCalled();
  });
  it('does no work with no claim, enforces manager controls, and preserves local lookup failures', async () => {
    m.rpc.mockResolvedValueOnce(null);
    expect(await processNextWorkflowJob(new Request('http://127.0.0.1:3000'))).toEqual({ processed: false });
    expect(() => controlWorkflowJob({ ...customer, role: 'operator' }, 'job-id', 'retry', { expectedVersion: 1, idempotencyKey: 'retry-key-001' })).toThrow('A manager must approve job controls.');
    m.rpc.mockRejectedValueOnce(new Error('DB unavailable'));
    await expect(getPurchaseDispatch(customer, 'receipt-id')).rejects.toThrow('DB unavailable');
  });
});
// Explicit opt-in: these fixtures only run against the isolated loopback database and always roll back.
describe.skipIf(process.env.AMBASSADORS_WORKFLOW_SQL_TESTS !== 'true')('local workflow database invariants', () => {
  it('verifies real trigger, policy, recovery, fencing, dispatch and reset semantics', () => {
    const sql = readFileSync(new URL('./workflow-jobs-regression.sql', import.meta.url), 'utf8');
    const env: NodeJS.ProcessEnv = { ...process.env, PGHOST: '127.0.0.1', PGPORT: '54329', PGDATABASE: 'ambassadors_demo_20261028', PGUSER: 'neha' };
    delete env.PGHOSTADDR; delete env.PGSERVICE; delete env.PGSERVICEFILE; delete env.PGOPTIONS;
    const output = execFileSync('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, env, encoding: 'utf8', timeout: 30000 });
    expect(output).toContain('workflow SQL regression passed');
  });
});
