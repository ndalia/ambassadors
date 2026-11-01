import { z } from 'zod';
import type { KnowledgeDetailWorkspace, KnowledgeListWorkspace, KnowledgeMutation, KnowledgeReceipt, KnowledgeScope, KnowledgeSourceCatalog } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';

const actor = z.enum(['operator_demo', 'manager_demo']);
const scope = z.discriminatedUnion('kind', [z.object({ kind: z.literal('business') }).strict(), z.object({ kind: z.literal('customer'), customerId: id }).strict()]);
const source = z.object({ kind: z.enum(['product', 'approved_playbook', 'customer_profile', 'recommendation_feedback', 'incoming_reply', 'order', 'fulfillment_case', 'recovery_case']), id, expectedRevision: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const sources = z.array(source).min(1).max(5).refine(items => new Set(items.map(item => `${item.kind}:${item.id}`)).size === items.length);
const identity = { expectedActorId: actor, idempotencyKey };
const content = { title: z.string().trim().min(1).max(120), body: z.string().trim().min(10).max(1200), tags: z.array(z.string().trim().min(1).max(40).transform(value => value.toLowerCase())).max(6), expiresAt: z.iso.datetime({ offset: true }), sourceRefs: sources };
export const proposeKnowledgeInput = z.object({ ...identity, ...content, scope }).strict().refine(input => input.scope.kind === 'customer' || input.sourceRefs.every(item => ['product', 'approved_playbook'].includes(item.kind)));
export const correctKnowledgeInput = z.object({ ...identity, ...content, expectedHeadVersion: z.number().int().positive(), baseRevisionId: z.uuid() }).strict();
export const reviewKnowledgeInput = z.object({ ...identity, expectedHeadVersion: z.number().int().positive(), decision: z.enum(['approve', 'reject']), notes: z.string().trim().min(10).max(2000) }).strict();
export const retractKnowledgeInput = z.object({ ...identity, expectedHeadVersion: z.number().int().positive(), currentReviewedRevisionId: z.uuid(), reason: z.string().trim().min(10).max(2000) }).strict();
const listQuery = z.object({ scope: z.enum(['business', 'customer']).optional(), customerId: id.optional(), filter: z.enum(['all', 'needs_review', 'active']).default('all'), cursor: z.string().regex(/^[0-9]{1,7}$/).optional() }).strict();
const sourceQuery = listQuery.omit({ filter: true }).extend({ scope: z.enum(['business', 'customer']) }).strict().refine(input => input.scope === 'customer' ? Boolean(input.customerId) : !input.customerId);
const detailQuery = z.object({ beforeRevision: z.coerce.number().int().positive().optional() }).strict();
const receiptSchema = z.object({ id: z.uuid(), noteId: z.uuid(), revisionId: z.uuid(), scope, headVersion: z.number().int().positive(), actorId: actor, idempotencyKey, createdAt: z.iso.datetime({ offset: true }), action: z.enum(['propose', 'correct', 'review', 'retract']), decision: z.enum(['approve', 'reject']).nullable() }).strict();

function access(principal: Principal, role?: 'operator' | 'manager') {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Reviewed knowledge requires the configured local workspace.');
  if (!principal || principal.orgId !== 'northline' || !['operator', 'manager'].includes(principal.role) || principal.actorId !== `${principal.role}_demo` || role && principal.role !== role) throw new AppError('UNAUTHORIZED', 'This knowledge action is outside your staff authority.');
}
function queryValues(url: string) {
  const params = new URL(url).searchParams;
  if ([...params.keys()].some(key => params.getAll(key).length !== 1)) throw new AppError('INVALID_INPUT', 'Duplicate knowledge query fields are not supported.');
  return Object.fromEntries(params);
}
function sameScope(a: KnowledgeScope, b: KnowledgeScope) { return a.kind === b.kind && (a.kind === 'business' || b.kind === 'customer' && a.customerId === b.customerId); }
function verifiedDetail(value: KnowledgeDetailWorkspace, noteId: string) {
  if (!value?.head || value.head.id !== noteId || !Array.isArray(value.history) || value.history.length > 20 || !Number.isSafeInteger(value.head.version)
    || [value.pendingRevision, value.currentReviewedRevision, ...value.history].some(item => item && (item.noteId !== noteId || !sameScope(item.scope, value.head.scope) || item.authority !== 'context_only'))) throw new AppError('INTERNAL_ERROR', 'The knowledge detail could not be verified.');
  return value;
}
export async function getKnowledgeDetail(principal: Principal, noteId: string, url?: string): Promise<KnowledgeDetailWorkspace> {
  access(principal); z.uuid().parse(noteId);
  const query = detailQuery.parse(url ? queryValues(url) : {});
  return verifiedDetail(await rpc('ambassadors_relationship_knowledge_detail', { p_org: principal.orgId, p_actor: principal.actorId, p_note: noteId, p_before: query.beforeRevision ?? null }), noteId);
}
export async function listKnowledge(principal: Principal, url: string): Promise<KnowledgeListWorkspace> {
  access(principal); const query = listQuery.parse(queryValues(url));
  if (query.scope === 'business' && query.customerId) throw new AppError('INVALID_INPUT', 'Business scope cannot contain a customer.');
  const result = await rpc<KnowledgeListWorkspace>('ambassadors_relationship_knowledge_list', { p_org: principal.orgId, p_actor: principal.actorId, p_scope: query.scope ?? null, p_customer: query.customerId ?? null, p_filter: query.filter, p_cursor: query.cursor ?? null });
  if (!result || result.scope !== (query.scope ?? 'all') || result.customerId !== (query.customerId ?? null) || result.filter !== query.filter || !Array.isArray(result.heads) || result.heads.length > 20) throw new AppError('INTERNAL_ERROR', 'The knowledge list could not be verified.');
  return result;
}
export async function getKnowledgeSources(principal: Principal, url: string): Promise<KnowledgeSourceCatalog> {
  access(principal); const query = sourceQuery.parse(queryValues(url));
  const expected: KnowledgeScope = query.scope === 'business' ? { kind: 'business' } : { kind: 'customer', customerId: query.customerId! };
  const result = await rpc<KnowledgeSourceCatalog>('ambassadors_relationship_knowledge_sources', { p_org: principal.orgId, p_actor: principal.actorId, p_scope: query.scope, p_customer: query.customerId ?? null, p_cursor: query.cursor ?? null });
  if (!result?.scope || !sameScope(result.scope, expected) || !Array.isArray(result.sources) || result.sources.length > 20
    || result.sources.some(item => item.scope.kind !== 'business' && !sameScope(item.scope, expected))) throw new AppError('INTERNAL_ERROR', 'The knowledge source picker could not be verified.');
  return result;
}

type KnowledgeCommand = { action: 'propose'; input: z.infer<typeof proposeKnowledgeInput> }
  | { action: 'correct'; noteId: string; input: z.infer<typeof correctKnowledgeInput> }
  | { action: 'review'; noteId: string; revisionId: string; input: z.infer<typeof reviewKnowledgeInput> }
  | { action: 'retract'; noteId: string; input: z.infer<typeof retractKnowledgeInput> };
export async function commandKnowledge(principal: Principal, command: KnowledgeCommand): Promise<KnowledgeMutation> {
  access(principal, ['propose', 'correct'].includes(command.action) ? 'operator' : 'manager');
  const schema = command.action === 'propose' ? proposeKnowledgeInput : command.action === 'correct' ? correctKnowledgeInput : command.action === 'review' ? reviewKnowledgeInput : retractKnowledgeInput;
  const parsed = schema.parse(command.input);
  if (parsed.expectedActorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'The active staff identity changed. Refresh before submitting knowledge.');
  const { expectedActorId: _, idempotencyKey: key, ...input } = parsed;
  const noteId = command.action === 'propose' ? null : z.uuid().parse(command.noteId);
  const revisionId = command.action === 'review' ? z.uuid().parse(command.revisionId) : command.action === 'retract' ? command.input.currentReviewedRevisionId : null;
  const raw = await rpc<KnowledgeReceipt>('ambassadors_relationship_knowledge_command', { p_org: principal.orgId, p_actor: principal.actorId, p_action: command.action, p_note: noteId, p_revision: revisionId, p_input: input, p_key: key });
  const receipt = receiptSchema.safeParse(raw);
  if (!receipt.success || receipt.data.actorId !== principal.actorId || receipt.data.idempotencyKey !== key || receipt.data.action !== command.action
    || receipt.data.headVersion !== (command.action === 'propose' ? 1 : command.input.expectedHeadVersion + 1)
    || (noteId && receipt.data.noteId !== noteId) || (revisionId && receipt.data.revisionId !== revisionId)
    || (command.action === 'propose' && !sameScope(receipt.data.scope, command.input.scope))
    || receipt.data.decision !== (command.action === 'review' ? command.input.decision : null)) throw new AppError('INTERNAL_ERROR', 'The knowledge command receipt could not be verified.');
  const workspace = await getKnowledgeDetail(principal, receipt.data.noteId);
  if (!sameScope(workspace.head.scope, receipt.data.scope) || workspace.head.version < receipt.data.headVersion) throw new AppError('INTERNAL_ERROR', 'The fresh knowledge detail does not match its receipt.');
  return { receipt: receipt.data as KnowledgeReceipt, workspace };
}
