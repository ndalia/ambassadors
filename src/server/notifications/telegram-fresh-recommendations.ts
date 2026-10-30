import { z } from 'zod';
import { rpc } from '../db';
import { AppError } from '../errors';
import { telegramFeedbackRefreshCommandSchema } from '../agents/telegram-feedback';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const binding = z.object({ botDigest: digest, chatHash: digest, handleHash: digest }).strict();
const callback = binding.extend({ messageId: z.string().regex(/^[1-9][0-9]{0,19}$/), callbackId: z.string().min(1).max(128),
  updateId: z.number().int().nonnegative().safe() }).strict();
const resultSchema = z.object({ outcome: z.enum(['requested', 'already_requested', 'request_in_progress']),
  customerId: z.string().min(1).max(120), childReceiptId: z.uuid(), command: telegramFeedbackRefreshCommandSchema.nullable(),
}).strict().refine(value => value.outcome === 'request_in_progress' ? value.command === null
  : value.command !== null && value.command.origin === 'fresh_request' && value.command.customerId === value.customerId
    && value.command.sourceReceiptId === value.childReceiptId);
function args(input: z.infer<typeof binding>) {
  return { p_org: 'northline', p_bot_digest: input.botDigest, p_chat_hash: input.chatHash, p_handle_hash: input.handleHash };
}
export async function resolveTelegramFreshRecommendations(input: z.infer<typeof binding>): Promise<unknown> {
  return rpc('ambassadors_local_telegram_feedback_fresh_resolve', args(binding.parse(input)));
}
export async function requestTelegramFreshRecommendations(input: z.infer<typeof callback>) {
  const parsed = callback.parse(input);
  const result = resultSchema.safeParse(await rpc('ambassadors_local_telegram_feedback_fresh_request', { ...args(parsed),
    p_message_id: parsed.messageId, p_callback_id: parsed.callbackId, p_update_id: parsed.updateId }));
  if (!result.success) throw new AppError('INTERNAL_ERROR', 'The fresh recommendation request could not be verified.');
  return result.data;
}
