import { z } from 'zod';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';

const step = z.enum(['queued', 'preparing', 'reasoning', 'delivery', 'done']);
export const telegramRecommendationDispositionSchema = z.object({ id: z.uuid(), commandId: z.uuid(), customerId: id,
  actorId: z.literal('manager_demo'), originalReasonCode: z.string().max(80).nullable(), originalStep: step,
  originalVersion: z.number().int().nonnegative().safe(), createdAt: z.string().datetime({ offset: true }) }).strict();
export const telegramFeedbackRefreshCommandSchema = z.object({ id: z.uuid(), customerId: id, sourceTaskId: z.uuid(), sourceProductId: id, sourceReceiptId: z.uuid(),
  feedbackRevision: z.number().int().nonnegative().safe(), brainRevision: z.number().int().nonnegative().safe(),
  state: z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']),
  step, version: z.number().int().nonnegative().safe(), reasonCode: z.string().max(80).nullable(),
  taskId: z.uuid().nullable(), taskVersion: z.number().int().nonnegative().nullable(), reasoningReceiptId: z.uuid().nullable(), deliveryReceiptId: z.uuid().nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }),
  origin: z.enum(['feedback_refresh', 'fresh_request']).optional(), expiresAt: z.string().datetime({ offset: true }).optional(),
  disposition: telegramRecommendationDispositionSchema.nullable().optional(),
}).strict().refine(value => (value.origin !== 'fresh_request' || Boolean(value.expiresAt))
  && (!value.disposition || value.origin === 'fresh_request' && value.disposition.commandId === value.id
    && value.disposition.customerId === value.customerId && value.disposition.originalVersion < value.version));
const feedbackResult = z.object({ customerId: id, productId: id, value: z.enum(['more_like_this', 'not_for_me', 'clear']), revision: z.number().int().nonnegative(), changed: z.boolean() });
type Callback = { botDigest: string; chatHash: string; handleHash: string; messageId: string; callbackId: string; updateId: number };
export async function applyTelegramFeedback(input: Callback, refresh: boolean): Promise<void> {
  const result = await rpc(refresh ? 'ambassadors_local_telegram_feedback_refresh_request' : 'ambassadors_local_telegram_feedback_apply', {
    p_org: ORG_ID, p_bot_digest: input.botDigest, p_chat_hash: input.chatHash, p_handle_hash: input.handleHash,
    p_message_id: input.messageId, p_callback_id: input.callbackId, p_update_id: input.updateId,
  });
  if (!(refresh ? telegramFeedbackRefreshCommandSchema : feedbackResult).safeParse(result).success) throw new AppError('INTERNAL_ERROR', 'The Telegram feedback result could not be verified.');
}
export async function listTelegramFeedbackRefreshes(principal: Principal, customerId: string) {
  const customer = id.parse(customerId);
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access is required.');
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Local feedback storage is required.');
  const result = z.object({ customerId: id, commands: z.array(telegramFeedbackRefreshCommandSchema).max(20) }).strict().safeParse(await rpc('ambassadors_local_telegram_feedback_refresh_list', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customer }));
  if (!result.success || result.data.customerId !== customer || result.data.commands.some(item => item.customerId !== customer)) throw new AppError('INTERNAL_ERROR', 'The feedback refresh list could not be verified.');
  return result.data;
}

export const releaseTelegramRecommendationInput = z.object({ expectedVersion: z.number().int().nonnegative().max(2_147_483_647), idempotencyKey }).strict();
export async function releaseTelegramRecommendationRequest(principal: Principal, customerId: string, commandId: string,
  input: z.infer<typeof releaseTelegramRecommendationInput>) {
  if (!principal || principal.orgId !== ORG_ID || principal.role !== 'manager' || principal.actorId !== 'manager_demo') {
    throw new AppError('UNAUTHORIZED', 'A Manager session is required to release this request.');
  }
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'Recommendation request review requires the configured local workspace.');
  }
  const customer = id.parse(customerId); const commandIdValue = z.uuid().parse(commandId); const parsed = releaseTelegramRecommendationInput.parse(input);
  const result = z.object({ command: telegramFeedbackRefreshCommandSchema, disposition: telegramRecommendationDispositionSchema }).strict().safeParse(
    await rpc('ambassadors_local_telegram_feedback_refresh_release', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customer,
      p_id: commandIdValue, p_expected_version: parsed.expectedVersion, p_key: parsed.idempotencyKey }));
  if (!result.success || result.data.command.customerId !== customer || result.data.command.id !== commandIdValue
    || result.data.command.origin !== 'fresh_request' || result.data.disposition.customerId !== customer
    || result.data.disposition.commandId !== commandIdValue || result.data.disposition.actorId !== principal.actorId
    || result.data.disposition.originalVersion !== parsed.expectedVersion
    || JSON.stringify(result.data.command.disposition) !== JSON.stringify(result.data.disposition)) {
    throw new AppError('INTERNAL_ERROR', 'The recommendation request release could not be verified.');
  }
  return result.data;
}
