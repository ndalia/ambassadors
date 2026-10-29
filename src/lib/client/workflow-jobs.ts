import type { WorkflowId, WorkflowJobState } from '../../contracts';

export function workflowName(id: WorkflowId): string {
  return id === 'purchase_confirmation' ? 'Order confirmation' : 'Personalized follow-up';
}
export function workflowStateLabel(state: WorkflowJobState): string {
  return { queued: 'Queued', running: 'Processing', accepted: 'Message accepted', skipped: 'Skipped', failed: 'Failed', needs_attention: 'Needs review', cancelled: 'Cancelled' }[state];
}
