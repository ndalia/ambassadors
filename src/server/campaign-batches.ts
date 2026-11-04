import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { operationalRuntimeEnabled } from './runtime';
import type { CampaignBatchActionReceipt, CampaignBatchDetail, CampaignBatchList, CampaignBatchReceipt, CampaignBatchRecipientPage } from '../contracts/campaign-batches';

const uuid = z.uuid();
const key = z.string().trim().min(8).max(160);
const actor = z.enum(['operator_demo', 'manager_demo']);
const batchState = z.enum(['draft', 'queued', 'running', 'completed', 'cancelled', 'needs_attention']);
const recipientState = z.enum(['queued', 'running', 'accepted', 'failed', 'needs_attention', 'cancelled']);
const timestamp = z.string().datetime({ offset: true });
const receiptSchema = z.object({ id: uuid, name: z.string().min(1).max(120), sourceVersion: z.string().min(1).max(120), contentDigest: z.string().regex(/^[a-f0-9]{64}$/), recipientCount: z.number().int().min(0).max(10000), chunkSize: z.literal(100), state: batchState, version: z.number().int().positive(), createdAt: timestamp }).strict();
const detailSchema = receiptSchema.extend({ content: z.string().min(1).max(16000), completedCount: z.number().int().nonnegative(), failedCount: z.number().int().nonnegative(), attentionCount: z.number().int().nonnegative(), cancelledCount: z.number().int().nonnegative(), queuedCount: z.number().int().nonnegative(), runningCount: z.number().int().nonnegative(), launchedAt: timestamp.nullable(), cancelledAt: timestamp.nullable() }).strict();
const recipientSchema = z.object({ id: uuid, batchId: uuid, customerId: z.string().min(1).max(120), sequence: z.number().int().positive().max(10000), state: recipientState, attempt: z.number().int().nonnegative(), nextAttemptAt: timestamp.nullable(), leaseExpiresAt: timestamp.nullable(), lastErrorCode: z.string().max(120).nullable(), providerReceiptId: uuid.nullable(), updatedAt: timestamp }).strict();
const actionSchema = z.object({ batchId: uuid, state: batchState, version: z.number().int().positive(), affectedRecipients: z.number().int().nonnegative(), idempotencyKey: key }).strict();
const tickSchema = z.object({ processed: z.boolean(), batchId: uuid, state: batchState, version: z.number().int().positive(), recipientId: uuid.nullable(), idempotencyKey: key }).strict();
const idList = z.array(z.string().trim().min(1).max(120)).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'Recipient IDs must be unique.');
const createInput = z.object({ name: z.string().trim().min(1).max(120), sourceVersion: z.string().trim().min(1).max(120), content: z.string().min(1).max(16000), idempotencyKey: key, expectedActorId: actor }).strict();
const appendInput = z.object({ expectedVersion: z.number().int().positive(), customerIds: idList, idempotencyKey: key, expectedActorId: actor }).strict();
const launchInput = z.object({ expectedVersion: z.number().int().positive(), contentDigest: z.string().regex(/^[a-f0-9]{64}$/), recipientCount: z.number().int().min(1).max(10000), idempotencyKey: key, expectedActorId: z.literal('manager_demo') }).strict();
const actionInput = z.object({ expectedVersion: z.number().int().positive(), idempotencyKey: key, expectedActorId: z.literal('manager_demo') }).strict();
const replayInput = actionInput.extend({ recipientIds: z.array(uuid).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'Recipient IDs must be unique.') }).strict();
type ListRaw = { asOf: string; items: unknown[]; total: number; hasMore: boolean };
type RecipientPageRaw = ListRaw;

