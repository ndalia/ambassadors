import { z } from 'zod';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { operationalRuntimeEnabled } from './runtime';
import type { RecoveryCase, WorkflowJobEvent } from '../contracts';
import type { Page } from '../contracts/pagination';
import type { RecoveryWorkflowEventsPage, RecoveryWorkflowItem, RecoveryWorkflowPage } from '../contracts/recovery-workflow';

const uuid = z.uuid();
const timestamp = z.string().datetime({ offset: true });
const jobState = z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']);
const jobStep = z.enum(['queued', 'preparing', 'reasoning', 'delivery', 'done']);
const workflowId = z.enum(['purchase_confirmation', 'personalized_followup', 'shipment_recovery_offer', 'shipment_delay_update']);
const eventType = z.enum(['queued', 'claimed', 'checkpoint', 'accepted', 'skipped', 'failed', 'needs_attention', 'retried', 'cancelled', 'lease_expired']);
const recoveryState = z.enum(['reported', 'proposed', 'approved', 'rejected', 'revoked', 'redeemed']);
const orderState = z.enum(['pending', 'needs_human', 'simulated_completed', 'failed']);
const positive = z.number().int().positive();
const nonnegative = z.number().int().nonnegative();

type Cursor = { createdAt: string; id: string };
type RawCursor = Cursor | null;

export type RecoveryWorkflowPageQuery = {
  limit: number;
  cursor: string | null;
  state: 'all' | 'attention';
  scope: string;
  after: Cursor | null;
};

export type RecoveryWorkflowEventsPageQuery = {
  limit: number;
  cursor: string | null;
  scope: string;
  after: Cursor | null;
};

const beautySchema = z.object({
  routineStep: z.enum(['cleanse', 'essence', 'moisturize', 'lip', 'travel']),
  benefits: z.array(z.string()),
  features: z.array(z.string()),
  launch: z.object({ campaignId: z.string(), earlyAccessAt: z.string(), publicReleaseAt: z.string() }).strict().optional(),
}).strict();

const productSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  category: z.string(),
  color: z.string(),
  tags: z.array(z.string()),
  priceCents: positive,
  isSale: z.boolean(),
  imageHint: z.string(),
  beauty: beautySchema.optional(),
}).strict();

