import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { generateTaskReasoning, getOptionalTaskReasoning, getTaskReasoning } from '../agents/task-reasoning';
import { getCustomerContext } from '../agents/customer-context';
import { recordTelegramProductSelection } from '../agents/shopping-actions';
import { productVisuals } from '../../fixtures/product-visuals';
import type { LocalTelegramConnectionStatus, LocalTelegramPreview, LocalTelegramReceipt, ShoppingActionName, TelegramProductCard } from '../../contracts';
import { cancelTask, getTask, advanceTask } from '../agents/customer-agent';
import { getCustomerOutreach } from '../agents/customer-outreach';
import { assertSameOrigin, resolvePrincipal, type Principal } from '../auth';
import { rpc } from '../db';
import { AppError } from '../errors';
import { getCatalogWithStock, getCustomer } from '../repositories/reads';
import { idempotencyKey } from '../validation';
import { assertLocalOutreachRequest } from './local-outreach-http';
import { A2UI_VERSION, buildTaskSurface, validateTaskAction, type SurfaceTask } from '../protocols/a2ui/task-surface';
import { buildShoppingSurface, validateShoppingAction, type ShoppingSurfaceWire } from '../protocols/a2ui/shopping-surface';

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
const callbackAction = z.enum(['resume_task', 'cancel_task', 'explain_product', 'choose_product', 'more_options']);
const taskAction = z.enum(['resume_task', 'cancel_task']);
const productAction = z.enum(['explain_product', 'choose_product', 'more_options']);
const receiptSchema = z.object({
  id: z.uuid(), taskId: z.uuid(), customerId, taskVersion: z.number().int().nonnegative().safe(),
  status, messageId: z.string().max(128).nullable(),
  providerStatus: z.string().max(40).nullable(), errorCode: z.string().regex(/^[A-Z0-9_]{1,80}$/).nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), newlyReserved: z.boolean().optional(),
}).strict();
const sendInput = z.object({ expectedVersion: z.number().int().nonnegative().max(2_147_483_647), idempotencyKey }).strict();
const callbackBindingSchema = z.object({
  taskId: z.uuid(), customerId, taskVersion: z.number().int().nonnegative().max(2_147_483_647),
  sourceComponentId: z.string().min(1).max(160), actionName: callbackAction,
  receiptId: z.uuid(), childReceiptId: z.uuid().optional(), productId: z.string().min(1).max(128).optional(),
  expiresAt: z.string().datetime({ offset: true }), messageId: z.string().min(1).max(128),
}).strict();
const childReceiptSchema = z.object({
  id: z.uuid(), parentReceiptId: z.uuid(), taskId: z.uuid(), customerId, taskVersion: z.number().int().nonnegative().safe(),
  productId: z.string().min(1).max(128), status, messageId: z.string().max(128).nullable(),
  providerStatus: z.string().max(40).nullable(), errorCode: z.string().regex(/^[A-Z0-9_]{1,80}$/).nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), newlyReserved: z.boolean().optional(),
}).strict();

type ReceiptRow = z.infer<typeof receiptSchema>;
type TelegramConfig = { token: string; chatId: string; recipientMasked: string; callbackKey: Buffer };
type CallbackReservation = { handleHash: string; sourceComponentId: string; actionName: z.infer<typeof callbackAction>; expiresAt: string };
type ProductCallbackReservation = { handleHash: string; sourceComponentId: string; actionName: ShoppingActionName; expiresAt: string };
type ReserveInput = { orgId: 'northline'; actorId: string; taskId: string; taskVersion: number; idempotencyKey: string; fingerprint: string; chatHash: string; callbacks: CallbackReservation[] };
type SettleInput = Omit<ReserveInput, 'chatHash' | 'callbacks'> & { status: 'accepted' | 'failed' | 'unknown'; messageId: string | null; errorCode: string | null };
type GetInput = { orgId: 'northline'; actorId: string; taskId: string; id: string };
type ChildReserveInput = { orgId: 'northline'; actorId: string; taskId: string; parentId: string; taskVersion: number; productId: string;
  idempotencyKey: string; fingerprint: string; chatHash: string; callbacks: ProductCallbackReservation[] };
