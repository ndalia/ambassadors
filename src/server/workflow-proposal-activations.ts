import { z } from 'zod';
import type { WorkflowId, WorkflowProposalActivationCommand, WorkflowProposalActivations } from '../contracts';
import type { Principal } from './auth';
import { ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { idempotencyKey } from './validation';

export const proposalActivationWorkflowId = z.enum(['purchase_confirmation', 'personalized_followup']);
const revision = z.number().int().positive().max(2_147_483_646);
const timestamp = z.string().datetime({ offset: true });
const count = z.number().int().nonnegative().safe();
export const workflowProposalActivationInput = z.object({ expectedRevision: revision, idempotencyKey }).strict();
export const workflowProposalActivationOutcomeQuery = z.object({ expectedRevision: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(revision), idempotencyKey }).strict();
const activation = z.object({ id: z.uuid(), proposalId: z.string().min(1).max(120), workflowId: proposalActivationWorkflowId,
  expectedRevision: revision, action: z.literal('activated'), actorId: z.literal('manager_demo'), scope: z.literal('organization'), createdAt: timestamp,
  before: z.object({ enabled: z.literal(false), revision }).strict(),
  after: z.object({ enabled: z.literal(true), revision: z.number().int().positive().max(2_147_483_647) }).strict(),
  evidence: z.object({ asOf: timestamp, periodHours: z.literal(24), completedPurchases: count, permittingCustomers: count }).strict(),
}).strict().refine(value => value.proposalId === `${value.workflowId}-enable-r${value.expectedRevision}`
  && value.before.revision === value.expectedRevision && value.after.revision === value.expectedRevision + 1);
const commandBase = z.object({ id: z.uuid(), proposalId: z.string().min(1).max(120), workflowId: proposalActivationWorkflowId,
  expectedRevision: revision, idempotencyKey, actorId: z.literal('manager_demo'), scope: z.literal('organization'), createdAt: timestamp }).strict();
const command = z.discriminatedUnion('status', [
  commandBase.extend({ status: z.literal('activated'), reasonCode: z.null(), activation }),
  commandBase.extend({ status: z.literal('not_applied'), reasonCode: z.enum(['RULE_CHANGED', 'KEPT_PAUSED', 'INSUFFICIENT_EVIDENCE']), activation: z.null() }),
]).refine(value => value.proposalId === `${value.workflowId}-enable-r${value.expectedRevision}` && (value.status === 'not_applied'
  || value.activation.proposalId === value.proposalId && value.activation.workflowId === value.workflowId && value.activation.expectedRevision === value.expectedRevision));
const projection = z.object({ asOf: timestamp, matching: z.array(activation).max(2), history: z.array(activation).max(20) }).strict();
const revisions = z.array(z.object({ id: proposalActivationWorkflowId, revision: z.number().int().positive().max(2_147_483_647) }).strict()).max(2)
  .refine(value => new Set(value.map(entry => entry.id)).size === value.length);
function verifyCommand(value: unknown, workflow: WorkflowId, input: z.infer<typeof workflowProposalActivationInput>): WorkflowProposalActivationCommand {
  const parsed = command.safeParse(value);
  if (!parsed.success || parsed.data.workflowId !== workflow || parsed.data.expectedRevision !== input.expectedRevision || parsed.data.idempotencyKey !== input.idempotencyKey) {
    throw new AppError('INTERNAL_ERROR', 'The workflow proposal activation command could not be verified.');
  }
  return parsed.data;
}
export async function activateWorkflowProposal(principal: Principal, id: WorkflowId, input: z.infer<typeof workflowProposalActivationInput>): Promise<WorkflowProposalActivationCommand> {
  if (!principal || principal.role !== 'manager' || principal.actorId !== 'manager_demo' || principal.orgId !== ORG_ID) throw new AppError('UNAUTHORIZED', 'A Manager must activate workflow proposals.');
  const workflow = proposalActivationWorkflowId.parse(id); const parsed = workflowProposalActivationInput.parse(input);
  return verifyCommand(await rpc('ambassadors_local_workflow_proposal_activate', { p_org: ORG_ID, p_actor: principal.actorId, p_id: workflow,
    p_expected_revision: parsed.expectedRevision, p_key: parsed.idempotencyKey }), workflow, parsed);
}
export async function getWorkflowProposalActivationOutcome(principal: Principal, id: WorkflowId, input: z.infer<typeof workflowProposalActivationInput>): Promise<{ command: WorkflowProposalActivationCommand | null }> {
  if (!principal || principal.orgId !== ORG_ID || !['manager', 'operator'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required to read activation outcomes.');
  const workflow = proposalActivationWorkflowId.parse(id); const parsed = workflowProposalActivationInput.parse(input);
  const result = z.object({ command: command.nullable() }).strict().safeParse(await rpc('ambassadors_local_workflow_proposal_activation_outcome', {
    p_org: ORG_ID, p_id: workflow, p_expected_revision: parsed.expectedRevision, p_key: parsed.idempotencyKey }));
  if (!result.success) throw new AppError('INTERNAL_ERROR', 'The workflow proposal activation outcome could not be verified.');
  return { command: result.data.command === null ? null : verifyCommand(result.data.command, workflow, parsed) };
}
export async function getWorkflowProposalActivations(input: { id: WorkflowId; revision: number }[]): Promise<WorkflowProposalActivations> {
  const requested = revisions.parse(input);
  const parsed = projection.safeParse(await rpc('ambassadors_local_workflow_proposal_activations', { p_org: ORG_ID, p_revisions: requested }));
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The workflow proposal activations could not be verified.');
  const result = parsed.data;
  for (const entries of [result.matching, result.history]) {
    if (new Set(entries.map(entry => entry.id)).size !== entries.length || new Set(entries.map(entry => entry.proposalId)).size !== entries.length) {
      throw new AppError('INTERNAL_ERROR', 'The workflow proposal activation identities could not be verified.');
    }
  }
  if (result.matching.some(entry => !requested.some(rule => rule.id === entry.workflowId && rule.revision === entry.expectedRevision))
    || result.matching.some(entry => result.history.some(historical => (historical.id === entry.id || historical.proposalId === entry.proposalId) && JSON.stringify(historical) !== JSON.stringify(entry)))) {
    throw new AppError('INTERNAL_ERROR', 'The workflow proposal activation scope could not be verified.');
  }
  return result;
}