const offerSchema = z.object({
  id: uuid,
  caseId: uuid,
  customerId: z.string().min(1),
  product: productSchema,
  catalogPriceCents: positive,
  priceCents: positive,
  discountPercent: z.literal(10),
  qty: z.literal(1),
  status: z.enum(['proposed', 'approved', 'rejected', 'revoked', 'redeemed']),
  version: positive,
  expiresAt: timestamp,
  proposedBy: z.string().min(1),
  approvedBy: z.string().min(1).optional(),
  reviewNotes: z.string().optional(),
  notificationJobId: uuid.optional(),
  redemption: z.object({ orderId: uuid, receiptId: uuid, totalCents: positive }).strict().optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).strict();

const recoveryCaseSchema = z.object({
  id: uuid,
  customerId: z.string().min(1),
  customerName: z.string(),
  version: positive,
  state: recoveryState,
  order: z.object({
    orderId: uuid,
    receiptId: uuid,
    runId: uuid,
    productId: z.string().min(1),
    productName: z.string(),
    totalCents: positive,
    color: z.string(),
    purchasedAt: timestamp,
  }).strict(),
  delayEvidence: z.string(),
  reportedBy: z.string().min(1),
  offer: offerSchema.optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).strict();

const workflowJobSchema = z.object({
  id: uuid,
  workflowId,
  customerId: z.string().min(1),
  orderId: uuid,
  sourceReceiptId: uuid,
  sourceRunId: uuid,
  ruleRevision: positive,
  sourceOfferId: uuid.optional(),
  sourceOfferVersion: positive.optional(),
  sourceCaseId: uuid.optional(),
  sourceReportVersion: positive.optional(),
  state: jobState,
  step: jobStep,
  version: positive,
  attempt: nonnegative,
  taskId: uuid.optional(),
  deliveryReceiptId: uuid.optional(),
  reasonCode: z.string().optional(),
  reason: z.string().optional(),
  canRetry: z.boolean(),
  canCancel: z.boolean(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).strict();

const deliverySchema = z.object({
  id: uuid,
  jobId: uuid,
  kind: z.enum(['recovery_delivery', 'delay_delivery']),
  status: z.enum(['sending', 'accepted', 'failed', 'unknown']),
  messageId: z.string().nullable(),
  providerStatus: z.string().nullable(),
  errorCode: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).strict();

const rawItemSchema = z.object({ job: workflowJobSchema, delivery: deliverySchema.nullable() }).strict();
const rawCursorSchema = z.object({ createdAt: timestamp, id: uuid }).strict().nullable();
const rawPageSchema = z.object({
  asOf: timestamp,
  recoveryCase: recoveryCaseSchema,
  currentOrderStatus: orderState,
  eligibility: z.object({ offerId: uuid.nullable(), offerVersion: positive.nullable(), eligible: z.boolean().nullable(), checkedAt: timestamp }).strict(),
  jobs: z.object({ items: z.array(rawItemSchema).max(50), total: nonnegative, nextCursor: rawCursorSchema, limit: positive }).strict(),
  attentionCount: nonnegative,
}).strict();

const eventSchema = z.object({
  id: uuid,
  type: eventType,
  step: jobStep,
  timestamp,
  summary: z.string(),
}).strict();
const rawEventsPageSchema = z.object({
  asOf: timestamp,
  caseId: uuid,
  job: workflowJobSchema,
  events: z.object({ items: z.array(eventSchema).max(50), total: nonnegative, nextCursor: rawCursorSchema, limit: positive }).strict(),
}).strict();

function unavailable(): never {
  throw new AppError('NOT_CONFIGURED', 'Recovery workflow history requires the configured database.');
}

function staff(principal: Principal): void {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) unavailable();
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) {
    throw new AppError('UNAUTHORIZED', 'A staff session is required.');
  }
}

function invalid(message = 'Recovery workflow page parameters are invalid.'): never {
  throw new AppError('INVALID_INPUT', message);
}

function pageScope(caseId: string, state: 'all' | 'attention'): string {
  return JSON.stringify([ORG_ID, 'recovery-workflow', caseId, state]);
}

function eventsScope(caseId: string, jobId: string): string {
  return JSON.stringify([ORG_ID, 'recovery-workflow-events', caseId, jobId]);
}

function decodeCursor(value: string | null, scope: string): Cursor | null {
  if (value === null) return null;
  if (!value || value.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(value)) invalid('The recovery workflow cursor is invalid.');
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (!decoded || Object.keys(decoded).sort().join(',') !== 'after,scope,v' || decoded.v !== 1 || decoded.scope !== scope
      || !decoded.after || typeof decoded.after !== 'object' || Array.isArray(decoded.after)) throw new Error('invalid cursor');
    const after = decoded.after as Record<string, unknown>;
    if (Object.keys(after).sort().join(',') !== 'createdAt,id' || typeof after.createdAt !== 'string'
      || !timestamp.safeParse(after.createdAt).success || typeof after.id !== 'string' || !uuid.safeParse(after.id).success) throw new Error('invalid cursor');
    return { createdAt: after.createdAt, id: after.id };
  } catch {
    invalid('The recovery workflow cursor is invalid.');
  }
}

function encodeCursor(scope: string, after: RawCursor): string | null {
  return after === null ? null : Buffer.from(JSON.stringify({ v: 1, scope, after }), 'utf8').toString('base64url');
}

function parseBase(request: Request, caseId: string): { limit: number; cursor: string | null; state: 'all' | 'attention' } {
  if (!uuid.safeParse(caseId).success) invalid('The recovery case ID is invalid.');
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['limit', 'cursor', 'state'].includes(key) || params.getAll(key).length !== 1)) invalid();
  const rawLimit = params.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50) invalid('Recovery workflow pages accept a limit from 1 to 50.');
  const rawState = params.get('state') ?? 'all';
  if (rawState !== 'all' && rawState !== 'attention') invalid('The recovery workflow state filter is invalid.');
  const cursor = params.get('cursor');
  decodeCursor(cursor, pageScope(caseId, rawState));
  return { limit: Number(rawLimit), cursor, state: rawState };
}