type ChildSettleInput = { orgId: 'northline'; actorId: string; taskId: string; id: string; status: 'accepted' | 'failed' | 'unknown'; messageId: string | null; errorCode: string | null };
type TelegramUpdate = { update_id: number; callback_query?: { id: string; data?: string; from: { id: number }; message?: { message_id: number; chat: { id: number } } } };
type TelegramApi = {
  sendMessage(config: TelegramConfig, text: string, keyboard: { text: string; callback_data: string }[][]): Promise<{ messageId: string }>;
  sendPhoto(config: TelegramConfig, photoUrl: string, caption: string, keyboard: { text: string; callback_data: string }[][]): Promise<{ messageId: string }>;
  editMessageCaption(config: TelegramConfig, messageId: string, caption: string): Promise<void>;
  getUpdates(config: TelegramConfig, offset: number): Promise<TelegramUpdate[]>;
  answerCallbackQuery(config: TelegramConfig, id: string, text: string): Promise<void>;
};
type LocalTelegramStore = {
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
  reserve: input => rpc('ambassadors_local_telegram_reserve', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_task_version: input.taskVersion,
    p_key: input.idempotencyKey, p_fingerprint: input.fingerprint, p_chat_hash: input.chatHash,
    p_callbacks: input.callbacks,
  }),
  settle: input => rpc('ambassadors_local_telegram_settle', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_key: input.idempotencyKey,
    p_fingerprint: input.fingerprint, p_status: input.status, p_message_id: input.messageId, p_error_code: input.errorCode,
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
  }),
  childSettle: input => rpc('ambassadors_local_telegram_child_settle', {
    p_org: input.orgId, p_actor: input.actorId, p_task: input.taskId, p_id: input.id,
    p_status: input.status, p_message_id: input.messageId, p_error_code: input.errorCode,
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
  if (!chat.success) add('TELEGRAM_CHAT_ID');
  const recipientMasked = maskedChat(env.TELEGRAM_CHAT_ID);
  const connection: LocalTelegramConnectionStatus = {
    configured: missing.length === 0,
    enabled: env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED === 'true',
    recipientMasked,
    missing,
    provider: 'telegram',
    mode: 'local_only',
  };
  if (!connection.configured || !token.success || !chat.success || !env.AMBASSADORS_SESSION_SECRET) return { status: connection };
  const callbackKey = createHmac('sha256', token.data).update('ambassadors-local-telegram-callback-v1').digest();
  return { status: connection, config: { token: token.data, chatId: chat.data, recipientMasked: recipientMasked!, callbackKey } };
}

export class TelegramApiError extends Error {
  constructor(readonly code: number | null, readonly definitive: boolean) { super('Telegram Bot API request failed.'); }
}

function createTelegramApi(fetchImpl: typeof fetch): TelegramApi {
  async function call(config: TelegramConfig, method: string, payload: Record<string, unknown>, allowUnchanged = false): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${config.token}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10_000),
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
      const value = await call(config, 'getUpdates', { offset, limit: 100, timeout: 0, allowed_updates: ['callback_query'] });
      const parsed = z.array(z.unknown()).safeParse(value);
      if (!parsed.success) throw new TelegramApiError(null, false);
      return parsed.data.flatMap(item => {
        const update = z.object({ update_id: z.number().int().nonnegative(), callback_query: z.object({
          id: z.string().min(1).max(200), data: z.string().max(64).optional(),
          from: z.object({ id: z.number().int().positive() }).passthrough(),
          message: z.object({ message_id: z.number().int().positive(), chat: z.object({ id: z.union([z.number().int(), z.string()]) }).passthrough() }).passthrough().optional(),
        }).passthrough().optional() }).passthrough().safeParse(item);
        return update.success ? [update.data as TelegramUpdate] : [];
      });
    },
    async answerCallbackQuery(config, id, text) {
      await call(config, 'answerCallbackQuery', { callback_query_id: id, text });
    },
  };
}

