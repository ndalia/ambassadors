import type { WorkflowJob, WorkflowJobState } from '../../contracts';

export function workflowName(id: WorkflowJob['workflowId']): string {
  return id === 'purchase_confirmation' ? 'Order confirmation' : id === 'shipment_recovery_offer' ? 'Shipment recovery offer' : id === 'shipment_delay_update' ? 'Shipment delay update' : 'Personalized follow-up';
}
export function workflowStateLabel(state: WorkflowJobState): string {
  return { queued: 'Queued', running: 'Processing', accepted: 'Message accepted', skipped: 'Skipped', failed: 'Failed', needs_attention: 'Needs review', cancelled: 'Cancelled' }[state];
}
