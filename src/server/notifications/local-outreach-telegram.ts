import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { generateTaskReasoning, getOptionalTaskReasoning, getTaskReasoning } from '../agents/task-reasoning';
import { intakeCustomerReply, type CustomerReplyIntake, type CustomerReplyIntakeResult } from '../agents/customer-replies';
import { getCustomerContext } from '../agents/customer-context';
import { recordTelegramProductSelection } from '../agents/shopping-actions';
import { getRecommendationFeedback } from '../agents/recommendation-feedback';
import { applyTelegramFeedback } from '../agents/telegram-feedback';
import { telegramRequestPayload, validateTelegramPhoto } from './telegram-photo';
import { skincareDropAccess } from '../domain/skincare';
import { productVisuals } from '../../fixtures/product-visuals';
import type { LocalTelegramConnectionStatus, LocalTelegramPreview, LocalTelegramReceipt, ShoppingActionName, TelegramContactPurpose, TelegramProductCard } from '../../contracts';
import { cancelTask, getTask, advanceTask } from '../agents/customer-agent';
import { getCustomerOutreach } from '../agents/customer-outreach';
import { assertSameOrigin, resolvePrincipal, type Principal } from '../auth';
import { rpc } from '../db';
import { AppError } from '../errors';
import { getCatalogWithStockByIds, getCustomer } from '../repositories/reads';
import { idempotencyKey } from '../validation';
import { assertLocalOutreachRequest } from './local-outreach-http';
import { A2UI_VERSION, buildTaskSurface, validateTaskAction, type SurfaceTask } from '../protocols/a2ui/task-surface';
import { buildShoppingSurface, validateShoppingAction, type ShoppingSurfaceWire } from '../protocols/a2ui/shopping-surface';
import { resolveTelegramContact, verifyTelegramLinkProof } from './telegram-contacts';
import { applyTelegramRecommendationPause, resolveTelegramRecommendationPause } from './telegram-recommendation-pause';
import { requestTelegramFreshRecommendations, resolveTelegramFreshRecommendations } from './telegram-fresh-recommendations';

if (typeof window !== 'undefined') throw new Error('Local Telegram access is server-only.');

const customerId = z.union([
  z.enum(['maya', 'jordan', 'priya']),
  z.string().regex(/^customer-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
]);
const actionName = z.enum(['resume_task', 'cancel_task']);
const taskId = z.uuid();
const botToken = z.string().regex(/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/);
const chatId = z.string().regex(/^[1-9][0-9]{0,19}$/);
const status = z.enum(['sending', 'accepted', 'failed', 'unknown']);
const childOutcome = z.enum(['accepted', 'failed', 'unknown']);
const callbackAction = z.enum(['resume_task', 'cancel_task', 'explain_product', 'choose_product', 'more_options', 'feedback_more_like_this', 'feedback_not_for_me', 'feedback_clear', 'show_updated_picks', 'pause_recommendations', 'request_fresh_recommendations']);
const taskAction = z.enum(['resume_task', 'cancel_task']);
const productAction = z.enum(['explain_product', 'choose_product', 'more_options', 'feedback_more_like_this', 'feedback_not_for_me', 'feedback_clear', 'show_updated_picks', 'pause_recommendations', 'request_fresh_recommendations']);
const contactPurpose = z.enum(['transactional', 'transactional_and_proactive']);
const receiptSchema = z.object({
  id: z.uuid(), taskId: z.uuid(), customerId, taskVersion: z.number().int().nonnegative().safe(),
  contactId: z.uuid().nullable().optional(), contactRevision: z.number().int().nonnegative().nullable().optional(),
  contactPurpose: contactPurpose.nullable().optional(),
  status, messageId: z.string().max(128).nullable(),
  providerStatus: z.string().max(40).nullable(), errorCode: z.string().regex(/^[A-Z0-9_]{1,80}$/).nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), newlyReserved: z.boolean().optional(),
}).strict();
const sendInput = z.object({ expectedVersion: z.number().int().nonnegative().max(2_147_483_647), idempotencyKey }).strict();
const callbackBindingSchema = z.object({
  taskId: z.uuid(), customerId, taskVersion: z.number().int().nonnegative().max(2_147_483_647),
  contactId: z.uuid().nullable().optional(), contactRevision: z.number().int().nonnegative().nullable().optional(),
  contactPurpose: contactPurpose.nullable().optional(),
  sourceComponentId: z.string().min(1).max(160), actionName: callbackAction,
  receiptId: z.uuid(), childReceiptId: z.uuid().optional(), productId: z.string().min(1).max(128).optional(),
  expectedFeedbackRevision: z.number().int().nonnegative().max(2_147_483_647).optional(),
  expiresAt: z.string().datetime({ offset: true }), messageId: z.string().min(1).max(128),
}).strict();
const childReceiptSchema = z.object({
  id: z.uuid(), parentReceiptId: z.uuid(), taskId: z.uuid(), customerId, taskVersion: z.number().int().nonnegative().safe(),
  contactId: z.uuid().nullable().optional(), contactRevision: z.number().int().nonnegative().nullable().optional(),
  contactPurpose: contactPurpose.nullable().optional(),
  productId: z.string().min(1).max(128), status, messageId: z.string().max(128).nullable(),
  providerStatus: z.string().max(40).nullable(), errorCode: z.string().regex(/^[A-Z0-9_]{1,80}$/).nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), newlyReserved: z.boolean().optional(),
}).strict();

type ReceiptRow = z.infer<typeof receiptSchema>;
type TelegramContactIntent = 'transactional' | 'proactive';
type ResolvedTelegramContact = {
  id: string; customerId: string; mode: 'shared_demo' | 'customer_linked'; status: 'active' | 'revoked';
  purpose: TelegramContactPurpose; revision: number; botDigest: string; chatId: string; recipientLabel: string;
  verifiedAt?: string;
};
type ResolveTelegramContact = (customerId: string, purpose: TelegramContactIntent,
  expected?: { contactId: string; revision: number }) => Promise<ResolvedTelegramContact | null>;
type TelegramConfig = { token: string; chatId: string; recipientMasked: string; callbackKey: Buffer; botDigest: string };
type CallbackReservation = ContactSnapshot & { handleHash: string; sourceComponentId: string; actionName: z.infer<typeof callbackAction>; expiresAt: string };
type ProductCallbackReservation = ContactSnapshot & { handleHash: string; sourceComponentId: string; actionName: ShoppingActionName; expiresAt: string; expectedFeedbackRevision?: number };
type ContactSnapshot = { contactId: string; contactRevision: number; contactPurpose: TelegramContactPurpose };
type ReserveInput = ContactSnapshot & { orgId: 'northline'; actorId: string; taskId: string; taskVersion: number; idempotencyKey: string; fingerprint: string; chatHash: string; botDigest: string; callbacks: CallbackReservation[] };
type SettleInput = Omit<ReserveInput, 'chatHash' | 'callbacks'> & { status: 'accepted' | 'failed' | 'unknown'; messageId: string | null; errorCode: string | null };
type GetInput = { orgId: 'northline'; actorId: string; taskId: string; id: string };
type ChildReserveInput = { orgId: 'northline'; actorId: string; taskId: string; parentId: string; taskVersion: number; productId: string;
  idempotencyKey: string; fingerprint: string; chatHash: string; botDigest: string; contactId: string; contactRevision: number; contactPurpose: TelegramContactPurpose; callbacks: ProductCallbackReservation[] };
type ChildSettleInput = ContactSnapshot & { orgId: 'northline'; actorId: string; taskId: string; id: string; status: 'accepted' | 'failed' | 'unknown'; messageId: string | null; errorCode: string | null };
type ReplyMessageOutcome = 'unthreaded' | 'private_sender_required' | 'bot_reply_required' | 'disabled' | 'invalid_text' | 'source_not_found' | 'contact_not_current' | 'ambiguous_source' | 'intake_ignored';
type TelegramUpdate = {
  update_id: number;
  message?: { message_id?: number; text?: string; from?: { id: number; is_bot?: boolean }; chat: { id: number | string; type?: string };
    reply_to_message?: { message_id: number; from?: { id: number; is_bot?: boolean } } };
  callback_query?: { id: string; data?: string; from: { id: number; is_bot?: boolean }; message?: { message_id: number; chat: { id: number; type?: string } } };
};
type TelegramApi = {
  sendMessage(config: TelegramConfig, text: string, keyboard: { text: string; callback_data: string }[][]): Promise<{ messageId: string }>;
  sendPhoto(config: TelegramConfig, photoUrl: string, caption: string, keyboard: { text: string; callback_data: string }[][]): Promise<{ messageId: string }>;
  editMessageCaption(config: TelegramConfig, messageId: string, caption: string): Promise<void>;
  getUpdates(config: TelegramConfig, offset: number): Promise<TelegramUpdate[]>;
  answerCallbackQuery(config: TelegramConfig, id: string, text: string): Promise<void>;
};
type LocalTelegramStore = {
  dispatchGuard(input: { orgId: 'northline'; actorId: string; taskId: string; taskVersion: number; receiptId: string; fingerprint: string; child: boolean }): Promise<unknown>;
  reserve(input: ReserveInput): Promise<unknown>;
  settle(input: SettleInput): Promise<unknown>;
  noteIntro?(input: SettleInput): Promise<unknown>;
  get(input: GetInput): Promise<unknown>;
  resolveCallback(input: { orgId: 'northline'; chatHash: string; handleHash: string }): Promise<unknown>;
  childReserve(input: ChildReserveInput): Promise<unknown>;
  childSettle(input: ChildSettleInput): Promise<unknown>;
  resolveProductCallback(input: { orgId: 'northline'; chatHash: string; handleHash: string }): Promise<unknown>;
  getOffset(botDigest: string): Promise<unknown>;
  setOffset(botDigest: string, offset: number): Promise<unknown>;
};