const actionCodes = { resume_task: 1, cancel_task: 2, explain_product: 3, choose_product: 4, more_options: 5 } as const;
const componentsByCode = { 1: 'resume-task', 2: 'cancel-task', 3: 'explain-product', 4: 'choose-product', 5: 'more-options' } as const;
const actionsByCode = { 1: 'resume_task', 2: 'cancel_task', 3: 'explain_product', 4: 'choose_product', 5: 'more_options' } as const;
const callbackPrefix = 'a2.';

function callbackMacInput(config: TelegramConfig, input: { payload: Buffer; taskId: string; customerId: string; taskVersion: number; action: string; componentId: string; productId?: string }): Buffer {
  const prefix = input.productId ? 'ambassadors-telegram-shopping-v1\0' : 'ambassadors-telegram-a2ui-v1\0';
  const binding = `\0${config.chatId}\0${input.taskId}\0${input.customerId}\0${input.taskVersion}\0${input.action}\0${input.componentId}`;
  return Buffer.concat([Buffer.from(prefix), input.payload, Buffer.from(binding), ...(input.productId ? [Buffer.from(`\0${input.productId}`)] : [])]);
}

function componentCode(action: z.infer<typeof callbackAction>): number { return actionCodes[action]; }

function issueCallback(config: TelegramConfig, input: { taskId: string; customerId: string; taskVersion: number; action: z.infer<typeof callbackAction>;
  componentId: string; productId?: string; expiresAt: number }) {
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
  const component = componentsByCode[bytes[18] as keyof typeof componentsByCode];
  if (!action || !component || action !== binding.actionName || componentCode(binding.actionName) !== bytes[18]
    || !sourceMatchesAction(binding.actionName, binding.sourceComponentId) || expiresAt !== Date.parse(binding.expiresAt)) return false;
  const isProductAction = productAction.safeParse(binding.actionName).success;
  if (isProductAction !== Boolean(binding.productId) || (isProductAction && !binding.childReceiptId)) return false;
  const expected = createHmac('sha256', config.callbackKey).update(callbackMacInput(config, {
    payload, taskId: binding.taskId, customerId: binding.customerId, taskVersion: binding.taskVersion,
    action, componentId: binding.sourceComponentId, ...(binding.productId ? { productId: binding.productId } : {}),
  })).digest().subarray(0, 12);
  const supplied = bytes.subarray(19);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function sourceMatchesAction(action: z.infer<typeof callbackAction>, source: string): boolean {
  if (action === 'resume_task') return source === 'resume-task';
  if (action === 'cancel_task') return source === 'cancel-task';
  if (action === 'explain_product') return /^explain-(?:product-)?\d{1,2}$/.test(source);
  if (action === 'choose_product') return /^choose-(?:product-)?\d{1,2}$/.test(source);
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
  readInventory: typeof getCatalogWithStock,
): Promise<TelegramProductCard[]> {
  if (!candidates.length || candidates.length > 3) throw new AppError('CONFLICT', 'No current product cards are available.');
  const [customer, inventory] = await Promise.all([readCustomer(task.customerId), readInventory()]);
  if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'A consented customer profile is required for product cards.');
  const cards = candidates.map((candidate, index) => {
    const item = inventory.find(row => row.product.id === candidate.productId);
    const visual = productVisuals[candidate.productId];
    if (!item || item.product.priceCents !== candidate.priceCents || item.product.priceCents > customer.budgetCents
      || item.onlineQty + item.storeQty <= 0) {
      throw new AppError('CONFLICT', 'A product card changed. Refresh recommendations before sending.');
    }
    if (visual) {
      const image = new URL(visual.imageUrl);
      if (image.protocol !== 'https:' || image.username || image.password || image.hash) {
        throw new AppError('INTERNAL_ERROR', 'A product image URL is invalid.');
      }
    }
    return {
      productId: item.product.id, productName: item.product.name, priceCents: item.product.priceCents,
      rationale: candidate.rationale, imageUrl: visual?.imageUrl ?? '', imageAlt: visual?.imageAlt ?? `${item.product.name} (image unavailable)`,
      buttons: [
        { label: 'Why this', actionName: 'explain_product' as const, sourceComponentId: `explain-${index}` },
        { label: 'Choose this', actionName: 'choose_product' as const, sourceComponentId: `choose-${index}` },
        ...(hasMore && index === candidates.length - 1
          ? [{ label: 'More options', actionName: 'more_options' as const, sourceComponentId: 'more-options' }]
          : []),
      ],
    } satisfies TelegramProductCard;
  });
  const shopping = buildShoppingSurface({ taskId: task.id, expectedVersion: task.version, message,
    products: cards.map(({ productId, productName, priceCents, rationale }) => ({ productId, productName, priceCents, rationale })), hasMore });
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
  getInventory?: typeof getCatalogWithStock;
  getCustomer?: typeof getCustomer;
  getCustomerContext?: typeof getCustomerContext;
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
  const readInventory = options.getInventory ?? getCatalogWithStock;
  const readCustomer = options.getCustomer ?? getCustomer;
  const readContext = options.getCustomerContext ?? getCustomerContext;
  const recordSelection = options.recordSelection ?? recordTelegramProductSelection;
  const advance = options.advanceTask ?? advanceTask;
  const cancel = options.cancelTask ?? cancelTask;
  const sourceStore = options.store ?? defaultStore;
  const store: LocalTelegramStore = { ...sourceStore,
    settle: async input => { const result = await sourceStore.settle(input); await options.afterEffect?.(); return result; },
    childSettle: async input => { const result = await sourceStore.childSettle(input); await options.afterEffect?.(); return result; },
  };
  const sourceApi = options.api ?? createTelegramApi(fetch);
  const api: TelegramApi = { ...sourceApi,
    sendMessage: async (...args) => { await options.beforeEffect?.(); return sourceApi.sendMessage(...args); },
    sendPhoto: async (...args) => { await options.beforeEffect?.(); return sourceApi.sendPhoto(...args); },
  };

  async function requireProactiveMessaging(principal: Principal): Promise<void> {
    if (!principal.customerId) throw new AppError('UNAUTHORIZED', 'A customer profile is required for proactive messaging.');
    const context = await readContext(principal, principal.customerId);
    if (context.messagePreference !== 'proactive') {
      throw new AppError('CONSENT_REQUIRED', 'Proactive messaging is disabled for this customer.');
    }
  }

  function configuration() { return readConfiguration(env()); }
  function requireConfiguration(): { currentEnv: NodeJS.ProcessEnv; config: TelegramConfig } {
    const currentEnv = env();
    const loaded = readConfiguration(currentEnv);
    if (!loaded.config) throw new AppError('NOT_CONFIGURED', 'Local Telegram is not fully configured.', { missing: loaded.status.missing });
    return { currentEnv, config: loaded.config };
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
        productCards = await buildProductCards(principal, task, visible, message, candidates.length > visible.length,
          readCustomer, readInventory);
        shoppingA2uiMessages = buildShoppingSurface({
          taskId: id, expectedVersion: task.version, message,
          products: productCards.map(card => ({ productId: card.productId, productName: card.productName,
            priceCents: card.priceCents, rationale: card.rationale })), hasMore: candidates.length > visible.length,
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

  async function sendOwned(principal: Principal, rendered: LocalTelegramPreview, key: string): Promise<LocalTelegramReceipt> {
    if (rendered.customerId !== principal.customerId || rendered.taskId === '' || !idempotencyKey.safeParse(key).success) {
      throw new AppError('INVALID_INPUT', 'The Telegram follow-up is invalid.');
    }
    await requireProactiveMessaging(principal);
    const { config } = requireConfiguration();
    const taskVersion = rendered.expectedVersion;
    const expiration = Math.min(principal.expiresAt, now() + 60 * 60 * 1000);
    const inline: { text: string; callback_data: string }[][] = [];
    const callbacks: CallbackReservation[] = [];
    for (const button of rendered.buttons) {
      if (button.sourceComponentId !== 'resume-task' && button.sourceComponentId !== 'cancel-task') continue;
      const token = issueCallback(config, { taskId: rendered.taskId, customerId: rendered.customerId, taskVersion,
        action: button.actionName, componentId: button.sourceComponentId, expiresAt: expiration });
      callbacks.push({ handleHash: token.handleHash, sourceComponentId: button.sourceComponentId,
        actionName: button.actionName, expiresAt: token.expiresAt });
      inline.push([{ text: button.label, callback_data: token.callbackData }]);
    }
    const chatHash = hash(config.chatId);
    const fingerprint = hash(JSON.stringify({ orgId: 'northline', customerId: principal.customerId, taskId: rendered.taskId,
      taskVersion, message: rendered.message, chatHash, buttons: rendered.buttons }));
    const reservationInput: ReserveInput = { orgId: 'northline', actorId: principal.actorId, taskId: rendered.taskId,
      taskVersion, idempotencyKey: key, fingerprint, chatHash, callbacks };
    const reservation = receiptSchema.safeParse(await store.reserve(reservationInput));
    if (!reservation.success) throw new AppError('INTERNAL_ERROR', 'A Telegram message reservation could not be verified.');
    const row = reservation.data;
    if (row.customerId !== principal.customerId || row.taskId !== rendered.taskId || row.taskVersion !== taskVersion) {
      throw new AppError('UNAUTHORIZED', 'The Telegram reservation is outside this customer task.');
    }
    if (!row.newlyReserved) {
      if (row.status === 'accepted' && rendered.productCards?.length) {
        const outcomes = await sendProductCards(principal, rendered.taskId, row.id, taskVersion, rendered.productCards);
        if (outcomes.some(outcome => outcome !== 'accepted')) return { ...publicReceipt(row, config.recipientMasked), status: 'unknown', errorCode: 'TELEGRAM_CARD_RESULT_UNKNOWN' };
      }
      return publicReceipt(row, config.recipientMasked);
    }
    let introMessageId: string;
    try {
      await requireProactiveMessaging(principal);
      introMessageId = (await api.sendMessage(config, rendered.message, inline)).messageId;
      if (options.afterEffect) {
        if (!store.noteIntro) throw new AppError('NOT_CONFIGURED', 'Durable intro outcome storage is required.');
        await store.noteIntro({ ...reservationInput, status: 'accepted', messageId: introMessageId, errorCode: null });
        await options.afterEffect();
      }
    }
    catch (error) {
      if (error instanceof AppError && error.code === 'CONSENT_REQUIRED') {
        const settled = receiptSchema.safeParse(await store.settle({ ...reservationInput, status: 'failed', messageId: null, errorCode: 'CONSENT_REQUIRED' }));
        if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram reservation could not be closed after preference changed.');
        throw error;
      }
      const rejected = error instanceof TelegramApiError && error.definitive;
      return publicReceipt(await store.settle({ ...reservationInput, status: rejected ? 'failed' : 'unknown',
        messageId: null, errorCode: rejected ? errorCode(error) : 'TELEGRAM_RESULT_UNKNOWN' }), config.recipientMasked);
    }
    if (!rendered.productCards?.length) {
      return publicReceipt(await store.settle({ ...reservationInput, status: 'accepted', messageId: introMessageId, errorCode: null }), config.recipientMasked);
    }
    let outcomes: Array<'accepted' | 'failed' | 'unknown'>;
    try { outcomes = await sendProductCards(principal, rendered.taskId, row.id, taskVersion, rendered.productCards); }
    catch (error) {
      if (error instanceof AppError && error.code === 'CONSENT_REQUIRED') {
        const settled = receiptSchema.safeParse(await store.settle({ ...reservationInput, status: 'failed', messageId: null, errorCode: 'CONSENT_REQUIRED' }));
        if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram reservation could not be closed after preference changed.');
      }
      throw error;
    }
    const failed = outcomes.some(outcome => outcome === 'failed');
    const unknown = outcomes.some(outcome => outcome === 'unknown');
    const finalStatus = unknown ? 'unknown' : failed ? 'failed' : 'accepted';
    return publicReceipt(await store.settle({ ...reservationInput, status: finalStatus,
      messageId: finalStatus === 'accepted' ? introMessageId : null,
      errorCode: finalStatus === 'accepted' ? null : unknown ? 'TELEGRAM_CARD_RESULT_UNKNOWN' : 'TELEGRAM_CARD_FAILED' }), config.recipientMasked);
  }

  async function sendProductCards(principal: Principal, taskId: string, parentId: string, taskVersion: number, cards: TelegramProductCard[]): Promise<Array<'accepted' | 'failed' | 'unknown'>> {
    const { config } = requireConfiguration();
    const outcomes: Array<'accepted' | 'failed' | 'unknown'> = [];
    for (const card of cards) outcomes.push(await sendProductCard(principal, taskId, parentId, taskVersion, card, config));
    return outcomes;
  }

  async function sendProductCard(principal: Principal, taskId: string, parentId: string, taskVersion: number, card: TelegramProductCard, config: TelegramConfig): Promise<'accepted' | 'failed' | 'unknown'> {
    if (!card.productId || !card.productName || !Number.isSafeInteger(card.priceCents) || card.priceCents <= 0
      || !card.rationale || !card.imageAlt || card.buttons.length < 2 || card.buttons.length > 3) {
      throw new AppError('INVALID_INPUT', 'The Telegram product card is invalid.');
    }
    if (card.imageUrl) {
      const photo = new URL(card.imageUrl);
      if (photo.protocol !== 'https:' || photo.username || photo.password || photo.hash) throw new AppError('INVALID_INPUT', 'The Telegram product image must use a public HTTPS URL.');
    }
    const caption = `${card.productName} — ${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(card.priceCents / 100)}\n${card.rationale}`;
    if (Buffer.byteLength(caption, 'utf8') > 1000) throw new AppError('INVALID_INPUT', 'The Telegram product caption is too long.');
    const expiration = Math.min(principal.expiresAt, now() + 60 * 60 * 1000);
    const keyboard: { text: string; callback_data: string }[][] = [];
    const callbacks: ProductCallbackReservation[] = [];
    for (const button of card.buttons) {
      const action = productAction.safeParse(button.actionName);
      if (!action.success || !sourceMatchesAction(action.data, button.sourceComponentId)) throw new AppError('INVALID_INPUT', 'A Telegram product button is invalid.');
      const issued = issueCallback(config, { taskId, customerId: principal.customerId!, taskVersion,
        action: action.data, componentId: button.sourceComponentId, productId: card.productId, expiresAt: expiration });
      callbacks.push({ handleHash: issued.handleHash, sourceComponentId: button.sourceComponentId,
        actionName: action.data, expiresAt: issued.expiresAt });
      keyboard.push([{ text: button.label, callback_data: issued.callbackData }]);
    }
    const fingerprint = hash(JSON.stringify({ parentId, taskVersion, productId: card.productId, photo: card.imageUrl,
      caption, buttons: card.buttons, chatHash: hash(config.chatId) }));
    const key = `telegram-card-${hash(`${parentId}\0${card.productId}`)}`;
    const child = childReceiptSchema.safeParse(await store.childReserve({ orgId: 'northline', actorId: principal.actorId,
      taskId, parentId, taskVersion, productId: card.productId, idempotencyKey: key,
      fingerprint, chatHash: hash(config.chatId), callbacks }));
    if (!child.success) throw new AppError('INTERNAL_ERROR', 'The Telegram product card reservation is invalid.');
    const row = child.data;
    if (row.parentReceiptId !== parentId || row.productId !== card.productId || row.taskVersion !== taskVersion
      || row.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The product card reservation is outside this task.');
    if (!row.newlyReserved) return childOutcome.parse(row.status);
    try {
      await requireProactiveMessaging(principal);
      const sent = card.imageUrl
        ? await api.sendPhoto(config, card.imageUrl, caption, keyboard)
        : await api.sendMessage(config, caption, keyboard);
      const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
        taskId: row.taskId, id: row.id, status: 'accepted', messageId: sent.messageId, errorCode: null }));
      if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram product card result could not be persisted.');
      return childOutcome.parse(settled.data.status);
    } catch (error) {
      if (error instanceof AppError && error.code === 'CONSENT_REQUIRED') {
        const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
          taskId: row.taskId, id: row.id, status: 'failed', messageId: null, errorCode: 'CONSENT_REQUIRED' }));
        if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The product card reservation could not be closed after preference changed.');
        throw error;
      }
      if (!(error instanceof TelegramApiError)) throw error;
      const rejected = error.definitive;
      const settled = childReceiptSchema.safeParse(await store.childSettle({ orgId: 'northline', actorId: principal.actorId,
        taskId: row.taskId, id: row.id, status: rejected ? 'failed' : 'unknown', messageId: null,
        errorCode: rejected ? errorCode(error) : 'TELEGRAM_RESULT_UNKNOWN' }));
      if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The Telegram product card result could not be persisted.');
      return childOutcome.parse(settled.data.status);
    }
  }

  async function handleProductAction(principal: Principal, binding: z.infer<typeof callbackBindingSchema>, callbackData: string): Promise<string> {
    if (!productAction.safeParse(binding.actionName).success || !binding.productId || !binding.childReceiptId) {
      throw new AppError('INVALID_INPUT', 'The product action binding is invalid.');
    }
    await requireProactiveMessaging(principal);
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
    const [customer, inventory] = await Promise.all([readCustomer(task.customerId), readInventory()]);
    const item = inventory.find(row => row.product.id === candidate.productId);
    if (!customer?.consented || !item || item.product.priceCents !== candidate.priceCents
      || item.product.priceCents > customer.budgetCents || item.onlineQty + item.storeQty <= 0) {
      throw new AppError('CONFLICT', 'This product changed. Refresh current recommendations.');
    }

    if (action.message.action.name === 'explain_product') return `Why this: ${candidate.rationale}`.slice(0, 200);
    if (action.message.action.name === 'choose_product') {
      const selection = await recordSelection(principal, binding.taskId, { expectedVersion: binding.taskVersion,
        productId: binding.productId, idempotencyKey: `telegram-product-choice-${hash(callbackData)}` });
      if (selection.productId !== binding.productId || selection.priceCents !== candidate.priceCents || selection.state !== 'selected') {
        throw new AppError('INTERNAL_ERROR', 'The product selection could not be verified.');
      }
      const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(selection.priceCents / 100);
      await requireProactiveMessaging(principal);
      await api.editMessageCaption(requireConfiguration().config, binding.messageId,
        `${item.product.name} — ${price}\n${candidate.rationale}\n\nSelected for review. Nothing has been purchased. Confirm separately in Ambassadors.`);
      return 'Selection saved. No purchase was made.';
    }

    if (action.message.action.name !== 'more_options' || candidateIndex !== 2 || !hasMore) {
      throw new AppError('CONFLICT', 'No additional recommendations are available from this card.');
    }
    const remaining = reasoning.result.candidateRationales.slice(candidateIndex + 1, candidateIndex + 4);
    const cards = await buildProductCards(principal, task, remaining, 'More options from your recommendations.', false, readCustomer, readInventory);
    const outcomes = await sendProductCards(principal, binding.taskId, binding.receiptId, binding.taskVersion, cards);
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
      return publicReceipt(stored.data, maskedChat(env().TELEGRAM_CHAT_ID) ?? '…');
    },

    async pollCallbacks(): Promise<{ actionsProcessed: number; offset: number }> {
      const loaded = configuration();
      if (!loaded.status.enabled || !loaded.config) return { actionsProcessed: 0, offset: 0 };
      const config = loaded.config;
      const botDigest = hash(config.token);
      const storedOffset = await store.getOffset(botDigest);
      const parsedOffset = z.number().int().nonnegative().safeParse(storedOffset);
      if (!parsedOffset.success) throw new AppError('INTERNAL_ERROR', 'The Telegram update cursor is invalid.');
      const updates = (await api.getUpdates(config, parsedOffset.data)).sort((a, b) => a.update_id - b.update_id);
      let actionsProcessed = 0;
      let nextOffset = parsedOffset.data;
      for (const update of updates) {
        if (update.callback_query) {
          const result = await processCallback(config, update.callback_query, store, api, now, readTask, advance, cancel,
            async (principal, id) => preview(principal, id), sendOwned, handleProductAction, requireProactiveMessaging);
          if (result) actionsProcessed++;
        }
        nextOffset = Math.max(nextOffset, update.update_id + 1);
      }
      const advancedOffset = await store.setOffset(botDigest, nextOffset);
      const parsedAdvanced = z.number().int().nonnegative().safeParse(advancedOffset);
      if (!parsedAdvanced.success) throw new AppError('INTERNAL_ERROR', 'The Telegram update cursor could not be persisted.');
      return { actionsProcessed, offset: parsedAdvanced.data };
    },
  };
}

