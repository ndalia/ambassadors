import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CustomerReplyResponse, CustomerReplyResponseWorkspace } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';

export const operatorReplyInput = z.object({ text: z.string().min(1).max(4096).refine(value => Boolean(value.trim())),
  expectedReplyVersion: z.number().int().positive().max(2_147_483_647), idempotencyKey }).strict();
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
export async function getOperatorReply(principal: Principal, replyId: string): Promise<CustomerReplyResponseWorkspace> {
  access(principal);
  const result = await rpc<CustomerReplyResponseWorkspace>('ambassadors_local_customer_reply_response_get', { p_org: ORG_ID, p_actor: principal.actorId, p_reply: z.uuid().parse(replyId) });
  const enabled = operatorRepliesEnabled();
  return { replyId: result.replyId, replyVersion: result.replyVersion, customerId: result.customerId, canRespond: principal.role === 'operator' && enabled && result.canRespond,
    blockedReason: principal.role !== 'operator' ? 'OPERATOR_REQUIRED' : !enabled ? 'TRANSPORT_DISABLED' : result.blockedReason,
    response: result.response ? operatorReplyView(result.response) : null };
}
export async function queueOperatorReply(principal: Principal, replyId: string, input: z.infer<typeof operatorReplyInput>): Promise<CustomerReplyResponse> {
  access(principal,true);
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token)) throw new AppError('NOT_CONFIGURED', 'The Telegram bot is not configured.');
  return operatorReplyView(await rpc<CustomerReplyResponse>('ambassadors_local_customer_reply_response_enqueue', { p_org: ORG_ID, p_actor: principal.actorId,
    p_reply: z.uuid().parse(replyId), p_expected_version: input.expectedReplyVersion, p_text: input.text, p_key: input.idempotencyKey,
    p_bot_digest: createHash('sha256').update(token).digest('hex') }));
}