function localAccess(principal: Principal, manager = false): void {
  if (!operationalRuntimeEnabled() || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Synthetic campaign batches require the configured local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A staff session is required.');
  if (manager && principal.role !== 'manager') throw new AppError('UNAUTHORIZED', 'A manager must approve this campaign action.');
}
function checked<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', message);
  return parsed.data;
}
function checkActor(principal: Principal, expectedActorId: string): void {
  if (principal.actorId !== expectedActorId) throw new AppError('UNAUTHORIZED', 'The signed-in role changed. Switch back to the original role before recovering this action.', { reason: 'WORKSPACE_ACTOR_CHANGED' });
}
function cursor(scope: unknown, after: string): string {
  return Buffer.from(JSON.stringify({ v: 1, scope, after }), 'utf8').toString('base64url');
}
function parseCursor(value: string | null, scope: unknown): string | null {
  if (value === null) return null;
  if (!value || value.length > 1800 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new AppError('INVALID_INPUT', 'Use a cursor from the same campaign view.');
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { v?: unknown; scope?: unknown; after?: unknown };
    const keys = Object.keys(decoded).sort();
    if (keys.length !== 3 || keys[0] !== 'after' || keys[1] !== 'scope' || keys[2] !== 'v'
      || decoded.v !== 1 || JSON.stringify(decoded.scope) !== JSON.stringify(scope) || typeof decoded.after !== 'string' || !decoded.after) throw new Error('bad cursor');
    return decoded.after;
  } catch { throw new AppError('INVALID_INPUT', 'Use a cursor from the same campaign view.'); }
}
function digest(content: string, sourceVersion: string): string { return createHash('sha256').update(sourceVersion + '\x1f' + content).digest('hex'); }
function ensureLimit(raw: string | null, max: number): number {
  const value = raw ?? '20';
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) throw new AppError('INVALID_INPUT', 'The page size is invalid.');
  return Number(value);
}

export function parseBatchList(request: Request): { limit: number; after: string | null; state: string | null; scope: string } {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(k => !['limit', 'cursor', 'state'].includes(k) || params.getAll(k).length !== 1)) throw new AppError('INVALID_INPUT', 'Campaign page filters are invalid.');
  const state = params.get('state');
  if (state && !batchState.safeParse(state).success) throw new AppError('INVALID_INPUT', 'Campaign state filter is invalid.');
  const limit = ensureLimit(params.get('limit'), 20);
  const scope = ['campaign-batches', ORG_ID, state ?? ''];
  const after = parseCursor(params.get('cursor'), scope);
  if (after !== null && !uuid.safeParse(after).success) throw new AppError('INVALID_INPUT', 'Campaign cursor is invalid.');
  return { limit, state, after, scope: JSON.stringify(scope) };
}
export function parseRecipientPage(request: Request, batchId: string): { limit: number; after: number | null; scope: string } {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some(k => !['limit', 'cursor'].includes(k) || params.getAll(k).length !== 1)) throw new AppError('INVALID_INPUT', 'Recipient page filters are invalid.');
  const limit = ensureLimit(params.get('limit'), 50);
  if (!uuid.safeParse(batchId).success) throw new AppError('INVALID_INPUT', 'The campaign batch ID is invalid.');
  const scope = ['campaign-batch-recipients', ORG_ID, batchId];
  const raw = parseCursor(params.get('cursor'), scope);
  if (raw === null) return { limit, after: null, scope: JSON.stringify(scope) };
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 10000) throw new AppError('INVALID_INPUT', 'Recipient cursor is invalid.');
  return { limit, after: Number(raw), scope: JSON.stringify(scope) };
}

