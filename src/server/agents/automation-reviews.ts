import { z } from 'zod';
import type { AutomationReviewFilter, AutomationReviewItem, AutomationReviewList, AutomationReviewReceipt, AutomationSourceKind } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';
import { telegramRecommendationDispositionSchema } from './telegram-feedback';

export const automationSourceKind = z.enum(['purchase_workflow', 'telegram_refresh', 'merchant_notification', 'manual_experience']);
export const automationReviewFilter = z.enum(['unreviewed', 'reviewed', 'all', 'blocked_requests']);
export const automationReviewInput = z.object({ expectedSourceVersion: z.number().int().positive().max(2_147_483_647),
  expectedReviewVersion: z.literal(0), notes: z.string().trim().min(10).max(2000), idempotencyKey }).strict();
const timestamp = z.string().datetime({ offset: true });
const phase = z.enum(['preparing', 'reasoning', 'delivery']);
const receipt = z.object({ id: z.uuid(), sourceKind: automationSourceKind, sourceId: z.uuid(), sourceVersion: z.number().int().nonnegative().safe(), customerId: id,
  reviewPhase: phase, reviewVersion: z.literal(1), notes: z.string().min(10).max(2000), reviewedBy: id, reviewedAt: timestamp });
const review = z.object({ version: z.union([z.literal(0), z.literal(1)]), status: z.enum(['unreviewed', 'acknowledged']), receiptId: z.uuid().nullable(),
  notes: z.string().min(10).max(2000).nullable(), reviewedBy: id.nullable(), reviewedAt: timestamp.nullable(), canAcknowledge: z.boolean(),
  blockedReason: z.enum(['MANAGER_REQUIRED', 'OUTCOME_KNOWN', 'ALREADY_ACKNOWLEDGED', 'NOT_UNCERTAIN']).nullable() });
const freshRequest = z.object({ expiresAt: timestamp, disposition: telegramRecommendationDispositionSchema.nullable(), canRelease: z.boolean(),
  releaseBlockedReason: z.enum(['MANAGER_REQUIRED', 'OUTCOME_ACCEPTED', 'NOT_UNCERTAIN', 'LIVE_LEASE', 'ALREADY_RELEASED']).nullable() }).strict();
const item = z.object({ sourceKind: automationSourceKind, sourceId: z.uuid(), sourceVersion: z.number().int().nonnegative().safe(), customerId: id, customerName: z.string().min(1).max(160),
  reviewPhase: phase, reviewHistory: z.array(receipt).max(3),
  workflowId: z.enum(['purchase_confirmation', 'personalized_followup', 'shipment_recovery_offer', 'shipment_delay_update', 'recommendation_refresh', 'customer_experience']),
  state: z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']), effectiveOutcome: z.enum(['accepted', 'failed']).nullable(),
  step: z.enum(['queued', 'preparing', 'reasoning', 'delivery', 'done']), attempt: z.number().int().nonnegative().safe().nullable(), reasonCode: z.string().max(80).nullable(),
  taskId: z.uuid().nullable(), taskVersion: z.number().int().nonnegative().nullable(), reasoningReceiptId: z.uuid().nullable(), deliveryReceiptId: z.uuid().nullable(), createdAt: timestamp, updatedAt: timestamp, freshRequest: freshRequest.nullish(), review });
const list = z.object({ customerId: id.nullable(), filter: automationReviewFilter, counts: z.object({ needsReview: z.number().int().nonnegative().safe(), reviewedAttention: z.number().int().nonnegative().safe(), activity: z.number().int().nonnegative().safe(), blockedRequests: z.number().int().nonnegative().safe().optional() }),
  total: z.number().int().nonnegative().safe(), limit: z.literal(50), items: z.array(item).max(50) });
