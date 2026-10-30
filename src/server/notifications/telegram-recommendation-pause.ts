import { z } from 'zod';
import { rpc } from '../db';
import { AppError } from '../errors';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const bindingInput = z.object({ botDigest: digest, chatHash: digest, handleHash: digest }).strict();
const callbackInput = bindingInput.extend({ messageId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  callbackId: z.string().min(1).max(128), updateId: z.number().int().nonnegative().safe() }).strict();
const preference = z.enum(['proactive', 'transactional', 'none']);
const revision = z.number().int().nonnegative().safe();
const receipt = z.object({ id: z.uuid(), customerId: z.string().min(1).max(120), childReceiptId: z.uuid(),
  previousPreference: preference, preference, changed: z.boolean(), replayed: z.boolean(),
  previousContextRevision: revision, contextRevision: revision, appliedAt: z.string().datetime({ offset: true }),
}).strict().refine(value => value.previousPreference === 'proactive'
  ? value.preference === 'transactional' && value.changed && value.contextRevision === value.previousContextRevision + 1
  : value.preference === value.previousPreference && !value.changed && value.contextRevision === value.previousContextRevision);

type BindingInput = z.infer<typeof bindingInput>;
type CallbackInput = z.infer<typeof callbackInput>;
function args(input: BindingInput) {
  return { p_org: 'northline', p_bot_digest: input.botDigest, p_chat_hash: input.chatHash, p_handle_hash: input.handleHash };
}

export async function resolveTelegramRecommendationPause(input: BindingInput): Promise<unknown> {
  return rpc('ambassadors_local_telegram_pause_resolve', args(bindingInput.parse(input)));
}

export async function applyTelegramRecommendationPause(input: CallbackInput) {
  const parsed = callbackInput.parse(input);
  const result = receipt.safeParse(await rpc('ambassadors_local_telegram_pause_apply', { ...args(parsed),
    p_message_id: parsed.messageId, p_callback_id: parsed.callbackId, p_update_id: parsed.updateId }));
  if (!result.success) throw new AppError('INTERNAL_ERROR', 'The saved Telegram preference could not be verified.');
  return result.data;
}
