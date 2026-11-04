import type { RecoveryCase, RecoveryOffer, WorkflowJob, WorkflowJobEvent, WorkflowJobStep } from '../../contracts';
import type { RecoveryWorkflowEventsPage, RecoveryWorkflowItem, RecoveryWorkflowPage, RecoveryWorkflowQuery } from '../../contracts/recovery-workflow';
import { ApiError, request } from '../api-client';
import type { Page } from '../../contracts/pagination';

export const RECOVERY_WORKFLOW_PAGE_SIZE = 20;

const workflowStates = new Set<WorkflowJob['state']>(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']);
const workflowSteps = new Set<WorkflowJob['step']>(['queued', 'preparing', 'reasoning', 'delivery', 'done']);
const eventTypes = new Set<WorkflowJobEvent['type']>(['queued', 'claimed', 'checkpoint', 'accepted', 'skipped', 'failed', 'needs_attention', 'retried', 'cancelled', 'lease_expired']);
const deliveryKinds = new Set<NonNullable<RecoveryWorkflowItem['delivery']>['kind']>(['recovery_delivery', 'delay_delivery']);
const deliveryStates = new Set<NonNullable<RecoveryWorkflowItem['delivery']>['status']>(['sending', 'accepted', 'failed', 'unknown']);

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function timestamp(value: unknown): value is string {
  return text(value) && Number.isFinite(Date.parse(value));
}

function safeInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && (value as number) >= minimum;
}

function isRecoveryOffer(value: unknown): value is RecoveryOffer {
  if (!record(value)) return false;
  return text(value.id) && text(value.caseId) && text(value.customerId) && record(value.product)
    && text(value.product.id) && text(value.product.name) && safeInteger(value.catalogPriceCents, 1)
    && safeInteger(value.priceCents, 1) && value.discountPercent === 10 && value.qty === 1
    && ['proposed', 'approved', 'rejected', 'revoked', 'redeemed'].includes(String(value.status))
    && safeInteger(value.version, 1) && timestamp(value.expiresAt) && text(value.proposedBy)
    && (value.approvedBy === undefined || text(value.approvedBy))
    && (value.reviewNotes === undefined || typeof value.reviewNotes === 'string')
    && (value.notificationJobId === undefined || text(value.notificationJobId))
    && (value.redemption === undefined || record(value.redemption) && text(value.redemption.orderId) && text(value.redemption.receiptId)
      && safeInteger(value.redemption.totalCents, 0))
    && timestamp(value.createdAt) && timestamp(value.updatedAt);
}

function isRecoveryCase(value: unknown): value is RecoveryCase {
  if (!record(value) || !record(value.order)) return false;
  const order = value.order;
  return text(value.id) && text(value.customerId) && text(value.customerName) && safeInteger(value.version, 1)
    && ['reported', 'proposed', 'approved', 'rejected', 'revoked', 'redeemed'].includes(String(value.state))
    && text(order.orderId) && text(order.receiptId) && text(order.runId) && text(order.productId)
    && text(order.productName) && safeInteger(order.totalCents, 0) && timestamp(order.purchasedAt)
    && text(value.delayEvidence) && text(value.reportedBy) && (value.offer === undefined || isRecoveryOffer(value.offer))
    && timestamp(value.createdAt) && timestamp(value.updatedAt);
}

function isWorkflowJob(value: unknown): value is WorkflowJob {
  if (!record(value)) return false;
  return text(value.id) && text(value.workflowId) && text(value.customerId) && text(value.orderId)
    && text(value.sourceReceiptId) && text(value.sourceRunId) && safeInteger(value.ruleRevision, 1)
    && typeof value.state === 'string' && workflowStates.has(value.state as WorkflowJob['state'])
    && typeof value.step === 'string' && workflowSteps.has(value.step as WorkflowJob['step'])
    && safeInteger(value.version, 1) && safeInteger(value.attempt)
    && (value.sourceOfferId === undefined || text(value.sourceOfferId))
    && (value.sourceOfferVersion === undefined || safeInteger(value.sourceOfferVersion, 1))
    && (value.sourceCaseId === undefined || text(value.sourceCaseId))
    && (value.sourceReportVersion === undefined || safeInteger(value.sourceReportVersion, 1))
    && (value.taskId === undefined || text(value.taskId))
    && (value.deliveryReceiptId === undefined || text(value.deliveryReceiptId))
    && (value.reasonCode === undefined || typeof value.reasonCode === 'string')
    && (value.reason === undefined || typeof value.reason === 'string')
    && typeof value.canRetry === 'boolean' && typeof value.canCancel === 'boolean'
    && timestamp(value.createdAt) && timestamp(value.updatedAt);
}