const defaultStore: LocalTelegramStore = {
  dispatchGuard: input => rpc('ambassadors_local_recommendation_dispatch_guard', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_task_version: input.taskVersion,
    p_receipt: input.receiptId, p_fingerprint: input.fingerprint, p_child: input.child,
  }),
  reserve: input => rpc('ambassadors_local_telegram_reserve', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_task_version: input.taskVersion,
    p_key: input.idempotencyKey, p_fingerprint: input.fingerprint, p_chat_hash: input.chatHash,
    p_callbacks: input.callbacks, p_bot_digest: input.botDigest, p_contact_id: input.contactId,
    p_contact_revision: input.contactRevision, p_contact_purpose: input.contactPurpose,
  }),
  settle: input => rpc('ambassadors_local_telegram_settle', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_key: input.idempotencyKey,
    p_fingerprint: input.fingerprint, p_status: input.status, p_message_id: input.messageId, p_error_code: input.errorCode,
    p_contact_id: input.contactId, p_contact_revision: input.contactRevision, p_contact_purpose: input.contactPurpose,
  }),
  noteIntro: input => rpc('ambassadors_local_telegram_note_intro', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_key: input.idempotencyKey,
    p_fingerprint: input.fingerprint, p_message_id: input.messageId,
  }),
  get: input => rpc('ambassadors_local_telegram_get', { p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_id: input.id }),
  resolveCallback: input => rpc('ambassadors_local_telegram_resolve_callback', {
    p_org: input.orgId, p_chat_hash: input.chatHash, p_handle_hash: input.handleHash,
  }),
  childReserve: input => rpc('ambassadors_local_telegram_child_reserve', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_parent_id: input.parentId,
    p_task_version: input.taskVersion, p_product_id: input.productId, p_key: input.idempotencyKey,
    p_fingerprint: input.fingerprint, p_chat_hash: input.chatHash, p_callbacks: input.callbacks,
    p_bot_digest: input.botDigest, p_contact_id: input.contactId, p_contact_revision: input.contactRevision,
    p_contact_purpose: input.contactPurpose,
  }),
  childSettle: input => rpc('ambassadors_local_telegram_child_settle', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_id: input.id,
    p_status: input.status, p_message_id: input.messageId, p_error_code: input.errorCode,
    p_contact_id: input.contactId, p_contact_revision: input.contactRevision, p_contact_purpose: input.contactPurpose,
  }),
  resolveProductCallback: input => rpc('ambassadors_local_telegram_product_resolve_callback', {
    p_org: input.orgId, p_chat_hash: input.chatHash, p_handle_hash: input.handleHash,
  }),
  getOffset: botDigest => rpc('ambassadors_local_telegram_get_offset', { p_bot_digest: botDigest }),
  setOffset: (botDigest, offset) => rpc('ambassadors_local_telegram_set_offset', { p_bot_digest: botDigest, p_offset: offset }),
};

function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function maskedChat(value: string | undefined): string | null {
  const parsed = chatId.safeParse(value);
  return parsed.success ? `…${parsed.data.slice(-4)}` : null;
}

