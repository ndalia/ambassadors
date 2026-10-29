import { z } from 'zod';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id } from '../validation';

const command = z.object({ id: z.uuid(), customerId: id, sourceTaskId: z.uuid(), sourceProductId: id, sourceReceiptId: z.uuid(),
  feedbackRevision: z.number().int().nonnegative(), brainRevision: z.number().int().nonnegative(),
  state: z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']),
  step: z.enum(['queued', 'preparing', 'reasoning', 'delivery', 'done']), version: z.number().int().nonnegative(), reasonCode: z.string().nullable(),
  taskId: z.uuid().nullable(), taskVersion: z.number().int().nonnegative().nullable(), reasoningReceiptId: z.uuid().nullable(), deliveryReceiptId: z.uuid().nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }) });
const feedbackResult = z.object({ customerId: id, productId: id, value: z.enum(['more_like_this', 'not_for_me', 'clear']), revision: z.number().int().nonnegative(), changed: z.boolean() });
type Callback = { botDigest: string; chatHash: string; handleHash: string; messageId: string; callbackId: string; updateId: number };
export async function applyTelegramFeedback(input: Callback, refresh: boolean): Promise<void> {
  const result = await rpc(refresh ? 'ambassadors_local_telegram_feedback_refresh_request' : 'ambassadors_local_telegram_feedback_apply', {
    p_org: ORG_ID, p_bot_digest: input.botDigest, p_chat_hash: input.chatHash, p_handle_hash: input.handleHash,
    p_message_id: input.messageId, p_callback_id: input.callbackId, p_update_id: input.updateId,
  });
  if (!(refresh ? command : feedbackResult).safeParse(result).success) throw new AppError('INTERNAL_ERROR', 'The Telegram feedback result could not be verified.');
}
export async function listTelegramFeedbackRefreshes(principal: Principal, customerId: string) {
  const customer = id.parse(customerId);
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Local feedback storage is required.');
  const result = z.object({ customerId: id, commands: z.array(command).max(20) }).safeParse(await rpc('ambassadors_local_telegram_feedback_refresh_list', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customer }));
  if (!result.success || result.data.customerId !== customer || result.data.commands.some(item => item.customerId !== customer)) throw new AppError('INTERNAL_ERROR', 'The feedback refresh list could not be verified.');
  return result.data;
}