function isDelivery(value: unknown): value is NonNullable<RecoveryWorkflowItem['delivery']> {
  if (!record(value)) return false;
  return text(value.id) && text(value.jobId) && typeof value.kind === 'string' && deliveryKinds.has(value.kind as NonNullable<RecoveryWorkflowItem['delivery']>['kind'])
    && typeof value.status === 'string' && deliveryStates.has(value.status as NonNullable<RecoveryWorkflowItem['delivery']>['status'])
    && nullableText(value.messageId) && nullableText(value.providerStatus) && nullableText(value.errorCode)
    && timestamp(value.createdAt) && timestamp(value.updatedAt);
}

function isWorkflowItem(value: unknown): value is RecoveryWorkflowItem {
  if (!record(value) || !isWorkflowJob(value.job)) return false;
  return value.delivery === null || isDelivery(value.delivery);
}

function isPage<T>(value: unknown, item: (entry: unknown) => entry is T): value is Page<T> {
  if (!record(value) || !Array.isArray(value.items) || !value.items.every(item)) return false;
  return safeInteger(value.total) && (value.total as number) >= value.items.length
    && safeInteger(value.limit, 1) && (value.limit as number) <= 50 && value.items.length <= (value.limit as number)
    && (value.nextCursor === null || text(value.nextCursor));
}

function verifyWorkflowPage(value: unknown, caseId: string): RecoveryWorkflowPage {
  if (!record(value) || !timestamp(value.asOf) || !isRecoveryCase(value.recoveryCase)
    || value.recoveryCase.id !== caseId
    || !['pending', 'needs_human', 'simulated_completed', 'failed'].includes(String(value.currentOrderStatus))
    || !record(value.eligibility) || (value.eligibility.offerId !== null && !text(value.eligibility.offerId))
    || (value.eligibility.offerVersion !== null && !safeInteger(value.eligibility.offerVersion, 1))
    || (value.eligibility.eligible !== null && typeof value.eligibility.eligible !== 'boolean')
    || !timestamp(value.eligibility.checkedAt)
    || !isPage(value.jobs, isWorkflowItem) || !safeInteger(value.attentionCount)) {
    throw new ApiError('INVALID_RESPONSE', 'The recovery workflow detail could not be verified.');
  }
  return value as RecoveryWorkflowPage;
}

function isWorkflowEvent(value: unknown): value is WorkflowJobEvent {
  if (!record(value)) return false;
  return text(value.id) && typeof value.type === 'string' && eventTypes.has(value.type as WorkflowJobEvent['type'])
    && typeof value.step === 'string' && workflowSteps.has(value.step as WorkflowJobStep)
    && timestamp(value.timestamp) && typeof value.summary === 'string';
}

function verifyEventsPage(value: unknown, caseId: string, jobId: string): RecoveryWorkflowEventsPage {
  if (!record(value) || !timestamp(value.asOf) || value.caseId !== caseId || !isWorkflowJob(value.job)
    || value.job.id !== jobId || !isPage(value.events, isWorkflowEvent)) {
    throw new ApiError('INVALID_RESPONSE', 'The recovery workflow event page could not be verified.');
  }
  return value as RecoveryWorkflowEventsPage;
}

export function getRecoveryWorkflowPage(caseId: string, input: RecoveryWorkflowQuery = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  query.set('state', input.state ?? 'all');
  query.set('limit', String(input.limit ?? RECOVERY_WORKFLOW_PAGE_SIZE));
  if (input.cursor) query.set('cursor', input.cursor);
  return request<RecoveryWorkflowPage>('/recovery-cases/' + encodeURIComponent(caseId) + '/workflow/page?' + query.toString(), undefined, undefined, signal)
    .then(result => { verifyWorkflowPage(result.data, caseId); return result; });
}

export function getRecoveryWorkflowEventsPage(caseId: string, jobId: string, input: { cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  query.set('limit', String(input.limit ?? RECOVERY_WORKFLOW_PAGE_SIZE));
  if (input.cursor) query.set('cursor', input.cursor);
  return request<RecoveryWorkflowEventsPage>('/recovery-cases/' + encodeURIComponent(caseId) + '/workflow/jobs/' + encodeURIComponent(jobId) + '/events/page?' + query.toString(), undefined, undefined, signal)
    .then(result => { verifyEventsPage(result.data, caseId, jobId); return result; });
}
