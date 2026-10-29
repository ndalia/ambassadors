import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CustomerReplyResponse, CustomerReplyResponseWorkspace } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';

export const operatorReplyInput = z.object({ text: z.string().min(1).max(4096).refine(value => Boolean(value.trim())),
  expectedReplyVersion: z.number().int().positive().max(2_147_483_647), idempotencyKey }).strict();
export const operatorReplyReviewInput = z.object({ expectedReviewVersion: z.literal(0), notes: z.string().trim().min(10).max(2000), idempotencyKey }).strict();
const reviewSchema = z.object({ version:z.union([z.literal(0),z.literal(1)]),status:z.enum(['unreviewed','acknowledged']),
  notes:z.string().min(10).max(2000).nullable(),reviewedBy:z.string().min(1).max(120).nullable(),reviewedAt:z.string().datetime({offset:true}).nullable(),canAcknowledge:z.boolean(),
  blockedReason:z.enum(['MANAGER_REQUIRED','OUTCOME_KNOWN','NOT_UNCERTAIN','ALREADY_ACKNOWLEDGED']).nullable() });
export function operatorRepliesEnabled(): boolean {
  return process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'
    && process.env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true' && process.env.AMBASSADORS_OPERATOR_REPLIES_ENABLED === 'true' && process.env.AMBASSADORS_CUSTOMER_REPLIES_ENABLED === 'true'
    && process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true';
}
function access(principal: Principal, mutation = false): void {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Operator responses require the local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator','manager'].includes(principal.role) || (mutation && principal.role !== 'operator')) throw new AppError('UNAUTHORIZED', 'An operator must author support responses.');
  if (mutation && !operatorRepliesEnabled()) throw new AppError('NOT_CONFIGURED', 'Operator responses are not enabled.');
}
export function operatorReplyView(response: CustomerReplyResponse): CustomerReplyResponse {
  return { id: response.id, replyId: response.replyId, customerId: response.customerId, text: response.text, status: response.status,
    createdBy: response.createdBy, createdAt: response.createdAt, updatedAt: response.updatedAt, acceptedAt: response.acceptedAt, reasonCode: response.reasonCode };
}
function workspaceView(principal: Principal, result: CustomerReplyResponseWorkspace): CustomerReplyResponseWorkspace {
  const parsed = reviewSchema.safeParse(result.review);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR','The operator-response review could not be verified.');
  const review = parsed.data;
  const enabled = operatorRepliesEnabled();
  return { replyId: result.replyId, replyVersion: result.replyVersion, customerId: result.customerId, canRespond: principal.role === 'operator' && enabled && result.canRespond,
    blockedReason: principal.role !== 'operator' ? 'OPERATOR_REQUIRED' : !enabled ? 'TRANSPORT_DISABLED' : result.blockedReason,
    response: result.response ? operatorReplyView(result.response) : null,
    review: { ...review, canAcknowledge: principal.role==='manager' && review.canAcknowledge,
      blockedReason: principal.role==='manager' ? review.blockedReason : 'MANAGER_REQUIRED' } };
}
export async function getOperatorReply(principal: Principal, replyId: string): Promise<CustomerReplyResponseWorkspace> {
  access(principal);
  return workspaceView(principal,await rpc<CustomerReplyResponseWorkspace>('ambassadors_local_customer_reply_response_get', { p_org: ORG_ID, p_actor: principal.actorId, p_reply: z.uuid().parse(replyId) }));
}
export async function acknowledgeOperatorReply(principal: Principal, replyId: string, input: z.infer<typeof operatorReplyReviewInput>): Promise<CustomerReplyResponseWorkspace> {
  access(principal);
  if (principal.role!=='manager') throw new AppError('UNAUTHORIZED','A manager must acknowledge uncertain response investigations.');
  return workspaceView(principal,await rpc<CustomerReplyResponseWorkspace>('ambassadors_local_customer_reply_response_review',{p_org:ORG_ID,p_actor:principal.actorId,
    p_reply:z.uuid().parse(replyId),p_expected_review_version:input.expectedReviewVersion,p_notes:input.notes,p_key:input.idempotencyKey}));
}
export async function queueOperatorReply(principal: Principal, replyId: string, input: z.infer<typeof operatorReplyInput>): Promise<CustomerReplyResponse> {
  access(principal,true);
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token)) throw new AppError('NOT_CONFIGURED', 'The Telegram bot is not configured.');
  return operatorReplyView(await rpc<CustomerReplyResponse>('ambassadors_local_customer_reply_response_enqueue', { p_org: ORG_ID, p_actor: principal.actorId,
    p_reply: z.uuid().parse(replyId), p_expected_version: input.expectedReplyVersion, p_text: input.text, p_key: input.idempotencyKey,
    p_bot_digest: createHash('sha256').update(token).digest('hex') }));
}