export async function createCampaignBatch(principal: Principal, raw: unknown): Promise<CampaignBatchReceipt> {
  localAccess(principal); const input = createInput.parse(raw); checkActor(principal, input.expectedActorId);
  const result = checked(receiptSchema, await rpc('ambassadors_campaign_batch_create', { p_org: ORG_ID, p_actor: principal.actorId, p_name: input.name, p_source_version: input.sourceVersion, p_content: input.content, p_key: input.idempotencyKey }), 'The campaign draft could not be verified.');
  if (result.contentDigest !== digest(input.content, input.sourceVersion) || result.name !== input.name || result.state !== 'draft' || result.recipientCount !== 0) throw new AppError('INTERNAL_ERROR', 'The campaign draft did not match the submitted content.');
  return result;
}
export async function appendCampaignBatchRecipients(principal: Principal, batchId: string, raw: unknown): Promise<CampaignBatchDetail> {
  localAccess(principal); const id = uuid.parse(batchId); const input = appendInput.parse(raw); checkActor(principal, input.expectedActorId);
  const result = checked(detailSchema, await rpc('ambassadors_campaign_batch_append', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_expected_version: input.expectedVersion, p_customers: input.customerIds, p_key: input.idempotencyKey }), 'The campaign recipients could not be verified.');
  if (result.id !== id || result.version <= input.expectedVersion || result.recipientCount < input.customerIds.length) throw new AppError('INTERNAL_ERROR', 'The campaign recipient append was not verified.');
  return result;
}
export async function getCampaignBatch(principal: Principal, batchId: string): Promise<CampaignBatchDetail> {
  localAccess(principal); const id = uuid.parse(batchId);
  const result = checked(detailSchema, await rpc('ambassadors_campaign_batch_get', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id }), 'The campaign batch could not be verified.');
  if (result.id !== id) throw new AppError('INTERNAL_ERROR', 'The campaign batch identity could not be verified.');
  return result;
}
export async function listCampaignBatches(principal: Principal, page: ReturnType<typeof parseBatchList>): Promise<CampaignBatchList> {
  localAccess(principal);
  const raw = checked(z.object({ asOf: timestamp, items: z.array(receiptSchema), total: z.number().int().nonnegative(), hasMore: z.boolean() }), await rpc<ListRaw>('ambassadors_campaign_batch_list', { p_org: ORG_ID, p_actor: principal.actorId, p_limit: page.limit, p_after: page.after, p_state: page.state }), 'The campaign list could not be verified.');
  const items = raw.items.slice(0, page.limit); const nextCursor = raw.hasMore && items.length ? cursor(JSON.parse(page.scope), items[items.length - 1]!.id) : null;
  return { asOf: raw.asOf, items, total: raw.total, nextCursor, limit: page.limit };
}
export async function listCampaignBatchRecipients(principal: Principal, batchId: string, page: ReturnType<typeof parseRecipientPage>): Promise<CampaignBatchRecipientPage> {
  localAccess(principal); const id = uuid.parse(batchId);
  const raw = checked(z.object({ asOf: timestamp, items: z.array(recipientSchema), total: z.number().int().nonnegative(), hasMore: z.boolean() }), await rpc<RecipientPageRaw>('ambassadors_campaign_batch_recipients', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_limit: page.limit, p_after_sequence: page.after }), 'The campaign recipients could not be verified.');
  const items = raw.items.slice(0, page.limit); const nextCursor = raw.hasMore && items.length ? cursor(JSON.parse(page.scope), String(items[items.length - 1]!.sequence)) : null;
  return { asOf: raw.asOf, items, total: raw.total, nextCursor, limit: page.limit };
}
async function managerAction(principal: Principal, batchId: string, raw: unknown, action: 'launch' | 'cancel' | 'replay'): Promise<CampaignBatchActionReceipt> {
  localAccess(principal, true); const id = uuid.parse(batchId);
  let input: z.infer<typeof actionInput>;
  let args: Record<string, unknown>;
  if (action === 'launch') {
    const launch = launchInput.parse(raw); checkActor(principal, launch.expectedActorId); input = launch;
    args = { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_expected_version: launch.expectedVersion, p_content_digest: launch.contentDigest, p_recipient_count: launch.recipientCount, p_key: launch.idempotencyKey };
  } else if (action === 'replay') {
    const replay = replayInput.parse(raw); checkActor(principal, replay.expectedActorId); input = replay;
    args = { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_expected_version: replay.expectedVersion, p_recipients: replay.recipientIds, p_key: replay.idempotencyKey };
  } else {
    const control = actionInput.parse(raw); checkActor(principal, control.expectedActorId); input = control;
    args = { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_expected_version: control.expectedVersion, p_key: control.idempotencyKey };
  }
  const result = checked(actionSchema, await rpc(`ambassadors_campaign_batch_${action}`, args), 'The campaign action could not be verified.');
  if (result.batchId !== id || result.idempotencyKey !== input.idempotencyKey) throw new AppError('INTERNAL_ERROR', 'The campaign action identity could not be verified.');
  return result;
}
export const launchCampaignBatch = (principal: Principal, id: string, raw: unknown) => managerAction(principal, id, raw, 'launch');
export const cancelCampaignBatch = (principal: Principal, id: string, raw: unknown) => managerAction(principal, id, raw, 'cancel');
export const replayCampaignBatch = (principal: Principal, id: string, raw: unknown) => managerAction(principal, id, raw, 'replay');

export async function tickCampaignBatch(principal: Principal, batchId: string, raw: unknown): Promise<z.infer<typeof tickSchema>> {
  localAccess(principal, true); const id = uuid.parse(batchId); const input = actionInput.parse(raw); checkActor(principal, input.expectedActorId);
  const result = checked(tickSchema, await rpc('ambassadors_campaign_batch_tick', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_expected_version: input.expectedVersion, p_key: input.idempotencyKey }), 'The fake campaign tick could not be verified.');
  if (result.batchId !== id || result.idempotencyKey !== input.idempotencyKey) throw new AppError('INTERNAL_ERROR', 'The fake campaign tick identity could not be verified.');
  return result;
}