async function processCallback(config: TelegramConfig, query: NonNullable<TelegramUpdate['callback_query']>, store: LocalTelegramStore,
  api: TelegramApi, now: () => number, readTask: typeof getTask, advance: typeof advanceTask, cancel: typeof cancelTask,
  renderPreview: (principal: Principal, id: string) => Promise<LocalTelegramPreview>,
  sendOwned: (principal: Principal, rendered: LocalTelegramPreview, key: string) => Promise<LocalTelegramReceipt>,
  handleProduct: (principal: Principal, binding: z.infer<typeof callbackBindingSchema>, callbackData: string) => Promise<string>,
  requireProactiveMessaging: (principal: Principal) => Promise<void>): Promise<boolean> {
  const answer = async (text: string) => { try { await api.answerCallbackQuery(config, query.id, text); } catch { /* callback handling is idempotent */ } };
  const chat = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  const callbackData = query.data;
  if (String(chat ?? '') !== config.chatId || String(query.from.id) !== config.chatId || !Number.isSafeInteger(messageId)
    || !callbackData || Buffer.byteLength(callbackData) > 64) {
    await answer('This action is not available.');
    return false;
  }
  let resolved: unknown;
  let isProductCallback = false;
  try { resolved = await store.resolveCallback({ orgId: 'northline', chatHash: hash(config.chatId), handleHash: hash(callbackData) }); }
  catch (error) {
    if (!(error instanceof AppError) || error.code !== 'NOT_FOUND') throw error;
    try {
      resolved = await store.resolveProductCallback({ orgId: 'northline', chatHash: hash(config.chatId), handleHash: hash(callbackData) });
      isProductCallback = true;
    } catch (productError) {
      if (!(productError instanceof AppError) || productError.code !== 'NOT_FOUND') throw productError;
      await answer('This action is not available.');
      return false;
    }
  }
  const binding = callbackBindingSchema.safeParse(resolved);
  if (!binding.success || binding.data.messageId !== String(messageId) || !verifyCallback(config, callbackData, binding.data, now())) {
    await answer('This button is out of date. Return to Ambassadors to refresh it.');
    return false;
  }
  const expiry = Date.parse(binding.data.expiresAt);
  const principal: Principal = { actorId: binding.data.customerId, customerId: binding.data.customerId, role: 'customer', orgId: 'northline', expiresAt: expiry };
  let applied = false;
  try {
    if (isProductCallback) {
      const response = await handleProduct(principal, binding.data, callbackData);
      await requireProactiveMessaging(principal);
      await answer(response);
      return true;
    }
    if (binding.data.actionName === 'resume_task') await requireProactiveMessaging(principal);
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
      const advancedTask = await advance(principal, binding.data.taskId, transition);
      if (advancedTask.state === 'input_required' && process.env.OPENAI_API_KEY?.trim()) {
        const reasoning = await generateTaskReasoning(principal, binding.data.taskId, {
          expectedVersion: advancedTask.version, idempotencyKey: `telegram-reasoning-${hash(callbackData)}`,
        });
        if (reasoning.status !== 'ready') {
          await answer('Model analysis needs attention in Ambassadors.');
          return true;
        }
      }
      const next = await renderPreview(principal, binding.data.taskId);
      if (next.expectedVersion > binding.data.taskVersion) {
        await sendOwned(principal, next, `telegram-a2ui-next-${hash(callbackData)}`);
      }
    } else await cancel(principal, binding.data.taskId, transition);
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
