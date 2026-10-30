import type { WorkflowProposalActivation, WorkflowProposalActivationCommand } from '@/contracts';
import type { PendingWorkflowActivation } from './workflow-proposal-activation-journal';

export function isWorkflowProposalActivation(value: unknown): value is WorkflowProposalActivation {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<WorkflowProposalActivation>;
  const evidence = item.evidence;
  return typeof item.id === 'string' && item.id.length > 0
    && (item.workflowId === 'purchase_confirmation' || item.workflowId === 'personalized_followup')
    && Number.isInteger(item.expectedRevision) && item.expectedRevision! > 0 && item.expectedRevision! <= 2147483646
    && item.proposalId === `${item.workflowId}-enable-r${item.expectedRevision}`
    && item.action === 'activated' && item.actorId === 'manager_demo' && item.scope === 'organization'
    && typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
    && item.before?.enabled === false && item.before.revision === item.expectedRevision
    && item.after?.enabled === true && item.after.revision === item.expectedRevision! + 1
    && Boolean(evidence && typeof evidence.asOf === 'string' && Number.isFinite(Date.parse(evidence.asOf))
      && evidence.periodHours === 24 && Number.isSafeInteger(evidence.completedPurchases) && evidence.completedPurchases >= 0
      && Number.isSafeInteger(evidence.permittingCustomers) && evidence.permittingCustomers >= 0);
}
export function isWorkflowProposalActivationCommand(value: unknown, entry: PendingWorkflowActivation): value is WorkflowProposalActivationCommand {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<WorkflowProposalActivationCommand>;
  if (typeof item.id !== 'string' || !item.id || item.workflowId !== entry.workflowId || item.expectedRevision !== entry.expectedRevision
    || item.proposalId !== `${entry.workflowId}-enable-r${entry.expectedRevision}` || item.idempotencyKey !== entry.idempotencyKey
    || item.actorId !== 'manager_demo' || item.scope !== 'organization' || typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) return false;
  if (item.status === 'not_applied') return item.activation === null && ['RULE_CHANGED', 'KEPT_PAUSED', 'INSUFFICIENT_EVIDENCE'].includes(item.reasonCode ?? '');
  return item.status === 'activated' && item.reasonCode === null && isWorkflowProposalActivation(item.activation)
    && item.activation.workflowId === entry.workflowId && item.activation.expectedRevision === entry.expectedRevision
    && item.activation.proposalId === item.proposalId;
}