function parseEventsBase(request: Request, caseId: string, jobId: string): { limit: number; cursor: string | null } {
  if (!uuid.safeParse(caseId).success || !uuid.safeParse(jobId).success) invalid('The recovery workflow ID is invalid.');
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(key => !['limit', 'cursor'].includes(key) || params.getAll(key).length !== 1)) invalid();
  const rawLimit = params.get('limit') ?? '20';
  if (!/^[1-9]\d?$/.test(rawLimit) || Number(rawLimit) > 50) invalid('Recovery workflow event pages accept a limit from 1 to 50.');
  const cursor = params.get('cursor');
  decodeCursor(cursor, eventsScope(caseId, jobId));
  return { limit: Number(rawLimit), cursor };
}

export function parseRecoveryWorkflowPage(request: Request, caseId: string): RecoveryWorkflowPageQuery {
  const parsed = parseBase(request, caseId);
  const scope = pageScope(caseId, parsed.state);
  return { ...parsed, scope, after: decodeCursor(parsed.cursor, scope) };
}

export function parseRecoveryWorkflowEventsPage(request: Request, caseId: string, jobId: string): RecoveryWorkflowEventsPageQuery {
  const parsed = parseEventsBase(request, caseId, jobId);
  const scope = eventsScope(caseId, jobId);
  return { ...parsed, scope, after: decodeCursor(parsed.cursor, scope) };
}

function instant(value: string): bigint {
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? '';
  return BigInt(Date.parse(value.replace(/\.\d+(?=Z|[+-]\d\d:\d\d$)/, ''))) * BigInt(1_000_000)
    + BigInt(fraction.padEnd(9, '0').slice(0, 9));
}

function compareCursor(left: Cursor, right: Cursor): number {
  const time = instant(left.createdAt); const other = instant(right.createdAt);
  return time < other ? -1 : time > other ? 1 : left.id.toLowerCase() < right.id.toLowerCase() ? -1 : left.id.toLowerCase() > right.id.toLowerCase() ? 1 : 0;
}

function internal(): never {
  throw new AppError('INTERNAL_ERROR', 'The recovery workflow page could not be verified.');
}

function verifyJobBinding(item: RecoveryWorkflowItem, recoveryCase: RecoveryCase, caseId: string): void {
  const { job, delivery } = item;
  if (job.customerId !== recoveryCase.customerId || job.orderId !== recoveryCase.order.orderId
    || job.sourceReceiptId !== recoveryCase.order.receiptId || job.sourceRunId !== recoveryCase.order.runId
    || !['shipment_delay_update', 'shipment_recovery_offer'].includes(job.workflowId)) internal();
  if (job.workflowId === 'shipment_delay_update' && (job.sourceCaseId !== caseId || job.sourceReportVersion !== 1)) internal();
  if (job.workflowId === 'shipment_recovery_offer' && (!job.sourceOfferId || !job.sourceOfferVersion)) internal();
  if (delivery && (delivery.jobId !== job.id
    || delivery.kind !== (job.workflowId === 'shipment_delay_update' ? 'delay_delivery' : 'recovery_delivery'))) internal();
}

function verifyPage(raw: unknown, caseId: string, query: RecoveryWorkflowPageQuery): z.infer<typeof rawPageSchema> {
  const parsed = rawPageSchema.safeParse(raw);
  if (!parsed.success || parsed.data.recoveryCase.id !== caseId || parsed.data.jobs.limit !== query.limit
    || parsed.data.jobs.items.length > query.limit || parsed.data.jobs.total < parsed.data.jobs.items.length
    || parsed.data.eligibility.checkedAt !== parsed.data.asOf || parsed.data.jobs.nextCursor && parsed.data.jobs.items.length !== query.limit) internal();
  const page = parsed.data;
  const previous = query.after;
  for (const [index, item] of page.jobs.items.entries()) {
    verifyJobBinding(item, page.recoveryCase, caseId);
    const current = { createdAt: item.job.createdAt, id: item.job.id };
    if (instant(item.job.createdAt) > instant(page.asOf) || instant(item.job.updatedAt) > instant(page.asOf)
      || previous && compareCursor(current, previous) >= 0
      || index > 0 && compareCursor(current, { createdAt: page.jobs.items[index - 1]!.job.createdAt, id: page.jobs.items[index - 1]!.job.id }) >= 0) internal();
    if (item.delivery && (instant(item.delivery.createdAt) > instant(page.asOf) || instant(item.delivery.updatedAt) > instant(page.asOf))) internal();
  }
  if (page.jobs.nextCursor) {
    const last = page.jobs.items.at(-1);
    if (!last || compareCursor(page.jobs.nextCursor, { createdAt: last.job.createdAt, id: last.job.id }) !== 0) internal();
  }
  return page;
}

