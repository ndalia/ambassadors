import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), fetch: vi.fn(), principal: vi.fn(), bootstrap: vi.fn(), create: vi.fn(), advance: vi.fn(), generate: vi.fn(), send: vi.fn(), resolveContact: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc }));
vi.mock('../../src/server/workflow-proposal-activations', () => ({ getWorkflowProposalActivations: async () => ({ asOf: '2026-10-29T00:00:00Z', matching: [], history: [] }) }));
vi.mock('../../src/server/agents/staff-agent', () => ({ staffCustomerPrincipal: mocks.principal }));
vi.mock('../../src/server/agents/customer-agent', () => ({ bootstrap: mocks.bootstrap, createTask: mocks.create, advanceTask: mocks.advance }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ generateTaskReasoning: mocks.generate }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ send: mocks.send }) }));
vi.mock('../../src/server/notifications/telegram-contacts', () => ({ resolveTelegramContact: mocks.resolveContact }));
import { proposeWorkflowChanges, getWorkflowWorkspace, decideWorkflowProposal, runPromotionWorkflow, sendPurchaseConfirmation, updateWorkflow } from '../../src/server/workflows';
import type { WorkflowDefinition, WorkflowWorkspace } from '../../src/contracts';
const principal = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const run = { id: 'workflow-receipt', workflowId: 'purchase_confirmation', orderId: 'canonical-order-id', status: 'sending', newlyReserved: true,
  customerName: 'Maya Chen', productName: 'Ribbed Tank', productId: 'tank', quantity: 2, totalCents: 5600 };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_LOCAL_TELEGRAM_ENABLED', 'true');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'test-token-never-used'); vi.stubEnv('TELEGRAM_CHAT_ID', '1234');
  mocks.rpc.mockImplementation(async (name: string) => name.endsWith('_reserve') ? run : name.endsWith('_authorize') ? true : undefined);
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { message_id: 99, chat: { id: 1234 } } }), { status: 200 }));
  mocks.principal.mockResolvedValue(principal);
  mocks.create.mockResolvedValue({ id: 'task-id', version: 2, state: 'input_required' });
  mocks.generate.mockResolvedValue({ status: 'ready' });
  mocks.send.mockResolvedValue({ id: 'telegram-receipt', status: 'accepted' });
  mocks.resolveContact.mockResolvedValue({ id: 'contact-id', customerId: 'maya', mode: 'shared_demo', status: 'active',
    purpose: 'transactional', revision: 1, botDigest: 'b'.repeat(64), chatId: '1234', recipientLabel: '…1234' });
});
afterEach(() => vi.unstubAllEnvs());
describe('persisted event workflows', () => {
  it('reserves before sending a canonical simulated purchase confirmation', async () => {
    const result = await sendPurchaseConfirmation(principal, 'purchase-receipt', mocks.fetch);
    expect(result).toMatchObject({ status: 'accepted', receiptId: run.id });
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetch.mock.invocationCallOrder[0]);
    const sent = JSON.parse(mocks.fetch.mock.calls[0][1].body);
    expect(sent.chat_id).toBe('1234');
    expect(sent.text).toContain('2 × Ribbed Tank, $56.00 total');
    expect(sent.text).toContain('your Northline order is recorded');
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_settle', expect.objectContaining({ p_status: 'accepted', p_message_id: '99' }));
  });
  it('persists accepted confirmation before a cancelled worker is stopped', async () => {
    const afterEffect = vi.fn(async () => { throw new Error('Workflow cancelled'); });
    await expect(sendPurchaseConfirmation(principal, 'purchase-receipt', mocks.fetch, { afterEffect })).rejects.toThrow('Workflow cancelled');
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_settle', expect.objectContaining({ p_status: 'accepted', p_message_id: '99' }));
    expect(mocks.rpc.mock.invocationCallOrder.at(-1)).toBeLessThan(afterEffect.mock.invocationCallOrder[0]!);
  });
  it('honors disabled/contact-policy skips and replays without another send', async () => {
    for (const existing of [{ ...run, status: 'skipped', reason: 'The customer has disabled messages.' },
      { ...run, status: 'accepted', newlyReserved: false }, { ...run, status: 'sending', newlyReserved: false }]) {
      mocks.rpc.mockResolvedValue(existing);
      await sendPurchaseConfirmation(principal, 'purchase-receipt', mocks.fetch);
    }
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it('rechecks manager/contact policy immediately before provider I/O', async () => {
    mocks.rpc.mockImplementation(async (name: string) => name.endsWith('_reserve') ? run : false);
    expect((await sendPurchaseConfirmation(principal, 'purchase-receipt', mocks.fetch)).status).toBe('skipped');
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it('persists ambiguous delivery and never reports it accepted', async () => {
    mocks.fetch.mockRejectedValue(new Error('network fixture'));
    expect((await sendPurchaseConfirmation(principal, 'purchase-receipt', mocks.fetch)).status).toBe('failed');
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_settle', expect.objectContaining({ p_status: 'unknown' }));
  });
  it('allows only explicit manager transitions', async () => {
    await expect(updateWorkflow({ ...principal, actorId: 'operator_demo', role: 'operator' }, 'purchase_confirmation', { enabled: false, expectedRevision: 1, idempotencyKey: 'workflow-test-001' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  const followup: WorkflowDefinition = { id: 'personalized_followup', name: 'Personalized follow-up', description: '', enabled: true, revision: 2,
    trigger: 'purchase_completed', contactPolicy: 'proactive_only', updatedAt: '2026-10-28T00:00:00Z' };
  const signals: WorkflowWorkspace['signals'] = { periodHours: 24, completedPurchases: 0, proactiveCustomers: 0, transactionalCustomers: 0, optedOutCustomers: 0, confirmationsAccepted: 0, followupsAccepted: 0, failedDeliveries: 0 };
  it.each([
    { proactiveCustomers: 2, transactionalCustomers: 1 },
    { proactiveCustomers: 2, optedOutCustomers: 1 },
    { optedOutCustomers: 2 },
    {},
    { failedDeliveries: 3 },
  ])('does not propose a global pause from customer preference or unattributed failure counts: %j', counts => {
    expect(proposeWorkflowChanges([followup], { ...signals, ...counts })).toEqual([]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ['personalized_followup', 0, 1, 0, false],
    ['personalized_followup', 1, 0, 2, false],
    ['personalized_followup', 1, 1, 0, true],
    ['purchase_confirmation', 0, 0, 1, false],
    ['purchase_confirmation', 1, 0, 0, false],
    ['purchase_confirmation', 1, 0, 1, true],
    ['purchase_confirmation', 1, 1, 0, true],
  ] as const)('proposes enabling %s only with purchases=%i proactive=%i transactional=%i', (workflowId, completedPurchases, proactiveCustomers, transactionalCustomers, expected) => {
    const definition: WorkflowDefinition = { ...followup, id: workflowId, enabled: false,
      contactPolicy: workflowId === 'purchase_confirmation' ? 'transactional_or_proactive' : 'proactive_only' };
    const proposals = proposeWorkflowChanges([definition], { ...signals, completedPurchases, proactiveCustomers, transactionalCustomers, optedOutCustomers: 3, failedDeliveries: 5 });
    if (!expected) expect(proposals).toEqual([]);
    else {
      expect(proposals).toHaveLength(1);
      expect(proposals[0]).toMatchObject({ workflowId, enabled: true, expectedRevision: 2 });
      expect(proposals[0].evidence).toContainEqual({ label: 'Canonical purchases completed in the last 24 hours', count: completedPurchases });
      expect(proposals[0].evidence).toContainEqual({ label: 'Currently consented customers permitting this message category', count: proactiveCustomers + (workflowId === 'purchase_confirmation' ? transactionalCustomers : 0) });
    }
  });
  it('suppresses the exact returned revision using matching decisions even when independent recent history is full',async()=>{
    const definition={...followup,enabled:false};
    const decision={id:'11111111-1111-4111-8111-111111111111',proposalId:'personalized_followup-enable-r2',workflowId:'personalized_followup',expectedRevision:2,decision:'kept_paused',actorId:'manager_demo',scope:'organization',createdAt:'2026-10-29T00:00:00Z',evidence:{asOf:'2026-10-29T00:00:00Z',periodHours:24,completedPurchases:3,permittingCustomers:2}};
    const history=Array.from({length:20},(_,index)=>({...decision,id:`00000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`,proposalId:`purchase_confirmation-enable-r${index+10}`,workflowId:'purchase_confirmation',expectedRevision:index+10}));
    mocks.rpc.mockImplementation(async(name:string)=>name.endsWith('_list')?[definition]:name.endsWith('_signals')?{...signals,completedPurchases:3,proactiveCustomers:2}:{asOf:'2026-10-29T00:00:00Z',matching:[decision],history});
    const workspace=await getWorkflowWorkspace();expect(workspace.proposals).toEqual([]);
    expect(workspace.proposalDecisions).toMatchObject({matching:[decision],history});
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_decisions',{p_org:'northline',p_revisions:[{id:'personalized_followup',revision:2}]});
  });
  const savedDecision={id:'11111111-1111-4111-8111-111111111111',proposalId:'personalized_followup-enable-r2',workflowId:'personalized_followup',expectedRevision:2,decision:'kept_paused',actorId:'manager_demo',scope:'organization',createdAt:'2026-10-29T00:00:00Z',evidence:{asOf:'2026-10-29T00:00:00Z',periodHours:24,completedPurchases:3,permittingCustomers:2}};
  function workspaceMocks(decisions:unknown, definitions:unknown=[{...followup,enabled:false}]){
    mocks.rpc.mockImplementation(async(name:string)=>name==='ambassadors_local_workflow_list'?definitions:name==='ambassadors_local_workflow_signals'?{...signals,completedPurchases:3,proactiveCustomers:2}:decisions);
  }
  it('reads decision metadata only after both initial snapshots and binds their exact revisions',async()=>{
    let release!:(value:WorkflowWorkspace['signals'])=>void;
    const pending=new Promise<WorkflowWorkspace['signals']>(resolve=>{release=resolve;});
    mocks.rpc.mockImplementation(async(name:string)=>name.endsWith('_list')?[{...followup,enabled:false}]:name.endsWith('_signals')?pending:{asOf:savedDecision.createdAt,matching:[savedDecision],history:[]});
    const workspace=getWorkflowWorkspace();await Promise.resolve();await Promise.resolve();
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    release({...signals,completedPurchases:3,proactiveCustomers:2});
    expect((await workspace).proposals).toEqual([]);
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_proposal_decisions',{p_org:'northline',p_revisions:[{id:'personalized_followup',revision:2}]});
  });
  it('retains old-revision matching after a live rule advances and allows a new revision suggestion',async()=>{
    let liveRevision=2;
    mocks.rpc.mockImplementation(async(name:string)=>{
      if(name.endsWith('_list'))return [{...followup,enabled:false,revision:liveRevision}];
      if(name.endsWith('_signals'))return {...signals,completedPurchases:3,proactiveCustomers:2};
      const matching=liveRevision===2?[savedDecision]:[];liveRevision=3;
      return {asOf:savedDecision.createdAt,matching,history:[savedDecision]};
    });
    expect((await getWorkflowWorkspace()).proposals).toEqual([]);
    const next=await getWorkflowWorkspace();expect(next.proposals).toMatchObject([{id:'personalized_followup-enable-r3',expectedRevision:3}]);
    expect(mocks.rpc.mock.calls.filter(([name])=>name==='ambassadors_local_workflow_list')).toHaveLength(2);
  });
  it('uses exact history identities while leaving future revision proposals visible',async()=>{
    workspaceMocks({asOf:savedDecision.createdAt,matching:[],history:[savedDecision]});expect((await getWorkflowWorkspace()).proposals).toEqual([]);
    workspaceMocks({asOf:savedDecision.createdAt,matching:[],history:[{...savedDecision,proposalId:'personalized_followup-enable-r1',expectedRevision:1}]});
    expect((await getWorkflowWorkspace()).proposals).toMatchObject([{id:savedDecision.proposalId}]);
  });
  it('rejects malformed or cross-bound decision projections instead of showing unsuppressed proposals',async()=>{
    const base={asOf:savedDecision.createdAt,matching:[savedDecision],history:[savedDecision]};
    for(const invalid of [
      {...base,matching:[{...savedDecision,expectedRevision:3,proposalId:'personalized_followup-enable-r3'}]},
      {...base,matching:[{...savedDecision,workflowId:'purchase_confirmation',proposalId:'purchase_confirmation-enable-r2'}]},
      {...base,matching:[{...savedDecision,proposalId:'wrong-proposal'}]},
      {...base,matching:[savedDecision,savedDecision]}, {...base,matching:[savedDecision,savedDecision,savedDecision]},
      {...base,history:[savedDecision,savedDecision]},{...base,history:Array(21).fill(savedDecision)},
      {...base,history:[{...savedDecision,id:'22222222-2222-4222-8222-222222222222'}]},
      {...base,history:[{...savedDecision,evidence:{...savedDecision.evidence,completedPurchases:4}}]},
      {...base,matching:[{...savedDecision,actorId:'operator_demo'}]},
      {...base,matching:[{...savedDecision,scope:'customer'}]},
      {...base,matching:[{...savedDecision,evidence:{...savedDecision.evidence,completedPurchases:-1}}]},
      {...base,matching:[{...savedDecision,evidence:{...savedDecision.evidence,periodHours:12}}]},
      {...base,matching:[{...savedDecision,evidence:{...savedDecision.evidence,customerId:'maya'}}]},
      {...base,matching:[{...savedDecision,contactId:'private'}]},
    ]){workspaceMocks(invalid);await expect(getWorkflowWorkspace()).rejects.toMatchObject({code:'INTERNAL_ERROR'});}
    expect(mocks.fetch).not.toHaveBeenCalled();expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('validates the exact closed revision list before reading decisions and fails closed if the new RPC is unavailable',async()=>{
    for(const definitions of [[{...followup,id:'unknown'}],[{...followup,revision:0}],[{...followup,revision:2_147_483_648}],[followup,followup],[followup,followup,followup]]){
      workspaceMocks({asOf:savedDecision.createdAt,matching:[],history:[]},definitions);mocks.rpc.mockClear();
      await expect(getWorkflowWorkspace()).rejects.toMatchObject({code:'INTERNAL_ERROR'});expect(mocks.rpc).toHaveBeenCalledTimes(2);
    }
    mocks.rpc.mockImplementation(async(name:string)=>{if(name.endsWith('_list'))return [{...followup,enabled:false}];if(name.endsWith('_signals'))return {...signals,completedPurchases:3,proactiveCustomers:2};throw new Error('decision RPC unavailable');});
    await expect(getWorkflowWorkspace()).rejects.toThrow('decision RPC unavailable');
  });
  it('records an exact Manager decision without changing activation or invoking providers',async()=>{
    mocks.rpc.mockResolvedValue(savedDecision);const manager={...principal,actorId:'manager_demo',role:'manager' as const};
    const input={expectedRevision:2,idempotencyKey:'workflow-keep-paused-personalized_followup-r2'};
    expect(await decideWorkflowProposal(manager,'personalized_followup',input)).toEqual(savedDecision);
    expect(await decideWorkflowProposal(manager,'personalized_followup',input)).toEqual(savedDecision);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_decide',{p_org:'northline',p_actor:'manager_demo',p_id:'personalized_followup',p_expected_revision:2,p_key:input.idempotencyKey});
    expect(mocks.rpc.mock.calls.every(([name])=>name==='ambassadors_local_workflow_proposal_decide')).toBe(true);
    for(const mock of [mocks.fetch,mocks.bootstrap,mocks.create,mocks.generate,mocks.send])expect(mock).not.toHaveBeenCalled();
  });
  it('enforces exact Manager organization and validates immutable decision receipt bindings',async()=>{
    const input={expectedRevision:2,idempotencyKey:'workflow-keep-paused-002'};
    for(const actor of [{...principal,actorId:'operator_demo',role:'operator' as const},{...principal,actorId:'manager_demo',role:'manager' as const,orgId:'foreign' as never},{...principal,actorId:'other_manager',role:'manager' as const}]){
      await expect(decideWorkflowProposal(actor,'personalized_followup',input)).rejects.toMatchObject({code:'UNAUTHORIZED'});
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
    for(const receipt of [{...savedDecision,expectedRevision:3,proposalId:'personalized_followup-enable-r3'},{...savedDecision,workflowId:'purchase_confirmation',proposalId:'purchase_confirmation-enable-r2'},{...savedDecision,actorId:'operator_demo'},{...savedDecision,decision:'enabled'}]){
      mocks.rpc.mockResolvedValueOnce(receipt);await expect(decideWorkflowProposal({...principal,actorId:'manager_demo',role:'manager'},'personalized_followup',input)).rejects.toMatchObject({code:'INTERNAL_ERROR'});
    }
  });
  it('preserves explicit manager pause and activation controls', async () => {
    for (const enabled of [false, true]) {
      await updateWorkflow({ ...principal, actorId: 'manager_demo', role: 'manager' }, 'personalized_followup', { enabled, expectedRevision: 2, idempotencyKey: `workflow-manager-${enabled}` });
      expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_update', { p_org: 'northline', p_actor: 'manager_demo', p_id: 'personalized_followup', p_expected_revision: 2, p_enabled: enabled, p_key: `workflow-manager-${enabled}` });
    }
  });
  it('retires foreground promotions without any reservation, model or provider work', async () => {
    await expect(runPromotionWorkflow(new Request('http://127.0.0.1:3000'), { ...principal, actorId: 'operator_demo', role: 'operator' },
      { customerId: 'maya', idempotencyKey: 'promotion-test-001' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED', message: expect.stringContaining('/api/v1/customer-experiences') });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