function access(principal: Principal, mutation = false) {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Automation reviews require the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role) || (mutation && principal.role !== 'manager')) throw new AppError('UNAUTHORIZED', 'The automation review is outside this session.');
}
function verify<T>(schema: z.ZodType<T>, value: unknown): T { const parsed = schema.safeParse(value); if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The automation review could not be verified.'); return parsed.data; }
function verifyItem(value: AutomationReviewItem, principal: Principal): AutomationReviewItem {
  const r = value.review;
  const fresh = value.freshRequest;
  const releaseReason = value.effectiveOutcome === 'accepted' ? 'OUTCOME_ACCEPTED' : fresh?.disposition ? 'ALREADY_RELEASED'
    : value.state !== 'needs_attention' ? 'NOT_UNCERTAIN' : principal.role !== 'manager' ? 'MANAGER_REQUIRED' : null;
  if (fresh && (value.sourceKind !== 'telegram_refresh' || value.workflowId !== 'recommendation_refresh'
    || fresh.disposition && (fresh.disposition.commandId !== value.sourceId || fresh.disposition.customerId !== value.customerId || fresh.disposition.originalVersion >= value.sourceVersion)
    || fresh.canRelease !== (fresh.releaseBlockedReason === null)
    || fresh.canRelease && (principal.role !== 'manager' || value.state !== 'needs_attention' || value.effectiveOutcome === 'accepted' || fresh.disposition !== null)
    || (releaseReason !== null ? fresh.releaseBlockedReason !== releaseReason : fresh.releaseBlockedReason !== null && fresh.releaseBlockedReason !== 'LIVE_LEASE'))) {
    throw new AppError('INTERNAL_ERROR', 'The fresh recommendation request could not be verified.');
  }
  const current = value.reviewHistory.find(entry => entry.reviewPhase === value.reviewPhase);
  if ((value.sourceKind === 'telegram_refresh') !== (value.workflowId === 'recommendation_refresh')
    || (value.sourceKind === 'manual_experience') !== (value.workflowId === 'customer_experience')
    || (value.sourceKind === 'telegram_refresh' ? value.attempt !== null : value.attempt === null)
    || (value.sourceKind === 'merchant_notification' && !['purchase_confirmation', 'personalized_followup', 'shipment_delay_update'].includes(value.workflowId))
    || new Set(value.reviewHistory.map(entry => entry.reviewPhase)).size !== value.reviewHistory.length
    || new Set(value.reviewHistory.map(entry => entry.id)).size !== value.reviewHistory.length
    || value.reviewHistory.some(entry => entry.sourceKind !== value.sourceKind || entry.sourceId !== value.sourceId || entry.customerId !== value.customerId)
    || (r.status === 'unreviewed' ? r.version !== 0 || r.receiptId !== null || r.notes !== null || r.reviewedBy !== null || r.reviewedAt !== null
      : r.version !== 1 || !r.receiptId || !r.notes || !r.reviewedBy || !r.reviewedAt)
    || (r.status === 'unreviewed' ? Boolean(current) : !current || current.id !== r.receiptId || current.notes !== r.notes || current.reviewedBy !== r.reviewedBy || current.reviewedAt !== r.reviewedAt)
    || (r.canAcknowledge && (principal.role !== 'manager' || r.status !== 'unreviewed' || value.state !== 'needs_attention' || value.effectiveOutcome !== null || r.blockedReason !== null))) {
    throw new AppError('INTERNAL_ERROR', 'The automation review projection could not be verified.');
  }
  return value;
}
export async function listAutomationReviews(principal: Principal, customerId?: string, filter: AutomationReviewFilter = 'unreviewed'): Promise<AutomationReviewList> {
  access(principal); const customer = customerId === undefined ? null : id.parse(customerId); const selected = automationReviewFilter.parse(filter);
  const result = verify(list, await rpc('ambassadors_local_automation_reviews_list', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customer, p_filter: selected }));
  if (result.customerId !== customer || result.filter !== selected || result.items.length > result.total || result.items.some(row => customer !== null && row.customerId !== customer)) throw new AppError('INTERNAL_ERROR', 'The automation review list could not be verified.');
  result.items.forEach(row => verifyItem(row, principal));
  if (selected === 'blocked_requests' && (result.counts.blockedRequests !== undefined && result.total !== result.counts.blockedRequests
    || result.items.some(row => !row.freshRequest || row.state !== 'needs_attention' || row.effectiveOutcome === 'accepted' || row.freshRequest.disposition !== null))) {
    throw new AppError('INTERNAL_ERROR', 'The blocked recommendation requests could not be verified.');
  }
  return result;
}
export async function getAutomationReview(principal: Principal, sourceKind: AutomationSourceKind, sourceId: string): Promise<AutomationReviewItem> {
  access(principal); const kind = automationSourceKind.parse(sourceKind); const source = z.uuid().parse(sourceId);
  const result = verify(item, await rpc('ambassadors_local_automation_reviews_get', { p_org: ORG_ID, p_actor: principal.actorId, p_source_kind: kind, p_source_id: source }));
  if (result.sourceKind !== kind || result.sourceId !== source) throw new AppError('INTERNAL_ERROR', 'The automation review source could not be verified.');
  return verifyItem(result, principal);
}
export async function acknowledgeAutomationReview(principal: Principal, sourceKind: AutomationSourceKind, sourceId: string, input: z.infer<typeof automationReviewInput>): Promise<AutomationReviewReceipt> {
  access(principal, true); const kind = automationSourceKind.parse(sourceKind); const source = z.uuid().parse(sourceId); const parsed = automationReviewInput.parse(input);
  const result = verify(receipt, await rpc('ambassadors_local_automation_reviews_acknowledge', { p_org: ORG_ID, p_actor: principal.actorId, p_source_kind: kind,
    p_source_id: source, p_expected_source_version: parsed.expectedSourceVersion, p_expected_review_version: parsed.expectedReviewVersion, p_notes: parsed.notes, p_key: parsed.idempotencyKey }));
  if (result.sourceKind !== kind || result.sourceId !== source || result.sourceVersion !== parsed.expectedSourceVersion || result.reviewedBy !== principal.actorId || result.notes !== parsed.notes) throw new AppError('INTERNAL_ERROR', 'The automation review receipt could not be verified.');
  return result;
}