function verifyEvents(raw: unknown, caseId: string, jobId: string, query: RecoveryWorkflowEventsPageQuery): z.infer<typeof rawEventsPageSchema> {
  const parsed = rawEventsPageSchema.safeParse(raw);
  if (!parsed.success || parsed.data.caseId !== caseId || parsed.data.job.id !== jobId || parsed.data.events.limit !== query.limit
    || parsed.data.events.items.length > query.limit || parsed.data.events.total < parsed.data.events.items.length
    || parsed.data.events.nextCursor && parsed.data.events.items.length !== query.limit) internal();
  const page = parsed.data;
  if (!['shipment_delay_update', 'shipment_recovery_offer'].includes(page.job.workflowId)) internal();
  if (page.job.workflowId === 'shipment_delay_update'
    && (page.job.sourceCaseId !== caseId || page.job.sourceReportVersion !== 1)) internal();
  if (page.job.workflowId === 'shipment_recovery_offer'
    && (!page.job.sourceOfferId || !page.job.sourceOfferVersion)) internal();
  const previous = query.after;
  for (const [index, event] of page.events.items.entries()) {
    const current = { createdAt: event.timestamp, id: event.id };
    if (instant(event.timestamp) > instant(page.asOf) || previous && compareCursor(current, previous) <= 0
      || index > 0 && compareCursor(current, { createdAt: page.events.items[index - 1]!.timestamp, id: page.events.items[index - 1]!.id }) <= 0) internal();
  }
  if (page.events.nextCursor) {
    const last = page.events.items.at(-1);
    if (!last || compareCursor(page.events.nextCursor, { createdAt: last.timestamp, id: last.id }) !== 0) internal();
  }
  return page;
}

export async function getRecoveryWorkflowPage(principal: Principal, caseId: string, query: RecoveryWorkflowPageQuery): Promise<RecoveryWorkflowPage> {
  staff(principal);
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 50 || query.state !== 'all' && query.state !== 'attention') invalid();
  const id = uuid.parse(caseId);
  if (query.scope !== pageScope(id, query.state)) invalid('The recovery workflow page scope is invalid.');
  const after = decodeCursor(query.cursor, query.scope);
  const raw = verifyPage(await rpc<unknown>('ambassadors_local_recovery_workflow_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_case: id,
    p_state: query.state,
    p_limit: query.limit,
    p_after_timestamp: after?.createdAt ?? null,
    p_after_id: after?.id ?? null,
  }), id, query);
  const jobs: Page<RecoveryWorkflowItem> = {
    items: raw.jobs.items,
    total: raw.jobs.total,
    limit: query.limit,
    nextCursor: encodeCursor(query.scope, raw.jobs.nextCursor),
  };
  return {
    asOf: raw.asOf,
    recoveryCase: raw.recoveryCase,
    currentOrderStatus: raw.currentOrderStatus,
    eligibility: raw.eligibility,
    jobs,
    attentionCount: raw.attentionCount,
  };
}

export async function getRecoveryWorkflowEventsPage(principal: Principal, caseId: string, jobId: string, query: RecoveryWorkflowEventsPageQuery): Promise<RecoveryWorkflowEventsPage> {
  staff(principal);
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 50) invalid();
  const caseUuid = uuid.parse(caseId); const jobUuid = uuid.parse(jobId);
  if (query.scope !== eventsScope(caseUuid, jobUuid)) invalid('The recovery workflow event scope is invalid.');
  const after = decodeCursor(query.cursor, query.scope);
  const raw = verifyEvents(await rpc<unknown>('ambassadors_local_recovery_workflow_job_events_page', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_case: caseUuid,
    p_job: jobUuid,
    p_limit: query.limit,
    p_after_timestamp: after?.createdAt ?? null,
    p_after_id: after?.id ?? null,
  }), caseUuid, jobUuid, query);
  const events: Page<WorkflowJobEvent> = {
    items: raw.events.items,
    total: raw.events.total,
    limit: query.limit,
    nextCursor: encodeCursor(query.scope, raw.events.nextCursor),
  };
  return { asOf: raw.asOf, caseId: raw.caseId, job: raw.job, events };
}