function readConfiguration(env: NodeJS.ProcessEnv): { status: LocalTelegramConnectionStatus; config?: TelegramConfig } {
  const missing: string[] = [];
  const add = (key: string) => { if (!missing.includes(key)) missing.push(key); };
  if (env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true') add('AMBASSADORS_LOCAL_TELEGRAM_ENABLED');
  if ((env.AMBASSADORS_AUTH_MODE || 'local').toLowerCase() !== 'local') add('AMBASSADORS_AUTH_MODE=local');
  if (env.AMBASSADORS_LOCAL_DEMO !== 'true') add('AMBASSADORS_LOCAL_DEMO');
  if (!env.AMBASSADORS_SESSION_SECRET || env.AMBASSADORS_SESSION_SECRET.length < 32) add('AMBASSADORS_SESSION_SECRET');
  const token = botToken.safeParse(env.TELEGRAM_BOT_TOKEN);
  if (!token.success) add('TELEGRAM_BOT_TOKEN');
  const chat = chatId.safeParse(env.TELEGRAM_CHAT_ID);
  const recipientMasked = maskedChat(env.TELEGRAM_CHAT_ID);
  const connection: LocalTelegramConnectionStatus = {
    configured: missing.length === 0,
    enabled: env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true',
    recipientMasked,
    missing,
    provider: 'telegram',
    mode: 'local_only',
  };
  if (!connection.configured || !token.success || !env.AMBASSADORS_SESSION_SECRET) return { status: connection };
  const callbackKey = createHmac('sha256', token.data).update('ambassadors-local-telegram-callback-v1').digest();
  return { status: connection, config: { token: token.data, chatId: chat.success ? chat.data : '', recipientMasked: recipientMasked ?? '', callbackKey,
    botDigest: hash(token.data) } };
}

export class TelegramApiError extends Error {
  constructor(readonly code: number | null, readonly definitive: boolean) { super('Telegram Bot API request failed.'); }
}

export function createTelegramApi(fetchImpl: typeof fetch): TelegramApi {
  async function call(config: TelegramConfig, method: string, payload: Record<string, unknown>, allowUnchanged = false): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${config.token}/${method}`, {
        method: 'POST', ...await telegramRequestPayload(payload), signal: AbortSignal.timeout(10_000),
      });
    } catch { throw new TelegramApiError(null, false); }
    let result: unknown;
    try { result = await response.json(); } catch { throw new TelegramApiError(null, false); }
    const envelope = z.object({ ok: z.boolean(), result: z.unknown().optional(), error_code: z.number().int().optional(), description: z.string().optional() }).passthrough().safeParse(result);
    if (!response.ok || !envelope.success || !envelope.data.ok) {
      const code = envelope.success ? envelope.data.error_code ?? response.status : response.status;
      if (allowUnchanged && code === 400 && envelope.success && /message is not modified/i.test(envelope.data.description ?? '')) return undefined;
      throw new TelegramApiError(code, code >= 400 && code < 500 && code !== 408);
    }
    return envelope.data.result;
  }
  return {
    async sendMessage(config, text, keyboard) {
      const value = await call(config, 'sendMessage', { chat_id: config.chatId, text, reply_markup: { inline_keyboard: keyboard } });
      const parsed = z.object({ message_id: z.number().int().positive(), chat: z.object({ id: z.union([z.number().int(), z.string()]) }).passthrough() }).passthrough().safeParse(value);
      if (!parsed.success || String(parsed.data.chat.id) !== config.chatId) throw new TelegramApiError(null, false);
      return { messageId: String(parsed.data.message_id) };
    },
    async sendPhoto(config, photoUrl, caption, keyboard) {
      const value = await call(config, 'sendPhoto', { chat_id: config.chatId, photo: photoUrl, caption,
        reply_markup: { inline_keyboard: keyboard } });
      const parsed = z.object({ message_id: z.number().int().positive(), chat: z.object({ id: z.union([z.number().int(), z.string()]) }).passthrough() }).passthrough().safeParse(value);
      if (!parsed.success || String(parsed.data.chat.id) !== config.chatId) throw new TelegramApiError(null, false);
      return { messageId: String(parsed.data.message_id) };
    },
    async editMessageCaption(config, messageId, caption) {
      const value = await call(config, 'editMessageCaption', { chat_id: config.chatId, message_id: Number(messageId), caption,
        reply_markup: { inline_keyboard: [] } }, true);
      if (value === undefined) return;
      const parsed = z.object({ message_id: z.number().int().positive(), chat: z.object({ id: z.union([z.number().int(), z.string()]) }).passthrough() }).passthrough().safeParse(value);
      if (!parsed.success || String(parsed.data.chat.id) !== config.chatId || String(parsed.data.message_id) !== messageId) throw new TelegramApiError(null, false);
    },
    async getUpdates(config, offset) {
      const value = await call(config, 'getUpdates', { offset, limit: 100, timeout: 0, allowed_updates: ['message', 'callback_query'] });
      const parsed = z.array(z.unknown()).safeParse(value);
      if (!parsed.success) throw new TelegramApiError(null, false);
      return parsed.data.flatMap(item => {
        const update = z.object({ update_id: z.number().int().nonnegative(), message: z.object({
          message_id: z.number().int().positive().safe().optional(), text: z.string().max(4096).optional(),
          from: z.object({ id: z.number().int().positive().safe(), is_bot: z.boolean().optional() }).passthrough().optional(),
          reply_to_message: z.object({ message_id: z.number().int().positive().safe(),
            from: z.object({ id: z.number().int().positive().safe(), is_bot: z.boolean().optional() }).passthrough().optional() }).passthrough().optional(),
          chat: z.object({ id: z.union([z.number().int(), z.string()]), type: z.string().optional() }).passthrough(),
        }).passthrough().optional(), callback_query: z.object({
          id: z.string().min(1).max(200), data: z.string().max(64).optional(),
          from: z.object({ id: z.number().int().positive() }).passthrough(),
          message: z.object({ message_id: z.number().int().positive(), chat: z.object({ id: z.union([z.number().int(), z.string()]), type: z.string().optional() }).passthrough() }).passthrough().optional(),
        }).passthrough().optional() }).passthrough().safeParse(item);
        return update.success ? [update.data as TelegramUpdate] : [];
      });
    },
    async answerCallbackQuery(config, id, text) {
      await call(config, 'answerCallbackQuery', { callback_query_id: id, text });
    },
  };
}

const actionCodes = { resume_task: 1, cancel_task: 2, explain_product: 3, choose_product: 4, more_options: 5, feedback_more_like_this: 6, feedback_not_for_me: 7, feedback_clear: 8, show_updated_picks: 9, pause_recommendations: 10, request_fresh_recommendations: 11 } as const;
const actionsByCode = { 1: 'resume_task', 2: 'cancel_task', 3: 'explain_product', 4: 'choose_product', 5: 'more_options', 6: 'feedback_more_like_this', 7: 'feedback_not_for_me', 8: 'feedback_clear', 9: 'show_updated_picks', 10: 'pause_recommendations', 11: 'request_fresh_recommendations' } as const;
const callbackPrefix = 'a2.';

function callbackMacInput(config: TelegramConfig, input: { payload: Buffer; taskId: string; customerId: string; taskVersion: number; action: string; componentId: string; productId?: string; contactId?: string; contactRevision?: number; contactPurpose?: string; expectedFeedbackRevision?: number }): Buffer {
  const prefix = input.productId ? 'ambassadors-telegram-shopping-v1\0' : 'ambassadors-telegram-a2ui-v1\0';
  const contact = input.contactId ? `\0${input.contactId}\0${input.contactRevision}\0${input.contactPurpose ?? ''}` : '';
  const binding = `\0${config.chatId}${contact}\0${input.taskId}\0${input.customerId}\0${input.taskVersion}\0${input.action}\0${input.componentId}`;
  return Buffer.concat([Buffer.from(prefix), input.payload, Buffer.from(binding), ...(input.productId ? [Buffer.from(`\0${input.productId}`)] : []), ...(input.expectedFeedbackRevision !== undefined ? [Buffer.from(`\0${input.expectedFeedbackRevision}`)] : [])]);
}

function componentCode(action: z.infer<typeof callbackAction>): number { return actionCodes[action]; }

function issueCallback(config: TelegramConfig, input: { taskId: string; customerId: string; taskVersion: number; action: z.infer<typeof callbackAction>;
  componentId: string; productId?: string; expiresAt: number; expectedFeedbackRevision?: number } & Partial<ContactSnapshot>) {
  const payload = Buffer.alloc(19);
  payload[0] = 1;
  randomBytes(12).copy(payload, 1);
  payload.writeUInt32BE(Math.floor(input.expiresAt / 1000), 13);
  payload[17] = actionCodes[input.action];
  payload[18] = componentCode(input.action);
  const mac = createHmac('sha256', config.callbackKey).update(callbackMacInput(config, { ...input, payload })).digest().subarray(0, 12);
  const callbackData = callbackPrefix + Buffer.concat([payload, mac]).toString('base64url');
  if (Buffer.byteLength(callbackData) > 64) throw new AppError('INTERNAL_ERROR', 'A Telegram action handle exceeded its size limit.');
  return { callbackData, handleHash: hash(callbackData), expiresAt: new Date(Math.floor(input.expiresAt / 1000) * 1000).toISOString() };
}

function verifyCallback(config: TelegramConfig, data: string, binding: z.infer<typeof callbackBindingSchema>, now: number): boolean {
  if (!data.startsWith(callbackPrefix) || Buffer.byteLength(data) > 64 || Date.parse(binding.expiresAt) <= now) return false;
  const bytes = Buffer.from(data.slice(callbackPrefix.length), 'base64url');
  if (bytes.length !== 31 || bytes[0] !== 1) return false;
  const payload = bytes.subarray(0, 19);
  const expiresAt = bytes.readUInt32BE(13) * 1000;
  const action = actionsByCode[bytes[17] as keyof typeof actionsByCode];
  if (!action || action !== binding.actionName || componentCode(binding.actionName) !== bytes[18]
    || !sourceMatchesAction(binding.actionName, binding.sourceComponentId) || expiresAt !== Date.parse(binding.expiresAt)) return false;
  const isProductAction = productAction.safeParse(binding.actionName).success;
  if (isProductAction !== Boolean(binding.productId) || (isProductAction && !binding.childReceiptId)) return false;
  const expected = createHmac('sha256', config.callbackKey).update(callbackMacInput(config, {
    payload, taskId: binding.taskId, customerId: binding.customerId, taskVersion: binding.taskVersion,
    action, componentId: binding.sourceComponentId, ...(binding.productId ? { productId: binding.productId } : {}),
    ...(binding.expectedFeedbackRevision !== undefined ? { expectedFeedbackRevision: binding.expectedFeedbackRevision } : {}),
    ...(binding.contactId && binding.contactRevision !== null && binding.contactRevision !== undefined
      ? { contactId: binding.contactId, contactRevision: binding.contactRevision, contactPurpose: binding.contactPurpose ?? '' } : {}),
  })).digest().subarray(0, 12);
  const supplied = bytes.subarray(19);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function sourceMatchesAction(action: z.infer<typeof callbackAction>, source: string): boolean {
  if (action === 'resume_task') return source === 'resume-task';
  if (action === 'cancel_task') return source === 'cancel-task';
  if (action === 'explain_product') return /^explain-(?:product-)?\d{1,2}$/.test(source);
  if (action === 'choose_product') return /^choose-(?:product-)?\d{1,2}$/.test(source);
  if (action === 'feedback_more_like_this') return /^feedback-more-\d{1,2}$/.test(source);
  if (action === 'feedback_not_for_me') return /^feedback-not-\d{1,2}$/.test(source);
  if (action === 'feedback_clear') return /^feedback-clear-\d{1,2}$/.test(source);
  if (action === 'show_updated_picks') return /^feedback-refresh-\d{1,2}$/.test(source);
  if (action === 'pause_recommendations') return source === 'pause-recommendations-0';
  if (action === 'request_fresh_recommendations') return source === 'fresh-recommendations-0';
  return source === 'more-options';
}

function publicReceipt(value: unknown, recipientMasked: string): LocalTelegramReceipt {
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The persisted Telegram receipt is invalid.');
  const row = parsed.data;
  return { id: row.id, taskId: row.taskId, customerId: row.customerId, taskVersion: row.taskVersion,
    status: row.status, recipientMasked, createdAt: row.createdAt, updatedAt: row.updatedAt,
    provider: 'telegram', ...(row.errorCode ? { errorCode: row.errorCode } : {}) };
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof TelegramApiError) || error.code === null) return null;
  return `TELEGRAM_${error.code}`;
}

async function buildProductCards(
  principal: Principal,
  task: Awaited<ReturnType<typeof getTask>>,
  candidates: { productId: string; priceCents: number; rationale: string }[],
  message: string,
  hasMore: boolean,
  readCustomer: typeof getCustomer,
  readInventory: typeof getCatalogWithStockByIds,
  readFeedback: typeof getRecommendationFeedback,
  pauseRecommendations = false,
  freshRecommendations = false,
): Promise<TelegramProductCard[]> {
  if (!candidates.length || candidates.length > 3) throw new AppError('CONFLICT', 'No current product cards are available.');
  const inventoryIds = [...new Set(candidates.map(candidate => candidate.productId))];
  const [customer, inventory, feedback] = await Promise.all([readCustomer(task.customerId), readInventory(inventoryIds), readFeedback(principal, task.customerId)]);
  if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'A consented customer profile is required for product cards.');
  const cards = candidates.map((candidate, index) => {
    const item = inventory.find(row => row.product.id === candidate.productId);
    const visual = productVisuals[candidate.productId];
    if (!item || item.product.priceCents !== candidate.priceCents || item.product.priceCents > customer.budgetCents
      || item.onlineQty + item.storeQty <= 0) {
      throw new AppError('CONFLICT', 'A product card changed. Refresh recommendations before sending.');
    }
    if (visual) validateTelegramPhoto(visual.imageUrl);
    const access = item.product.beauty?.launch ? skincareDropAccess(customer, item.product) : null;
    if (access && !access.eligible) throw new AppError('CONFLICT', 'The product launch access changed. Refresh recommendations before sending.');
    const rationale = access?.reason === 'VIP_EARLY_ACCESS'
      ? `${candidate.rationale} Your VIP early access is active for this new drop.` : candidate.rationale;
    return {
      productId: item.product.id, productName: item.product.name, priceCents: item.product.priceCents,
      rationale, imageUrl: visual?.imageUrl ?? '', imageAlt: visual?.imageAlt ?? `${item.product.name} (image unavailable)`,
      feedbackRevision: feedback.revision, feedbackValue: feedback.feedback.find(vote => vote.productId === item.product.id)?.value ?? null,
      keyboardRows: [['explain_product', 'choose_product'], ['feedback_more_like_this', 'feedback_not_for_me'], ['feedback_clear', freshRecommendations && index === 0 ? 'request_fresh_recommendations' : 'show_updated_picks'],
        ...(pauseRecommendations && index === 0 ? [['pause_recommendations' as const]] : []),
        ...(hasMore && index === candidates.length - 1 ? [['more_options' as const]] : [])],
      buttons: [
        { label: 'Why this', actionName: 'explain_product' as const, sourceComponentId: `explain-${index}` },
        { label: 'Choose this', actionName: 'choose_product' as const, sourceComponentId: `choose-${index}` },
        { label: 'More like this', actionName: 'feedback_more_like_this' as const, sourceComponentId: `feedback-more-${index}` },
        { label: 'Not for me', actionName: 'feedback_not_for_me' as const, sourceComponentId: `feedback-not-${index}` },
        { label: 'Clear feedback', actionName: 'feedback_clear' as const, sourceComponentId: `feedback-clear-${index}` },
        ...(freshRecommendations && index === 0
          ? [{ label: 'Get fresh recommendations', actionName: 'request_fresh_recommendations' as const, sourceComponentId: 'fresh-recommendations-0' }]
          : [{ label: 'Show updated picks', actionName: 'show_updated_picks' as const, sourceComponentId: `feedback-refresh-${index}` }]),
        ...(pauseRecommendations && index === 0
          ? [{ label: 'Pause recommendations', actionName: 'pause_recommendations' as const, sourceComponentId: 'pause-recommendations-0' }]
          : []),
        ...(hasMore && index === candidates.length - 1
          ? [{ label: 'More options', actionName: 'more_options' as const, sourceComponentId: 'more-options' }]
          : []),
      ],
    } satisfies TelegramProductCard;
  });
  const shopping = buildShoppingSurface({ taskId: task.id, expectedVersion: task.version, message,
    products: cards.map(({ productId, productName, priceCents, rationale }) => ({ productId, productName, priceCents, rationale })), hasMore, feedbackRevision: feedback.revision, pauseRecommendations, freshRecommendations });
  const componentIds = new Set(shopping[1].updateComponents.components.map(component => component.id));
  if (cards.some((card, index) => !componentIds.has(`explain-${index}`) || !componentIds.has(`choose-${index}`))
    || (hasMore && !componentIds.has('more-options'))) {
    throw new AppError('INTERNAL_ERROR', 'The shopping A2UI buttons do not match the product cards.');
  }
  return cards;
}

export function createLocalOutreachTelegramService(options: {
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  assertLocalRequest?: (request: Request) => void;
  assertSameOrigin?: (request: Request) => void;
  resolvePrincipal?: (request: Request) => Promise<Principal>;
  getTask?: typeof getTask;
  getDraft?: typeof getCustomerOutreach;
  getOptionalReasoning?: typeof getOptionalTaskReasoning;
  getReasoning?: typeof getTaskReasoning;
  getInventoryByIds?: typeof getCatalogWithStockByIds;
  getCustomer?: typeof getCustomer;
  getCustomerContext?: typeof getCustomerContext;
  getRecommendationFeedback?: typeof getRecommendationFeedback;
  applyFeedback?: typeof applyTelegramFeedback;
  resolvePause?: typeof resolveTelegramRecommendationPause;
  applyPause?: typeof applyTelegramRecommendationPause;
  resolveFresh?: typeof resolveTelegramFreshRecommendations;
  requestFresh?: typeof requestTelegramFreshRecommendations;
  resolveContact?: ResolveTelegramContact;
  verifyLinkProof?: typeof verifyTelegramLinkProof;
  intakeReply?: (input: CustomerReplyIntake) => Promise<CustomerReplyIntakeResult>;
  recordSelection?: typeof recordTelegramProductSelection;
  advanceTask?: typeof advanceTask;
  cancelTask?: typeof cancelTask;
  store?: LocalTelegramStore;
  api?: TelegramApi;
  beforeEffect?: () => Promise<void>;
  afterEffect?: () => Promise<void>;
} = {}) {
  const env = options.env ?? (() => process.env);
  const now = options.now ?? Date.now;
  const assertLocal = options.assertLocalRequest ?? assertLocalOutreachRequest;
  const assertOrigin = options.assertSameOrigin ?? assertSameOrigin;
  const resolve = options.resolvePrincipal ?? resolvePrincipal;
  const readTask = options.getTask ?? getTask;
  const readDraft = options.getDraft ?? getCustomerOutreach;
  const readOptionalReasoning = options.getOptionalReasoning ?? getOptionalTaskReasoning;
  const readReasoning = options.getReasoning ?? getTaskReasoning;
  const readInventory = options.getInventoryByIds ?? getCatalogWithStockByIds;
  const readCustomer = options.getCustomer ?? getCustomer;
  const readContext = options.getCustomerContext ?? getCustomerContext;
  const readFeedback = options.getRecommendationFeedback ?? getRecommendationFeedback;
  const applyFeedback = options.applyFeedback ?? applyTelegramFeedback;
  const resolvePause = options.resolvePause ?? resolveTelegramRecommendationPause;
  const applyPause = options.applyPause ?? applyTelegramRecommendationPause;
  const resolveFresh = options.resolveFresh ?? resolveTelegramFreshRecommendations;
  const requestFresh = options.requestFresh ?? requestTelegramFreshRecommendations;
  const resolveConfiguredContact: ResolveTelegramContact = options.resolveContact ?? (async (customer, purpose, expected) => {
    const loaded = readConfiguration(env());
    if (!loaded.config) return null;
    return resolveTelegramContact(customer, purpose === 'transactional' ? 'transactional' : 'proactive', expected);
  });
  const verifyLink = options.verifyLinkProof ?? verifyTelegramLinkProof;
  const intakeReply = options.intakeReply ?? intakeCustomerReply;
  const recordSelection = options.recordSelection ?? recordTelegramProductSelection;
  const advance = options.advanceTask ?? advanceTask;
  const cancel = options.cancelTask ?? cancelTask;
  const sourceStore = options.store ?? defaultStore;
  const store: LocalTelegramStore = { ...sourceStore,
    settle: async input => { const result = await sourceStore.settle(input); await options.afterEffect?.(); return result; },
    childSettle: async input => { const result = await sourceStore.childSettle(input); await options.afterEffect?.(); return result; },
  };
  const api = options.api ?? createTelegramApi(fetch);

  async function guardDispatch(principal: Principal, taskId: string, taskVersion: number, receiptId: string,
    fingerprint: string, child: boolean, snapshot: ContactSnapshot) {
    await options.beforeEffect?.();
    await currentContact(principal.customerId!, 'proactive', snapshot);
    const permitted = await store.dispatchGuard({ orgId: 'northline', actorId: principal.actorId, taskId, taskVersion, receiptId, fingerprint, child });
    if (permitted !== true) throw new AppError('CONFLICT', 'The recommendation is no longer current.', { reason: 'STALE_RECOMMENDATION' });
  }

  async function requireProactiveMessaging(principal: Principal): Promise<void> {
    if (!principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer profile is required for proactive messaging.');
    const context = await readContext(principal, principal.customerId);
    if (context.messagePreference !== 'proactive') {
      throw new AppError('CONSENT_REQUIRED', 'Proactive messaging is disabled for this customer.');
    }
  }

  function configuration() { return readConfiguration(env()); }
  function requireCurrentTransport(expected: TelegramConfig): void {
    const current = configuration();
    if (!current.status.enabled || !current.config || current.config.botDigest !== expected.botDigest) {
      throw new AppError('CONFLICT', 'The Telegram transport changed.');
    }
  }
  function requireConfiguration(): { currentEnv: NodeJS.ProcessEnv; config: TelegramConfig } {
    const currentEnv = env();
    const loaded = readConfiguration(currentEnv);
    if (!loaded.config) throw new AppError('NOT_CONFIGURED', 'Local Telegram is not fully configured.', { missing: loaded.status.missing });
    return { currentEnv, config: loaded.config };
  }

  async function contactFor(customer: string, purpose: TelegramContactIntent, expected?: ContactSnapshot): Promise<{ contact: ResolvedTelegramContact; config: TelegramConfig }> {
    const { config } = requireConfiguration();
    const contact = await resolveConfiguredContact(customer, purpose, expected ? { contactId: expected.contactId, revision: expected.contactRevision } : undefined);
    if (!contact || contact.status !== 'active' || contact.customerId !== customer || contact.botDigest !== config.botDigest
      || !contactPurpose.safeParse(contact.purpose).success
      || (purpose === 'proactive' && contact.purpose !== 'transactional_and_proactive')
      || (purpose === 'transactional' && !['transactional', 'transactional_and_proactive'].includes(contact.purpose))) {
      throw new AppError('CONSENT_REQUIRED', 'A current Telegram contact for this message purpose is required.');
    }
    if (expected?.contactPurpose && contact.purpose !== expected.contactPurpose) throw new AppError('CONFLICT', 'The Telegram contact purpose changed.');
    const bound = { ...config, chatId: contact.chatId, recipientMasked: contact.recipientLabel };
    return { contact, config: bound };
  }

  async function currentContact(customer: string, purpose: TelegramContactIntent, expected: ContactSnapshot): Promise<{ contact: ResolvedTelegramContact; config: TelegramConfig }> {
    const result = await contactFor(customer, purpose, expected);
    if (result.contact.id !== expected.contactId || result.contact.revision !== expected.contactRevision) {
      throw new AppError('CONFLICT', 'The Telegram contact changed; this work is no longer current.');
    }
    return result;
  }

  function verifiedLinkedContact(contact: ResolvedTelegramContact): boolean {
    return contact.mode === 'customer_linked' && contact.status === 'active'
      && z.string().datetime({ offset: true }).safeParse(contact.verifiedAt).success
      && Date.parse(contact.verifiedAt!) <= now();
  }

  async function owner(request: Request, mutation: boolean): Promise<Principal & { customerId: z.infer<typeof customerId> }> {
    assertLocal(request);
    if (mutation) assertOrigin(request);
    const principal = await resolve(request);
    if (principal.role !== 'customer' || principal.orgId !== 'northline' || principal.actorId !== principal.customerId
      || !customerId.safeParse(principal.customerId).success || !Number.isSafeInteger(principal.expiresAt) || principal.expiresAt <= now()) {
      throw new AppError('UNAUTHORIZED', 'A current local customer session is required.');
    }
    return principal as Principal & { customerId: z.infer<typeof customerId> };
  }

  async function preview(principal: Principal, id: string): Promise<LocalTelegramPreview> {
    if (!taskId.safeParse(id).success) throw new AppError('INVALID_INPUT', 'A valid recommendation task is required.');
    const task = await readTask(principal, id);
    if (task.id !== id || task.customerId !== principal.customerId || task.kind !== 'prepare_recommendations' || task.stale
      || !['queued', 'running', 'input_required'].includes(task.state)) {
      throw new AppError('CONFLICT', 'Send only a current recommendation task.');
    }
    const surface = buildTaskSurface(task);
    const components = surface.messages[1].updateComponents.components;
    const byId = new Map(components.map(item => [item.id, item]));
    const root = byId.get('root');
    if (!root || root.component !== 'Column') throw new AppError('INTERNAL_ERROR', 'The A2UI surface root is unavailable.');
    const surfaceText = root.children.flatMap(id => {
      const item = byId.get(id);
      return item?.component === 'Text' ? [item.text] : [];
    }).join('\n\n');
    const buttons = root.children.flatMap(id => {
      const item = byId.get(id);
      if (!item || item.component !== 'Button') return [];
      const label = byId.get(item.child);
      if (!label || label.component !== 'Text') throw new AppError('INTERNAL_ERROR', 'An A2UI button label is unavailable.');
      return [{ label: label.text, actionName: item.action.event.name, sourceComponentId: item.id }];
    });
    let message = surfaceText;
    let productCards: TelegramProductCard[] | undefined;
    let shoppingA2uiMessages: ShoppingSurfaceWire | undefined;
    if (task.state === 'input_required') {
      const reasoning = await readOptionalReasoning(principal, id);
      if (reasoning || env().OPENAI_API_KEY?.trim()) {
        if (!reasoning || reasoning.status !== 'ready' || reasoning.taskVersion !== task.version || !reasoning.result) {
          throw new AppError('CONFLICT', 'Finish current product reasoning before sending Telegram cards.');
        }
        message = reasoning.result.message;
        const candidates = reasoning.result.candidateRationales;
        const visible = candidates.slice(0, 3);
        let linkedCustomerContact = false;
        if (configuration().config) {
          try { linkedCustomerContact = verifiedLinkedContact((await contactFor(task.customerId, 'proactive')).contact); }
          catch (error) {
            if (!(error instanceof AppError) || !['CONSENT_REQUIRED', 'NOT_FOUND', 'CONFLICT'].includes(error.code)) throw error;
          }
        }
        const pauseRecommendations = linkedCustomerContact;
        const freshRecommendations = linkedCustomerContact;
        productCards = await buildProductCards(principal, task, visible, message, candidates.length > visible.length,
          readCustomer, readInventory, readFeedback, pauseRecommendations, freshRecommendations);
        shoppingA2uiMessages = buildShoppingSurface({
          taskId: id, expectedVersion: task.version, message,
          products: productCards.map(card => ({ productId: card.productId, productName: card.productName,
            priceCents: card.priceCents, rationale: card.rationale })), hasMore: candidates.length > visible.length, feedbackRevision: productCards[0]!.feedbackRevision, pauseRecommendations, freshRecommendations,
        });
      } else {
        const draft = await readDraft(principal, id);
        if (draft.taskId !== id || draft.customerId !== principal.customerId || draft.version !== task.version || draft.state !== 'draft') {
          throw new AppError('CONFLICT', 'The outreach draft changed. Refresh before sending.');
        }
        message = draft.message;
      }
    }
    if (!message || Buffer.byteLength(message, 'utf8') > 4096) throw new AppError('INVALID_INPUT', 'The Telegram message is outside the Bot API text limit.');
    return { taskId: id, customerId: principal.customerId!, expectedVersion: task.version, message,
      buttons, a2uiMessages: surface.messages as LocalTelegramPreview['a2uiMessages'],
      ...(productCards ? { productCards } : {}), ...(shoppingA2uiMessages ? { shoppingA2uiMessages } : {}) } as LocalTelegramPreview;
  }

  async function sendOwned(principal: Principal, rendered: LocalTelegramPreview, key: string, expectedContact?: ContactSnapshot): Promise<LocalTelegramReceipt> {
    if (rendered.customerId !== principal.customerId || rendered.taskId === '' || !idempotencyKey.safeParse(key).success) {
      throw new AppError('INVALID_INPUT', 'The Telegram follow-up is invalid.');
    }
    await requireProactiveMessaging(principal);
    const { contact, config } = await contactFor(principal.customerId!, 'proactive', expectedContact);
    const snapshot: ContactSnapshot = { contactId: contact.id, contactRevision: contact.revision, contactPurpose: contact.purpose };
    const taskVersion = rendered.expectedVersion;
    const expiration = Math.min(principal.expiresAt, now() + 60 * 60 * 1000);
    const inline: { text: string; callback_data: string }[][] = [];
    const callbacks: CallbackReservation[] = [];
    for (const button of rendered.buttons) {
      if (button.sourceComponentId !== 'resume-task' && button.sourceComponentId !== 'cancel-task') continue;
      const token = issueCallback(config, { taskId: rendered.taskId, customerId: rendered.customerId, taskVersion,
        action: button.actionName, componentId: button.sourceComponentId, expiresAt: expiration, ...snapshot });
      callbacks.push({ handleHash: token.handleHash, sourceComponentId: button.sourceComponentId,
        actionName: button.actionName, expiresAt: token.expiresAt, ...snapshot });
      inline.push([{ text: button.label, callback_data: token.callbackData }]);
    }
    const chatHash = hash(config.chatId);
    const fingerprint = hash(JSON.stringify({ orgId: 'northline', customerId: principal.customerId, taskId: rendered.taskId,
      taskVersion, message: rendered.message, chatHash, contact: snapshot, buttons: rendered.buttons }));
    const reservationInput: ReserveInput = { orgId: 'northline', actorId: principal.actorId, taskId: rendered.taskId,
      taskVersion, idempotencyKey: key, fingerprint, chatHash, botDigest: config.botDigest, callbacks, ...snapshot };
    const reservation = receiptSchema.safeParse(await store.reserve(reservationInput));
    if (!reservation.success) throw new AppError('INTERNAL_ERROR', 'A Telegram message reservation could not be verified.');
    const row = reservation.data;
    if (row.customerId !== principal.customerId || row.taskId !== rendered.taskId || row.taskVersion !== taskVersion) {
      throw new AppError('UNAUTHORIZED', 'The Telegram reservation is outside this customer task.');
    }
    if (!row.newlyReserved) {
      if (row.status === 'accepted' && rendered.productCards?.length) {
        const outcomes = await sendProductCards(principal, rendered.taskId, row.id, taskVersion, rendered.productCards, snapshot);
        if (outcomes.some(outcome => outcome !== 'accepted')) return { ...publicReceipt(row, config.recipientMasked), status: 'unknown', errorCode: 'TELEGRAM_CARD_RESULT_UNKNOWN' };
      }
      return publicReceipt(row, config.recipientMasked);
    }
    let introMessageId: string | null = null;
    let providerStarted = false;
    try {
      await requireProactiveMessaging(principal);
      if (!store.noteIntro) throw new AppError('NOT_CONFIGURED', 'Intro outcome storage is required.');
      await guardDispatch(principal, rendered.taskId, taskVersion, row.id, fingerprint, false, snapshot);
      requireCurrentTransport(config);
      providerStarted = true;
      introMessageId = (await api.sendMessage(config, rendered.message, inline)).messageId;
      await store.noteIntro({ ...reservationInput, status: 'accepted', messageId: introMessageId, errorCode: null });
      await options.afterEffect?.();
    }
    catch (error) {
      if (!providerStarted && error instanceof AppError && error.code === 'CONSENT_REQUIRED') {
        const settled = receiptSchema.safeParse(await store.settle({ ...reservationInput, status: 'failed', messageId: null, errorCode: 'CONSENT_REQUIRED' }));
        if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram reservation could not be closed after preference changed.');
        throw error;
      }
      if (!providerStarted && error instanceof AppError && error.code === 'CONFLICT') {
        await store.settle({ ...reservationInput, status: 'failed', messageId: null,
          errorCode: (error.details as { reason?: string } | undefined)?.reason === 'STALE_RECOMMENDATION' ? 'STALE_RECOMMENDATION' : 'CONTACT_CHANGED' });
        throw error;
      }
      if (!providerStarted) {
        await store.settle({ ...reservationInput, status: 'failed', messageId: null, errorCode: 'DISPATCH_GUARD_FAILED' });
        throw error;
      }
      const rejected = error instanceof TelegramApiError && error.definitive;
      return publicReceipt(await store.settle({ ...reservationInput, status: rejected ? 'failed' : 'unknown',
        messageId: introMessageId, errorCode: rejected ? errorCode(error) : 'TELEGRAM_RESULT_UNKNOWN' }), config.recipientMasked);
    }
    if (!rendered.productCards?.length) {
      return publicReceipt(await store.settle({ ...reservationInput, status: 'accepted', messageId: introMessageId, errorCode: null }), config.recipientMasked);
    }
    const outcomes = await sendProductCards(principal, rendered.taskId, row.id, taskVersion, rendered.productCards, snapshot);
    const failed = outcomes.some(outcome => outcome === 'failed');
    const unknown = outcomes.some(outcome => outcome === 'unknown');
    const finalStatus = unknown ? 'unknown' : failed ? 'failed' : 'accepted';
    return publicReceipt(await store.settle({ ...reservationInput, status: finalStatus,
      messageId: introMessageId,
      errorCode: finalStatus === 'accepted' ? null : unknown ? 'TELEGRAM_CARD_RESULT_UNKNOWN' : 'TELEGRAM_CARD_FAILED' }), config.recipientMasked);
  }

  async function sendProductCards(principal: Principal, taskId: string, parentId: string, taskVersion: number, cards: TelegramProductCard[], snapshot: ContactSnapshot): Promise<Array<'accepted' | 'failed' | 'unknown'>> {
    const { contact, config } = await currentContact(principal.customerId!, 'proactive', snapshot);
    if (cards.some(card => card.buttons.some(button => button.actionName === 'pause_recommendations' || button.actionName === 'request_fresh_recommendations')) && !verifiedLinkedContact(contact)) {
      throw new AppError('CONFLICT', 'The verified Telegram contact changed.');
    }
    const outcomes: Array<'accepted' | 'failed' | 'unknown'> = [];
    for (const card of cards) outcomes.push(await sendProductCard(principal, taskId, parentId, taskVersion, card, config, snapshot));
    return outcomes;
  }

  async function sendProductCard(principal: Principal, taskId: string, parentId: string, taskVersion: number, card: TelegramProductCard, config: TelegramConfig, snapshot: ContactSnapshot): Promise<'accepted' | 'failed' | 'unknown'> {
    if (!card.productId || !card.productName || !Number.isSafeInteger(card.priceCents) || card.priceCents <= 0
      || !card.rationale || !card.imageAlt || card.buttons.length < 2 || card.buttons.length > 7) {
      throw new AppError('INVALID_INPUT', 'The Telegram product card is invalid.');
    }
    if (card.imageUrl) validateTelegramPhoto(card.imageUrl);
    const caption = `${card.productName} — ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(card.priceCents / 100)}\n${card.rationale}`;
    if (Buffer.byteLength(caption, 'utf8') > 1000) throw new AppError('INVALID_INPUT', 'The Telegram product caption is too long.');
    const expiration = Math.min(principal.expiresAt, now() + 60 * 60 * 1000);
    const pauseExpiration = now() + 30 * 24 * 60 * 60 * 1000;
    const keyboard: { text: string; callback_data: string }[][] = [];
    const callbacks: ProductCallbackReservation[] = [];
    const signed = new Map<ShoppingActionName, { text: string; callback_data: string }>();
    for (const button of card.buttons) {
      const action = productAction.safeParse(button.actionName);
      if (!action.success || !sourceMatchesAction(action.data, button.sourceComponentId)) throw new AppError('INVALID_INPUT', 'A Telegram product button is invalid.');
      const feedbackAction = action.data.startsWith('feedback_') || action.data === 'show_updated_picks';
      if (signed.has(action.data) || (feedbackAction && card.feedbackRevision === undefined)) throw new AppError('INVALID_INPUT', 'A Telegram product action is invalid.');
      const issued = issueCallback(config, { taskId, customerId: principal.customerId!, taskVersion,
        action: action.data, componentId: button.sourceComponentId, productId: card.productId,
        expiresAt: action.data === 'pause_recommendations' || action.data === 'request_fresh_recommendations' ? pauseExpiration : expiration, ...snapshot,
        ...(feedbackAction ? { expectedFeedbackRevision: card.feedbackRevision } : {}) });
      callbacks.push({ handleHash: issued.handleHash, sourceComponentId: button.sourceComponentId,
        actionName: action.data, expiresAt: issued.expiresAt, ...snapshot, ...(feedbackAction ? { expectedFeedbackRevision: card.feedbackRevision } : {}) });
      signed.set(action.data, { text: button.label, callback_data: issued.callbackData });
    }
    if (signed.has('pause_recommendations') && signed.has('more_options')) throw new AppError('INVALID_INPUT', 'Pause and More options cannot share one product card.');
    const rows = card.keyboardRows ?? card.buttons.map(button => [button.actionName]);
    const flattened = rows.flat();
    if (rows.length > 4 || rows.some(row => row.length < 1 || row.length > 2) || flattened.length !== signed.size
      || new Set(flattened).size !== signed.size || flattened.some(action => !signed.has(action))) throw new AppError('INVALID_INPUT', 'The Telegram keyboard rows are invalid.');
    if (card.feedbackRevision !== undefined) {
      const expectedRows: ShoppingActionName[][] = [['explain_product', 'choose_product'], ['feedback_more_like_this', 'feedback_not_for_me'], ['feedback_clear', signed.has('request_fresh_recommendations') ? 'request_fresh_recommendations' : 'show_updated_picks'], ...(signed.has('pause_recommendations') ? [['pause_recommendations' as const]] : []), ...(signed.has('more_options') ? [['more_options' as const]] : [])];
      if (JSON.stringify(rows) !== JSON.stringify(expectedRows)) throw new AppError('INVALID_INPUT', 'The Telegram feedback keyboard is invalid.');
    }
    keyboard.push(...rows.map(row => row.map(action => signed.get(action)!)));
    const fingerprint = hash(JSON.stringify({ parentId, taskVersion, productId: card.productId, photo: card.imageUrl,
      caption, buttons: card.buttons, chatHash: hash(config.chatId), contact: snapshot }));
    const key = `telegram-card-${hash(`${parentId}\0${card.productId}`)}`;
    const child = childReceiptSchema.safeParse(await store.childReserve({ orgId: 'northline', actorId: principal.actorId,
      taskId, parentId, taskVersion, productId: card.productId, idempotencyKey: key,
      fingerprint, chatHash: hash(config.chatId), botDigest: config.botDigest, callbacks, ...snapshot }));
    if (!child.success) throw new AppError('INTERNAL_ERROR', 'The Telegram product card reservation is invalid.');
    const row = child.data;
    if (row.parentReceiptId !== parentId || row.productId !== card.productId || row.taskVersion !== taskVersion
      || row.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The product card reservation is outside this task.');
    if (!row.newlyReserved) return childOutcome.parse(row.status);
    let providerStarted = false;
    try {
      await requireProactiveMessaging(principal);
      await guardDispatch(principal, taskId, taskVersion, row.id, fingerprint, true, snapshot);
      requireCurrentTransport(config);
      providerStarted = true;
      const sent = card.imageUrl
        ? await api.sendPhoto(config, card.imageUrl, caption, keyboard)
        : await api.sendMessage(config, caption, keyboard);
      const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
        taskId: row.taskId, id: row.id, status: 'accepted', messageId: sent.messageId, errorCode: null, ...snapshot }));
      if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram product card result could not be persisted.');
      return childOutcome.parse(settled.data.status);
    } catch (error) {
      if (!providerStarted && error instanceof AppError && error.code === 'CONFLICT') {
        const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
          taskId: row.taskId, id: row.id, status: 'failed', messageId: null, errorCode: 'STALE_OR_CONTACT_CHANGED', ...snapshot }));
        if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The product card reservation could not be closed after it became stale.');
        return 'failed';
      }
      if (!providerStarted && error instanceof AppError && error.code === 'CONSENT_REQUIRED') {
        const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
          taskId: row.taskId, id: row.id, status: 'failed', messageId: null, errorCode: 'CONSENT_REQUIRED', ...snapshot }));
        if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The product card reservation could not be closed after preference changed.');
        throw error;
      }
      if (!providerStarted) {
        await store.childSettle({ orgId: 'northline', actorId: principal.actorId, taskId: row.taskId,
          id: row.id, status: 'failed', messageId: null, errorCode: 'DISPATCH_GUARD_FAILED', ...snapshot });
        throw error;
      }
      if (!(error instanceof TelegramApiError)) throw error;
      const rejected = error.definitive;
      const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
        taskId: row.taskId, id: row.id, status: rejected ? 'failed' : 'unknown', messageId: null,
        errorCode: rejected ? errorCode(error) : 'TELEGRAM_RESULT_UNKNOWN', ...snapshot }));
      if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram product card result could not be persisted.');
      return childOutcome.parse(settled.data.status);
    }
  }

  async function handleProductAction(principal: Principal, binding: z.infer<typeof callbackBindingSchema>, callbackData: string,
    snapshot: ContactSnapshot, contactConfig: TelegramConfig): Promise<string> {
    if (binding.actionName === 'pause_recommendations' || binding.actionName === 'request_fresh_recommendations' || !productAction.safeParse(binding.actionName).success || !binding.productId || !binding.childReceiptId) {
      throw new AppError('INVALID_INPUT', 'The product action binding is invalid.');
    }
    await requireProactiveMessaging(principal);
    await currentContact(principal.customerId!, 'proactive', snapshot);
    const task = await readTask(principal, binding.taskId);
    if (task.customerId !== principal.customerId || task.version !== binding.taskVersion || task.state !== 'input_required' || task.stale) {
      throw new AppError('CONFLICT', 'The recommendation task changed.');
    }
    const reasoning = await readReasoning(principal, binding.taskId);
    if (reasoning.status !== 'ready' || reasoning.taskVersion !== binding.taskVersion || !reasoning.result) {
      throw new AppError('CONFLICT', 'Current product reasoning is required.');
    }
    const candidateIndex = reasoning.result.candidateRationales.findIndex(item => item.productId === binding.productId);
    const candidate = reasoning.result.candidateRationales[candidateIndex];
    if (!candidate) throw new AppError('UNAUTHORIZED', 'The product is not part of this recommendation.');
    const pageStart = candidateIndex < 3 ? 0 : 3;
    const page = reasoning.result.candidateRationales.slice(pageStart, pageStart + 3);
    const hasMore = pageStart === 0 && reasoning.result.candidateRationales.length > page.length;
    const action = validateShoppingAction({ idempotencyKey: `telegram-shopping-${hash(callbackData)}`,
      message: { version: A2UI_VERSION, action: { name: binding.actionName as ShoppingActionName,
        surfaceId: `shopping-${binding.taskId}-v${binding.taskVersion}`, sourceComponentId: binding.sourceComponentId,
        timestamp: new Date(now()).toISOString(), context: { taskId: binding.taskId,
          expectedVersion: binding.taskVersion, productId: binding.productId } } } },
    { taskId: binding.taskId, expectedVersion: binding.taskVersion,
      products: page.map(item => ({ productId: item.productId, productName: item.productId, priceCents: item.priceCents, rationale: item.rationale })), hasMore });
    const [customer, inventory] = await Promise.all([readCustomer(task.customerId), readInventory([candidate.productId])]);
    const item = inventory.find(row => row.product.id === candidate.productId);
    if (!customer?.consented || !item || item.product.priceCents !== candidate.priceCents
      || item.product.priceCents > customer.budgetCents || item.onlineQty + item.storeQty <= 0) {
      throw new AppError('CONFLICT', 'This product changed. Refresh current recommendations.');
    }

    if (action.message.action.name === 'explain_product') return `Why this: ${candidate.rationale}`.slice(0, 200);
    if (action.message.action.name === 'choose_product') {
      await currentContact(principal.customerId!, 'proactive', snapshot);
      const selection = await recordSelection(principal, binding.taskId, { expectedVersion: binding.taskVersion,
        productId: binding.productId, idempotencyKey: `telegram-product-choice-${hash(callbackData)}` });
      if (selection.productId !== binding.productId || selection.priceCents !== candidate.priceCents || selection.state !== 'selected') {
        throw new AppError('INTERNAL_ERROR', 'The product selection could not be verified.');
      }
      const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(selection.priceCents / 100);
      await requireProactiveMessaging(principal);
      await currentContact(principal.customerId!, 'proactive', snapshot);
      await api.editMessageCaption(contactConfig, binding.messageId,
        `${item.product.name} — ${price}\n${candidate.rationale}\n\nSelected for review. Nothing has been purchased. Confirm separately in Ambassadors.`);
      return 'Selection saved. No purchase was made.';
    }

    if (action.message.action.name !== 'more_options' || candidateIndex !== 2 || !hasMore) {
      throw new AppError('CONFLICT', 'No additional recommendations are available from this card.');
    }
    const remaining = reasoning.result.candidateRationales.slice(candidateIndex + 1, candidateIndex + 4);
    const cards = await buildProductCards(principal, task, remaining, 'More options from your recommendations.', false, readCustomer, readInventory, readFeedback);
    const outcomes = await sendProductCards(principal, binding.taskId, binding.receiptId, binding.taskVersion, cards, snapshot);
    return outcomes.every(result => result === 'accepted')
      ? 'More product cards were sent.'
      : 'One or more product photos could not be sent. Check Ambassadors.';
  }

  return {
    getStatus(request: Request): LocalTelegramConnectionStatus {
      assertLocal(request);
      return configuration().status;
    },

    async getPreview(request: Request, id: string): Promise<LocalTelegramPreview> {
      const principal = await owner(request, false);
      return preview(principal, id);
    },

    async send(request: Request, id: string, input: unknown): Promise<LocalTelegramReceipt> {
      const principal = await owner(request, true);
      const parsedInput = sendInput.safeParse(input);
      if (!parsedInput.success) throw new AppError('INVALID_INPUT', 'A current task version and idempotency key are required.');
      const rendered = await preview(principal, id);
      if (rendered.expectedVersion !== parsedInput.data.expectedVersion) throw new AppError('CONFLICT', 'The recommendation task changed. Refresh its Telegram preview.');
      return sendOwned(principal, rendered, parsedInput.data.idempotencyKey);
    },

    async pollReceipt(request: Request, id: string, receiptId: string): Promise<LocalTelegramReceipt> {
      const principal = await owner(request, false);
      if (!taskId.safeParse(id).success || !z.uuid().safeParse(receiptId).success) throw new AppError('INVALID_INPUT', 'A valid Telegram receipt is required.');
      const stored = receiptSchema.safeParse(await store.get({ orgId: 'northline', actorId: principal.actorId, taskId: id, id: receiptId }));
      if (!stored.success || stored.data.customerId !== principal.customerId || stored.data.taskId !== id) {
        throw new AppError('NOT_FOUND', 'The Telegram receipt was not found for this task.');
      }
      const recipient = stored.data.contactId && stored.data.contactRevision !== null && stored.data.contactRevision !== undefined
      ? await contactFor(principal.customerId!, 'proactive', { contactId: stored.data.contactId, contactRevision: stored.data.contactRevision, contactPurpose: stored.data.contactPurpose ?? 'transactional_and_proactive' }).then(result => result.config.recipientMasked).catch(() => '…')
        : maskedChat(env().TELEGRAM_CHAT_ID) ?? '…';
      return publicReceipt(stored.data, recipient);
    },

    async pollCallbacks(): Promise<{ actionsProcessed: number; offset: number; messageOutcomes?: Partial<Record<ReplyMessageOutcome, number>> }> {
      const loaded = configuration();
      if (!loaded.status.enabled || !loaded.config) return { actionsProcessed: 0, offset: 0 };
      const config = loaded.config;
      const botDigest = hash(config.token);
      const storedOffset = await store.getOffset(botDigest);
      const parsedOffset = z.number().int().nonnegative().safeParse(storedOffset);
      if (!parsedOffset.success) throw new AppError('INTERNAL_ERROR', 'The Telegram update cursor is invalid.');
      const updates = (await api.getUpdates(config, parsedOffset.data)).sort((a, b) => a.update_id - b.update_id);
      let actionsProcessed = 0;
      const messageOutcomes: Partial<Record<ReplyMessageOutcome, number>> = {};
      const ignoredMessage = (reason: ReplyMessageOutcome) => { messageOutcomes[reason] = Math.min((messageOutcomes[reason] ?? 0) + 1, 100); };
      let nextOffset = parsedOffset.data;
      for (const update of updates) {
        if (update.message) {
          const message = update.message;
          const match = /^\/start(?:@[A-Za-z0-9_]{5,32})?\s+([A-Za-z0-9_-]{43})$/.exec(message.text ?? '');
          const chat = String(message.chat.id);
          const sender = String(message.from?.id ?? '');
          let verified = false;
          if (match && message.chat.type === 'private' && sender === chat) {
            try { verified = (await verifyLink({ botDigest: config.botDigest, challenge: match[1]!, chatId: chat, senderId: sender, isPrivate: true })).verified; }
            catch (error) {
              if (!(error instanceof AppError) || !['UNAUTHORIZED', 'NOT_FOUND', 'CONFLICT', 'INVALID_INPUT', 'CONSENT_REQUIRED'].includes(error.code)) throw error;
            }
          }
          if (verified) {
            actionsProcessed++;
          } else if (!match) {
            if (env().AMBASSADORS_CUSTOMER_REPLIES_ENABLED !== 'true') ignoredMessage('disabled');
            else if (message.chat.type !== 'private' || sender !== chat || message.from?.is_bot !== false) ignoredMessage('private_sender_required');
            else if (typeof message.text !== 'string' || !message.text.trim() || message.text.length > 4096
              || !Number.isSafeInteger(message.message_id) || (message.message_id ?? 0) < 1) ignoredMessage('invalid_text');
            else if (!Number.isSafeInteger(message.reply_to_message?.message_id)) ignoredMessage('unthreaded');
            else if (message.reply_to_message?.from?.is_bot !== true || String(message.reply_to_message.from.id) !== env().TELEGRAM_BOT_ID) ignoredMessage('bot_reply_required');
            else {
              const result = await intakeReply({ botDigest: config.botDigest, updateId: update.update_id, chatId: chat, senderId: sender,
                messageId: String(message.message_id), replyMessageId: String(message.reply_to_message.message_id), replyFromBot: true, isPrivate: true, text: message.text });
              if (result.disposition === 'accepted') actionsProcessed++;
              else if (result.disposition === 'ignored') {
                const reasons: Record<string, ReplyMessageOutcome> = { SOURCE_NOT_FOUND: 'source_not_found', CONTACT_NOT_CURRENT: 'contact_not_current', AMBIGUOUS_SOURCE: 'ambiguous_source' };
                ignoredMessage(reasons[result.reason ?? ''] ?? 'intake_ignored');
              }
            }
          }
        }
        if (update.callback_query) {
          const result = await processCallback(config, update.callback_query, update.update_id, store, api, now, readTask, advance, cancel,
            async (principal, id) => preview(principal, id), sendOwned, handleProductAction,
            (customer, purpose, expected) => contactFor(customer, purpose, expected), requireProactiveMessaging, applyFeedback, resolvePause, applyPause, resolveFresh, requestFresh);
          if (result) actionsProcessed++;
        }
        nextOffset = Math.max(nextOffset, update.update_id + 1);
      }
      const advancedOffset = await store.setOffset(botDigest, nextOffset);
      const parsedAdvanced = z.number().int().nonnegative().safeParse(advancedOffset);
      if (!parsedAdvanced.success) throw new AppError('INTERNAL_ERROR', 'The Telegram update cursor could not be persisted.');
      return { actionsProcessed, offset: parsedAdvanced.data, ...(Object.keys(messageOutcomes).length ? { messageOutcomes } : {}) };
    },
  };
}

async function processCallback(config: TelegramConfig, query: NonNullable<TelegramUpdate['callback_query']>, updateId: number, store: LocalTelegramStore,
  api: TelegramApi, now: () => number, readTask: typeof getTask, advance: typeof advanceTask, cancel: typeof cancelTask,
  renderPreview: (principal: Principal, id: string) => Promise<LocalTelegramPreview>,
  sendOwned: (principal: Principal, rendered: LocalTelegramPreview, key: string, expectedContact?: ContactSnapshot) => Promise<LocalTelegramReceipt>,
  handleProduct: (principal: Principal, binding: z.infer<typeof callbackBindingSchema>, callbackData: string, snapshot: ContactSnapshot, contactConfig: TelegramConfig) => Promise<string>,
  resolveCurrentContact: (customer: string, purpose: TelegramContactIntent, expected?: ContactSnapshot) => Promise<{ contact: ResolvedTelegramContact; config: TelegramConfig }>,
  requireProactiveMessaging: (principal: Principal) => Promise<void>, applyFeedback: typeof applyTelegramFeedback,
  resolvePause: typeof resolveTelegramRecommendationPause, applyPause: typeof applyTelegramRecommendationPause,
  resolveFresh: typeof resolveTelegramFreshRecommendations, requestFresh: typeof requestTelegramFreshRecommendations): Promise<boolean> {
  const chat = query.message?.chat?.id;
  const callbackConfig = { ...config, chatId: String(chat ?? ''), recipientMasked: '' };
  let answerConfig = callbackConfig;
  const answer = async (text: string) => { try { await api.answerCallbackQuery(answerConfig, query.id, text); } catch { /* callback handling is idempotent */ } };
  const messageId = query.message?.message_id;
  const callbackData = query.data;
  const privateChat = query.message?.chat?.type === 'private' || (query.message?.chat?.type === undefined && config.chatId === String(chat));
  if (!/^[1-9][0-9]{0,19}$/.test(String(chat ?? '')) || !privateChat || String(query.from.id) !== String(chat)
    || !Number.isSafeInteger(messageId)
    || !callbackData || Buffer.byteLength(callbackData) > 64) {
    await answer('This action is not available.');
    return false;
  }
  const packet = callbackData.startsWith(callbackPrefix) ? Buffer.from(callbackData.slice(callbackPrefix.length), 'base64url') : null;
  if (packet?.[17] === actionCodes.pause_recommendations || packet?.[17] === actionCodes.request_fresh_recommendations) {
    const fresh = packet[17] === actionCodes.request_fresh_recommendations;
    if (query.message?.chat.type !== 'private' || query.from.is_bot !== false
      || !Number.isSafeInteger(chat) || chat! <= 0 || !Number.isSafeInteger(query.from.id) || query.from.id <= 0
      || !Number.isSafeInteger(updateId) || updateId < 0
      || !Number.isSafeInteger(messageId) || messageId! <= 0 || !query.id || query.id.length > 128) {
      await answer('This action is not available.');
      return false;
    }
    try {
      const input = { botDigest: config.botDigest, chatHash: hash(String(chat)), handleHash: hash(callbackData) };
      const binding = callbackBindingSchema.safeParse(await (fresh ? resolveFresh(input) : resolvePause(input)));
      if (!binding.success || binding.data.actionName !== (fresh ? 'request_fresh_recommendations' : 'pause_recommendations')
        || binding.data.sourceComponentId !== (fresh ? 'fresh-recommendations-0' : 'pause-recommendations-0') || binding.data.messageId !== String(messageId)
        || !binding.data.productId || !binding.data.childReceiptId || !binding.data.contactId
        || !Number.isSafeInteger(binding.data.contactRevision) || binding.data.contactRevision! <= 0
        || !binding.data.contactPurpose || binding.data.expectedFeedbackRevision !== undefined
        || !verifyCallback(callbackConfig, callbackData, binding.data, now())) {
        await answer('This button is unavailable or has expired.');
        return false;
      }
      if (fresh) {
        const result = await requestFresh({ ...input, messageId: String(messageId), callbackId: query.id, updateId });
        if (result.customerId !== binding.data.customerId || result.childReceiptId !== binding.data.childReceiptId
          || result.command && (result.command.sourceTaskId !== binding.data.taskId || result.command.sourceProductId !== binding.data.productId)) {
          throw new AppError('INTERNAL_ERROR', 'The fresh recommendation request belongs to another source.');
        }
        const status = result.command?.state;
        await answer(result.outcome === 'requested' ? 'Fresh recommendations requested. Delivery follows your current preferences.'
          : result.outcome === 'request_in_progress' ? 'A recommendation request is already in progress. Check Ambassadors for its status.'
          : status === 'skipped' && result.command?.reasonCode === 'NO_RECOMMENDATIONS'
            ? 'No eligible picks in this saved edit. Open Ambassadors on the web to review or edit your saved choices.'
          : `This request was already recorded (status: ${status}). It will not create another request.`);
        return true;
      }
      const receipt = await applyPause({ ...input, messageId: String(messageId), callbackId: query.id, updateId });
      if (receipt.customerId !== binding.data.customerId || receipt.childReceiptId !== binding.data.childReceiptId) {
        throw new AppError('INTERNAL_ERROR', 'The saved Telegram preference belongs to another source.');
      }
      await answer(receipt.replayed ? 'This pause request was already processed. Check Ambassadors for your current preference.'
        : receipt.preference === 'none' ? 'Your messages remain off. You can change this in Ambassadors.'
        : 'Recommendations paused. Order updates remain available. You can change this in Ambassadors.');
      return true;
    } catch (error) {
      if (!(error instanceof AppError) || !['CONFLICT', 'INVALID_INPUT', 'UNAUTHORIZED', 'NOT_FOUND', 'CONSENT_REQUIRED'].includes(error.code)) throw error;
      await answer('This button is unavailable or has expired.');
      return false;
    }
  }
  const unavailable = packet?.[17] === actionCodes.show_updated_picks
    ? 'This button is unavailable. Use Get fresh recommendations on a supported card, or open Ambassadors.'
    : 'This button is unavailable or has expired. Open Ambassadors for a fresh recommendation.';
  let resolved: unknown;
  let isProductCallback = false;
  try { resolved = await store.resolveCallback({ orgId: 'northline', chatHash: hash(String(chat)), handleHash: hash(callbackData) }); }
  catch (error) {
    if (!(error instanceof AppError) || error.code !== 'NOT_FOUND') throw error;
    try {
      resolved = await store.resolveProductCallback({ orgId: 'northline', chatHash: hash(String(chat)), handleHash: hash(callbackData) });
      isProductCallback = true;
    } catch (productError) {
      if (!(productError instanceof AppError) || productError.code !== 'NOT_FOUND') throw productError;
      await answer(unavailable);
      return false;
    }
  }
  const binding = callbackBindingSchema.safeParse(resolved);
  if (!binding.success || binding.data.actionName === 'pause_recommendations' || binding.data.actionName === 'request_fresh_recommendations' || binding.data.messageId !== String(messageId)) {
    await answer('This button is out of date. Return to Ambassadors to refresh it.');
    return false;
  }
  let snapshot: ContactSnapshot | undefined;
  if (binding.data.contactId && binding.data.contactRevision !== null && binding.data.contactRevision !== undefined) {
    const parsedPurpose = contactPurpose.safeParse(binding.data.contactPurpose);
    if (!parsedPurpose.success) {
      await answer('This action is no longer linked to the current Telegram contact.');
      return false;
    }
    snapshot = { contactId: binding.data.contactId, contactRevision: binding.data.contactRevision, contactPurpose: parsedPurpose.data };
  }
  let current: { contact: ResolvedTelegramContact; config: TelegramConfig };
  try {
    current = await resolveCurrentContact(binding.data.customerId, 'proactive', snapshot);
    if (current.contact.chatId !== String(chat) || (snapshot && (current.contact.id !== snapshot.contactId || current.contact.revision !== snapshot.contactRevision))) throw new AppError('CONFLICT', 'The Telegram contact changed.');
    answerConfig = current.config;
  } catch (error) {
    if (!(error instanceof AppError) || !['CONFLICT', 'CONSENT_REQUIRED', 'NOT_FOUND', 'UNAUTHORIZED'].includes(error.code)) throw error;
    await answer('This action is no longer linked to the current Telegram contact.');
    return false;
  }
  const effectiveSnapshot: ContactSnapshot = snapshot ?? { contactId: current.contact.id, contactRevision: current.contact.revision, contactPurpose: current.contact.purpose };
  if (!verifyCallback(current.config, callbackData, { ...binding.data, ...effectiveSnapshot }, now())) {
    await answer(packet?.[17] === actionCodes.show_updated_picks ? unavailable : 'This button is out of date. Return to Ambassadors to refresh it.');
    return false;
  }
  const expiry = Date.parse(binding.data.expiresAt);
  const principal: Principal = { actorId: binding.data.customerId, customerId: binding.data.customerId, role: 'customer', orgId: 'northline', expiresAt: expiry };
  let applied = false;
  try {
    if (isProductCallback) {
      if (binding.data.actionName.startsWith('feedback_') || binding.data.actionName === 'show_updated_picks') {
        if (query.message?.chat.type !== 'private' || query.from.is_bot !== false || binding.data.expectedFeedbackRevision === undefined || !binding.data.productId || !binding.data.childReceiptId || !Number.isSafeInteger(updateId)) throw new AppError('INVALID_INPUT', 'The feedback binding is invalid.');
        await applyFeedback({ botDigest: current.config.botDigest, chatHash: hash(String(chat)), handleHash: hash(callbackData),
          messageId: String(messageId), callbackId: query.id, updateId }, binding.data.actionName === 'show_updated_picks');
        await answer(binding.data.actionName === 'show_updated_picks' ? 'Updated picks requested.' : 'Feedback saved.');
        return true;
      }
      const response = await handleProduct(principal, binding.data, callbackData, effectiveSnapshot, current.config);
      await requireProactiveMessaging(principal);
      await answer(response);
      return true;
    }
    if (binding.data.actionName === 'resume_task') await requireProactiveMessaging(principal);
    await resolveCurrentContact(principal.customerId!, 'proactive', effectiveSnapshot);
    const task = await readTask(principal, binding.data.taskId);
    const surfaceId = `task-${binding.data.taskId}-v${binding.data.taskVersion}`;
    const input = {
      idempotencyKey: `telegram-a2ui-${hash(callbackData)}`,
      message: { version: A2UI_VERSION, action: { name: binding.data.actionName, surfaceId,
        sourceComponentId: binding.data.sourceComponentId, timestamp: new Date(now()).toISOString(),
        context: { taskId: binding.data.taskId, expectedVersion: binding.data.taskVersion } } },
    };
    const validated = validateTaskAction(input, task as SurfaceTask);
    const transition = { expectedVersion: validated.message.action.context.expectedVersion, idempotencyKey: validated.idempotencyKey };
    if (validated.message.action.name === 'resume_task') {
      await resolveCurrentContact(principal.customerId!, 'proactive', effectiveSnapshot);
      const advancedTask = await advance(principal, binding.data.taskId, transition);
      if (advancedTask.state === 'input_required' && process.env.OPENAI_API_KEY?.trim()) {
        await resolveCurrentContact(principal.customerId!, 'proactive', effectiveSnapshot);
        const reasoning = await generateTaskReasoning(principal, binding.data.taskId, {
          expectedVersion: advancedTask.version, idempotencyKey: `telegram-reasoning-${hash(callbackData)}`,
        }, {
          beforeEffect: async () => { await resolveCurrentContact(principal.customerId!, 'proactive', effectiveSnapshot); },
          afterEffect: async () => { await resolveCurrentContact(principal.customerId!, 'proactive', effectiveSnapshot); },
        });
        if (reasoning.status !== 'ready') {
          await answer('Model analysis needs attention in Ambassadors.');
          return true;
        }
      }
      const next = await renderPreview(principal, binding.data.taskId);
      if (next.expectedVersion > binding.data.taskVersion) {
        await sendOwned(principal, next, `telegram-a2ui-next-${hash(callbackData)}`, effectiveSnapshot);
      }
    } else {
      await resolveCurrentContact(principal.customerId!, 'proactive', effectiveSnapshot);
      await cancel(principal, binding.data.taskId, transition);
    }
    applied = true;
    await answer('Task action completed.');
  } catch (error) {
    if (error instanceof AppError && ['CONFLICT', 'INVALID_INPUT', 'UNAUTHORIZED', 'NOT_FOUND', 'CONSENT_REQUIRED'].includes(error.code)) {
      await answer(error.code === 'CONSENT_REQUIRED'
        ? 'Enable proactive messages in Ambassadors before continuing.'
        : 'This button is out of date. Return to Ambassadors to refresh it.');
    } else {
      throw error;
    }
  }
  return applied;
}

const service = createLocalOutreachTelegramService();
export const getLocalTelegramStatus = (request: Request) => service.getStatus(request);
export const getLocalTelegramPreview = (request: Request, id: string) => service.getPreview(request, id);
export const sendLocalOutreachTelegram = (request: Request, id: string, input: unknown) => service.send(request, id, input);
export const pollLocalOutreachTelegram = (request: Request, id: string, receiptId: string) => service.pollReceipt(request, id, receiptId);
export const pollLocalTelegramCallbacks = () => service.pollCallbacks();
