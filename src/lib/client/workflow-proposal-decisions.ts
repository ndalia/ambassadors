import type { WorkflowId, WorkflowProposalDecision } from '@/contracts';

export function workflowProposalDecisionKey(workflowId: WorkflowId, revision: number) {
  return `workflow-keep-paused-${workflowId}-r${revision}`;
}

export function isWorkflowProposalDecision(value: unknown): value is WorkflowProposalDecision {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<WorkflowProposalDecision>;
  const evidence = item.evidence;
  return typeof item.id === 'string' && item.id.length > 0
    && (item.workflowId === 'purchase_confirmation' || item.workflowId === 'personalized_followup')
    && Number.isSafeInteger(item.expectedRevision) && item.expectedRevision! > 0
    && item.proposalId === `${item.workflowId}-enable-r${item.expectedRevision}`
    && item.decision === 'kept_paused' && item.actorId === 'manager_demo' && item.scope === 'organization'
    && typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt))
    && Boolean(evidence && typeof evidence.asOf === 'string' && Number.isFinite(Date.parse(evidence.asOf))
      && evidence.periodHours === 24 && Number.isSafeInteger(evidence.completedPurchases) && evidence.completedPurchases >= 0
      && Number.isSafeInteger(evidence.permittingCustomers) && evidence.permittingCustomers >= 0);
}
