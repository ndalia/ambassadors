import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('../../src/server/db',()=>({ORG_ID:'northline',rpc:m.rpc}));
import { activateWorkflowProposal, getWorkflowProposalActivationOutcome, getWorkflowProposalActivations } from '../../src/server/workflow-proposal-activations';
import { getWorkflowWorkspace } from '../../src/server/workflows';
const at='2026-10-29T00:00:00Z';
const activation={id:'11111111-1111-4111-8111-111111111111',proposalId:'personalized_followup-enable-r2',workflowId:'personalized_followup',expectedRevision:2,action:'activated',actorId:'manager_demo',scope:'organization',createdAt:at,
 before:{enabled:false,revision:2},after:{enabled:true,revision:3},evidence:{asOf:at,periodHours:24,completedPurchases:3,permittingCustomers:2}};
const definition={id:'personalized_followup',name:'Personalized follow-up',description:'',trigger:'purchase_completed',enabled:false,revision:2,contactPolicy:'proactive_only',updatedAt:at};
const signals={periodHours:24,completedPurchases:3,proactiveCustomers:2,transactionalCustomers:1,optedOutCustomers:0,confirmationsAccepted:0,followupsAccepted:0,failedDeliveries:0};
const input={expectedRevision:2,idempotencyKey:'workflow-enable-personalized-followup-intent-001'};
const manager={actorId:'manager_demo',role:'manager' as const,orgId:'northline' as const,expiresAt:Date.now()+60000};
const command={id:'22222222-2222-4222-8222-222222222222',proposalId:activation.proposalId,workflowId:activation.workflowId,expectedRevision:2,idempotencyKey:input.idempotencyKey,actorId:'manager_demo',scope:'organization',createdAt:at,status:'activated',reasonCode:null,activation};
beforeEach(()=>{
 vi.resetAllMocks();vi.stubEnv('AMBASSADORS_AUTH_MODE','local');vi.stubEnv('AMBASSADORS_LOCAL_DEMO','true');
 m.rpc.mockImplementation(async(name:string)=>name.endsWith('_list')?[definition]:name.endsWith('_signals')?signals:name.endsWith('_decisions')?{asOf:at,matching:[],history:[]}:{asOf:at,matching:[activation],history:[]});
});
afterEach(()=>vi.unstubAllEnvs());
describe('workflow proposal activations',()=>{
 it('suppresses an exact activation receipt independently of Keep paused decisions',async()=>{
  const workspace=await getWorkflowWorkspace();expect(workspace.proposals).toEqual([]);
  expect(workspace.proposalActivations).toEqual({asOf:at,matching:[activation],history:[]});
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_activations',{p_org:'northline',p_revisions:[{id:'personalized_followup',revision:2}]});
 });
 it('returns exact positive commands without a generic workflow update or current-state substitution',async()=>{
  m.rpc.mockResolvedValue(command);
  expect(await activateWorkflowProposal(manager,'personalized_followup',input)).toEqual(command);
  expect(await activateWorkflowProposal(manager,'personalized_followup',input)).toEqual(command);
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_activate',{p_org:'northline',p_actor:'manager_demo',p_id:'personalized_followup',p_expected_revision:2,p_key:input.idempotencyKey});
  expect(m.rpc.mock.calls.every(([name])=>name==='ambassadors_local_workflow_proposal_activate')).toBe(true);
 });
 it.each(['RULE_CHANGED','KEPT_PAUSED','INSUFFICIENT_EVIDENCE'])('returns saved %s refusals as terminal commands',async(reasonCode)=>{
  const refused={...command,status:'not_applied',reasonCode,activation:null};m.rpc.mockResolvedValue(refused);
  expect(await activateWorkflowProposal(manager,'personalized_followup',input)).toEqual(refused);
 });
 it('requires the actual Manager and organization before mutation RPC',async()=>{
  for(const principal of [{...manager,role:'operator' as const,actorId:'operator_demo'},{...manager,actorId:'another_manager'},{...manager,orgId:'foreign' as never}]){
   await expect(activateWorkflowProposal(principal,'personalized_followup',input)).rejects.toMatchObject({code:'UNAUTHORIZED'});
  }
  expect(m.rpc).not.toHaveBeenCalled();
 });
 it('validates source, exact key, status and nested activation correlation',async()=>{
  for(const invalid of [
   {...command,idempotencyKey:'another-valid-command-key'},{...command,proposalId:'wrong'},
   {...command,actorId:'operator_demo'},{...command,scope:'customer'},{...command,status:'unknown'},
   {...command,status:'activated',reasonCode:'RULE_CHANGED'},{...command,activation:null},
   {...command,status:'not_applied',reasonCode:null,activation:null},{...command,status:'not_applied',reasonCode:'RULE_CHANGED'},
   {...command,activation:{...activation,proposalId:'purchase_confirmation-enable-r2',workflowId:'purchase_confirmation'}},
   {...command,activation:{...activation,before:{enabled:true,revision:2}}},
   {...command,activation:{...activation,after:{enabled:true,revision:4}}},
   {...command,activation:{...activation,evidence:{...activation.evidence,completedPurchases:-1}}},
   {...command,activation:{...activation,evidence:{...activation.evidence,rawCustomer:'private'}}},
  ]){m.rpc.mockResolvedValueOnce(invalid);await expect(activateWorkflowProposal(manager,'personalized_followup',input)).rejects.toMatchObject({code:'INTERNAL_ERROR'});}
 });
 it('keeps null outcome unknown and permits Operator reads of the fixed Manager command binding',async()=>{
  const operator={...manager,actorId:'operator_demo',role:'operator' as const};m.rpc.mockResolvedValueOnce({command:null});
  expect(await getWorkflowProposalActivationOutcome(operator,'personalized_followup',input)).toEqual({command:null});
  m.rpc.mockResolvedValueOnce({command});expect(await getWorkflowProposalActivationOutcome(operator,'personalized_followup',input)).toEqual({command});
  expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_workflow_proposal_activation_outcome',{p_org:'northline',p_id:'personalized_followup',p_expected_revision:2,p_key:input.idempotencyKey});
  expect(m.rpc.mock.calls.every(([,args])=>!('p_actor' in args))).toBe(true);
  await expect(getWorkflowProposalActivationOutcome({...manager,role:'customer',actorId:'maya',customerId:'maya'},'personalized_followup',input)).rejects.toMatchObject({code:'UNAUTHORIZED'});
 });
 it('rejects malformed and cross-key outcome wrappers and leaves RPC errors unresolved',async()=>{
  for(const invalid of [{},{command:null,extra:true},{command:{...command,idempotencyKey:'another-valid-key'}},{command:{...command,expectedRevision:3}}, {command:{...command,actorId:'operator_demo'}}]){
   m.rpc.mockResolvedValueOnce(invalid);await expect(getWorkflowProposalActivationOutcome(manager,'personalized_followup',input)).rejects.toMatchObject({code:'INTERNAL_ERROR'});
  }
  m.rpc.mockRejectedValueOnce(new Error('read capability unavailable'));await expect(getWorkflowProposalActivationOutcome(manager,'personalized_followup',input)).rejects.toThrow('read capability unavailable');
 });
 it('returns exact old-revision matching independently of the twenty-row activation history',async()=>{
  const history=Array.from({length:20},(_,index)=>({...activation,id:`00000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`,workflowId:'purchase_confirmation',expectedRevision:index+10,proposalId:`purchase_confirmation-enable-r${index+10}`,before:{enabled:false,revision:index+10},after:{enabled:true,revision:index+11}}));
  m.rpc.mockResolvedValueOnce({asOf:at,matching:[activation],history});
  expect(await getWorkflowProposalActivations([{id:'personalized_followup',revision:2}])).toEqual({asOf:at,matching:[activation],history});
  expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_workflow_proposal_activations',{p_org:'northline',p_revisions:[{id:'personalized_followup',revision:2}]});
 });
 it('validates projection uniqueness, exact revisions, independent bounds and immutable overlap',async()=>{
  const base={asOf:at,matching:[activation],history:[activation]};
  for(const invalid of [
   {...base,matching:[activation,activation]},{...base,matching:Array(3).fill(activation)},{...base,history:Array(21).fill(activation)},
   {...base,history:[activation,activation]},
   {...base,matching:[{...activation,workflowId:'purchase_confirmation',proposalId:'purchase_confirmation-enable-r2'}]},
   {...base,history:[{...activation,id:command.id}]},{...base,history:[{...activation,evidence:{...activation.evidence,completedPurchases:4}}]},
   {...base,matching:[{...activation,after:{enabled:true,revision:2}}]},
  ]){m.rpc.mockResolvedValueOnce(invalid);await expect(getWorkflowProposalActivations([{id:'personalized_followup',revision:2}])).rejects.toMatchObject({code:'INTERNAL_ERROR'});}
 });
 it('reads both metadata capabilities only after initial snapshots and keeps missing activation RPC failures closed',async()=>{
  let resolveSignals!:(value:typeof signals)=>void;const held=new Promise<typeof signals>(resolve=>{resolveSignals=resolve;});
  const original=m.rpc.getMockImplementation()!;
  m.rpc.mockImplementation(async(name:string,args:any)=>name.endsWith('_signals')?held:original(name,args));
  const workspace=getWorkflowWorkspace();await Promise.resolve();await Promise.resolve();expect(m.rpc).toHaveBeenCalledTimes(2);
  resolveSignals(signals);await workspace;
  const metadata=m.rpc.mock.calls.filter(([name])=>name.endsWith('_decisions')||name.endsWith('_activations'));
  expect(metadata).toHaveLength(2);expect(metadata.every(([,args])=>JSON.stringify(args.p_revisions)===JSON.stringify([{id:'personalized_followup',revision:2}]))).toBe(true);
  m.rpc.mockImplementation(async(name:string,args:any)=>{if(name.endsWith('_activations'))throw new Error('activation capability unavailable');return original(name,args);});
  await expect(getWorkflowWorkspace()).rejects.toThrow('activation capability unavailable');
 });
 it('preserves Keep paused suppression and allows a later revision after a historical activation',async()=>{
  const decision={id:command.id,proposalId:activation.proposalId,workflowId:activation.workflowId,expectedRevision:2,decision:'kept_paused',actorId:'manager_demo',scope:'organization',createdAt:at,evidence:activation.evidence};
  m.rpc.mockImplementation(async(name:string)=>name.endsWith('_list')?[definition]:name.endsWith('_signals')?signals:name.endsWith('_decisions')?{asOf:at,matching:[decision],history:[]}:{asOf:at,matching:[],history:[]});
  expect((await getWorkflowWorkspace()).proposals).toEqual([]);
  m.rpc.mockImplementation(async(name:string)=>name.endsWith('_list')?[{...definition,revision:4}]:name.endsWith('_signals')?signals:name.endsWith('_decisions')?{asOf:at,matching:[],history:[]}:{asOf:at,matching:[],history:[activation]});
  expect((await getWorkflowWorkspace()).proposals).toMatchObject([{id:'personalized_followup-enable-r4',expectedRevision:4}]);
 });

});
