import type { RecoveryCase, WorkflowJob, WorkflowJobEvent } from './index';
import type { Page, PageQuery } from './pagination';

export type RecoveryWorkflowQuery = PageQuery & { state?: 'all' | 'attention' };
export type RecoveryWorkflowDelivery = {
  id: string;
  jobId: string;
  kind: 'recovery_delivery' | 'delay_delivery';
  status: 'sending' | 'accepted' | 'failed' | 'unknown';
  messageId: string | null;
  providerStatus: string | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
};
export type RecoveryWorkflowItem = { job: WorkflowJob; delivery: RecoveryWorkflowDelivery | null };
export type RecoveryWorkflowPage = {
  asOf: string;
  recoveryCase: RecoveryCase;
  currentOrderStatus: 'pending' | 'needs_human' | 'simulated_completed' | 'failed';
  eligibility: { offerId: string | null; offerVersion: number | null; eligible: boolean | null; checkedAt: string };
  jobs: Page<RecoveryWorkflowItem>;
  attentionCount: number;
};
export type RecoveryWorkflowEventsPage = {
  asOf: string;
  caseId: string;
  job: WorkflowJob;
  events: Page<WorkflowJobEvent>;
};
