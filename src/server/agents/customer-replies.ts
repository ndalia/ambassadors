import { z } from 'zod';
import type { CustomerReply, CustomerReplyList } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { idempotencyKey } from '../validation';
import { hostedPilotEnabled } from '../runtime';

export const customerReplyReviewInput = z.object({ status: z.enum(['reviewed', 'resolved']), notes: z.string().trim().min(10).max(2000),
  expectedVersion: z.number().int().positive(), idempotencyKey }).strict();
const providerId = z.string().regex(/^[1-9][0-9]{0,19}$/);
const intakeInput = z.object({ botDigest: z.string().regex(/^[a-f0-9]{64}$/), updateId: z.number().int().nonnegative().safe(),
  chatId: providerId, senderId: providerId, messageId: providerId, replyMessageId: providerId,
  replyFromBot: z.literal(true), isPrivate: z.literal(true), text: z.string().min(1).max(4096) }).strict();
export type CustomerReplyIntake = { botDigest: string; updateId: number; chatId: string; senderId: string; messageId: string; replyMessageId: string; replyFromBot: boolean; isPrivate: boolean; text: string };
export type CustomerReplyIntakeResult = { disposition: 'accepted' | 'duplicate' | 'ignored'; replyId?: string; reason?: string };
export function customerRepliesEnabled(): boolean {
  return process.env.AMBASSADORS_CUSTOMER_REPLIES_ENABLED === 'true' && ((process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true') || hostedPilotEnabled());
}
function staff(principal: Principal, mutation = false): void {
  if (!isDbConfigured() || (!hostedPilotEnabled() && (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true'))) throw new AppError('NOT_CONFIGURED', 'The customer reply inbox requires the configured workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role) || (mutation && principal.role !== 'operator')) {
    throw new AppError('UNAUTHORIZED', mutation ? 'An operator must review customer replies.' : 'A staff session is required.');
  }
  if (mutation && !customerRepliesEnabled()) throw new AppError('NOT_CONFIGURED', 'The customer reply inbox is not enabled.');
}
function publicReply(reply: CustomerReply): CustomerReply {
  return { id: reply.id, customerId: reply.customerId, customerName: reply.customerName, text: reply.text,
    source: { kind: reply.source.kind, id: reply.source.id, referenceId: reply.source.referenceId }, status: reply.status, version: reply.version,
    receivedAt: reply.receivedAt, reviewNotes: reply.reviewNotes, reviewedBy: reply.reviewedBy, reviewedAt: reply.reviewedAt };
}
export async function listCustomerReplies(principal: Principal, customerId?: string): Promise<CustomerReplyList> {
  staff(principal);
  const result = await rpc<CustomerReplyList>('ambassadors_local_customer_replies_list', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customerId ?? null });
  return { replies: result.replies.map(publicReply) };
}
export async function reviewCustomerReply(principal: Principal, replyId: string, input: z.infer<typeof customerReplyReviewInput>): Promise<CustomerReply> {
  staff(principal, true);
  const result = await rpc<CustomerReply>('ambassadors_local_customer_reply_review', { p_org: ORG_ID, p_actor: principal.actorId, p_reply: z.uuid().parse(replyId),
    p_status: input.status, p_notes: input.notes, p_expected_version: input.expectedVersion, p_key: input.idempotencyKey });
  return publicReply(result);
}
/** Internal poller input. Customer identity and source are resolved only inside the atomic SQL intake. */
export async function intakeCustomerReply(raw: CustomerReplyIntake): Promise<CustomerReplyIntakeResult> {
  if (!customerRepliesEnabled()) return { disposition: 'ignored', reason: 'disabled' };
  const parsed = intakeInput.safeParse(raw);
  if (!parsed.success || parsed.data.chatId !== parsed.data.senderId || !parsed.data.text.trim()) return { disposition: 'ignored', reason: 'invalid_message' };
  const input = parsed.data;
  return rpc('ambassadors_local_customer_reply_intake', { p_bot_digest: input.botDigest, p_update_id: input.updateId, p_chat_id: input.chatId,
    p_sender_id: input.senderId, p_message_id: input.messageId, p_reply_message_id: input.replyMessageId, p_reply_from_bot: true, p_private: true, p_text: input.text });
}
