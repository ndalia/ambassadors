import { createHash } from 'node:crypto';
import { z } from 'zod';
import { telegramRequestPayload } from './telegram-photo';
import { productVisuals } from '../../fixtures/product-visuals';
import { rpc } from '../db';
import { AppError } from '../errors';
import { resolveTelegramContact, type ResolvedTelegramContact } from './telegram-contacts';

const botToken = /^\d{5,20}:[A-Za-z0-9_-]{20,120}$/;
const contactId = z.uuid();
const recoveryInput = z.object({
  jobId: z.uuid(), owner: z.uuid(), fence: z.number().int().positive(), offerId: z.uuid(), offerVersion: z.number().int().positive(), customerId: z.string().min(1).max(128),
  customerFirstName: z.string().trim().min(1).max(80), originalProductName: z.string().trim().min(1).max(160),
  offerProductId: z.string().trim().min(1).max(128), offerProductName: z.string().trim().min(1).max(160),
  priceCents: z.number().int().positive(), catalogPriceCents: z.number().int().positive(), expiresAt: z.string().datetime({ offset: true }),
  contactId, contactRevision: z.number().int().positive(), contactPurpose: z.literal('transactional_and_proactive'),
}).strict();
const receipt = z.object({ id: z.uuid(), jobId: z.uuid(), offerId: z.uuid(), offerVersion: z.number().int().positive(),
  contactId, contactRevision: z.number().int().positive(), contactPurpose: z.literal('transactional_and_proactive'),
  status: z.enum(['sending', 'accepted', 'failed', 'unknown']), messageId: z.string().max(128).nullable(),
  providerStatus: z.string().max(40).nullable(), errorCode: z.string().max(80).nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), newlyReserved: z.boolean().optional(),
}).strict();

export type RecoveryOfferNotificationInput = z.infer<typeof recoveryInput>;
export type RecoveryOfferNotificationResult = { id: string; status: 'accepted' | 'failed' | 'unknown' };
type RecoveryContact = Pick<ResolvedTelegramContact, 'id' | 'revision' | 'purpose' | 'botDigest' | 'chatId'>;
type RecoveryConfig = { token: string; botDigest: string; chatId: string };
type RecoveryStore = {
  reserve(input: Record<string, unknown>): Promise<unknown>;
  settle(input: Record<string, unknown>): Promise<unknown>;
};
type RecoveryApi = {
  sendPhoto(config: RecoveryConfig, photoUrl: string, caption: string): Promise<{ messageId: string }>;
  sendMessage(config: RecoveryConfig, text: string): Promise<{ messageId: string }>;
};
type Dependencies = {
  env?: () => NodeJS.ProcessEnv;
  now?: () => number;
  resolveContact?: (customerId: string, purpose: 'proactive', expected: { contactId: string; revision: number }) => Promise<RecoveryContact | null>;
  store?: RecoveryStore;
  api?: RecoveryApi;
  fetchImpl?: typeof fetch;
};
type RecoverySendOptions = { beforeEffect?: () => Promise<void> };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

class RecoveryTelegramApiError extends Error {
  constructor(readonly definitive: boolean) { super('Telegram provider outcome was not accepted.'); }
}

function defaultStore(): RecoveryStore {
  return {
    reserve: input => rpc('ambassadors_local_recovery_offer_delivery_reserve', input),
    settle: input => rpc('ambassadors_local_recovery_offer_delivery_settle', input),
  };
}

function createApi(fetchImpl: typeof fetch): RecoveryApi {
  async function call(config: RecoveryConfig, method: string, payload: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${config.token}/${method}`, {
        method: 'POST', ...await telegramRequestPayload(payload), signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new RecoveryTelegramApiError(false);
    }
    let body: unknown;
    try { body = await response.json(); } catch { throw new RecoveryTelegramApiError(false); }
    const parsed = z.object({ ok: z.boolean(), result: z.unknown().optional(), error_code: z.number().int().optional() }).passthrough().safeParse(body);
    if (!response.ok || !parsed.success || !parsed.data.ok) {
      const code = parsed.success ? parsed.data.error_code ?? response.status : response.status;
      throw new RecoveryTelegramApiError(code >= 400 && code < 500 && code !== 408);
    }
    return parsed.data.result;
  }
  function message(value: unknown, expectedChatId: string): { messageId: string } {
    const parsed = z.object({ message_id: z.number().int().positive(), chat: z.object({ id: z.union([z.number().int(), z.string()]) }).passthrough() }).passthrough().safeParse(value);
    if (!parsed.success || String(parsed.data.chat.id) !== expectedChatId) throw new RecoveryTelegramApiError(false);
    return { messageId: String(parsed.data.message_id) };
  }
  return {
    async sendPhoto(config, photoUrl, caption) {
      return message(await call(config, 'sendPhoto', { chat_id: config.chatId, photo: photoUrl, caption }), config.chatId);
    },
    async sendMessage(config, text) {
      return message(await call(config, 'sendMessage', { chat_id: config.chatId, text }), config.chatId);
    },
  };
}

function configuration(env: NodeJS.ProcessEnv): { config?: Omit<RecoveryConfig, 'chatId'>; reason?: string } {
  if (env.AMBASSADORS_AUTH_MODE !== 'local' || env.AMBASSADORS_LOCAL_DEMO !== 'true' || env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true') {
    return { reason: 'The local Telegram transport is disabled.' };
  }
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !botToken.test(token)) return { reason: 'The local Telegram bot is not configured.' };
  return { config: { token, botDigest: hash(token) } };
}

function cleanName(value: string): string { return value.replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'Customer'; }
function money(cents: number): string { return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100); }
function expiry(value: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value));
}

export function createRecoveryOfferTelegramService(options: Dependencies = {}) {
  const env = options.env ?? (() => process.env);
  const now = options.now ?? (() => Date.now());
  const resolveContactImpl = options.resolveContact ?? ((customer, purpose, expected) => resolveTelegramContact(customer, purpose, expected));
  const store = options.store ?? defaultStore();
  const api = options.api ?? createApi(options.fetchImpl ?? fetch);

  async function send(raw: RecoveryOfferNotificationInput, sendOptions: RecoverySendOptions = {}): Promise<RecoveryOfferNotificationResult> {
    const input = recoveryInput.parse(raw);
    const loaded = configuration(env());
    if (!loaded.config) throw new AppError('NOT_CONFIGURED', loaded.reason ?? 'The local Telegram bot is not configured.');
    if (Date.parse(input.expiresAt) <= now()) throw new AppError('CONFLICT', 'The recovery offer has expired.');
    const contact = await resolveContactImpl(input.customerId, 'proactive', { contactId: input.contactId, revision: input.contactRevision });
    if (!contact || contact.id !== input.contactId || contact.revision !== input.contactRevision || contact.purpose !== input.contactPurpose
      || contact.botDigest !== loaded.config.botDigest) throw new AppError('CONSENT_REQUIRED', 'The recovery offer contact is no longer current.');
    const config: RecoveryConfig = { ...loaded.config, chatId: contact.chatId };
    const key = `job-${input.jobId}-recovery`;
    const fingerprint = hash(JSON.stringify([input.jobId, input.offerId, input.offerVersion, input.contactId, input.contactRevision, input.priceCents, input.expiresAt]));
    const chatHash = hash(contact.chatId);
    const binding = { p_job: input.jobId, p_owner: input.owner, p_fence: input.fence, p_offer: input.offerId, p_offer_version: input.offerVersion, p_org: 'northline', p_actor: input.customerId,
      p_key: key, p_fingerprint: fingerprint, p_chat_hash: chatHash, p_bot_digest: loaded.config.botDigest,
      p_contact_id: input.contactId, p_contact_revision: input.contactRevision, p_contact_purpose: input.contactPurpose };
    const settlementBinding = { p_job: input.jobId, p_owner: input.owner, p_fence: input.fence, p_org: 'northline', p_actor: input.customerId,
      p_key: key, p_fingerprint: fingerprint, p_offer: input.offerId, p_offer_version: input.offerVersion,
      p_contact_id: input.contactId, p_contact_revision: input.contactRevision, p_contact_purpose: input.contactPurpose };
    const reserved = receipt.safeParse(await store.reserve(binding));
    if (!reserved.success) throw new AppError('INTERNAL_ERROR', 'The recovery notification reservation could not be verified.');
    if (reserved.data.newlyReserved !== true) {
      return { id: reserved.data.id, status: reserved.data.status === 'accepted' ? 'accepted' : reserved.data.status === 'failed' ? 'failed' : 'unknown' };
    }
    await sendOptions.beforeEffect?.();
    const freshContact = await resolveContactImpl(input.customerId, 'proactive', { contactId: input.contactId, revision: input.contactRevision });
    if (!freshContact || freshContact.id !== input.contactId || freshContact.revision !== input.contactRevision
      || freshContact.purpose !== input.contactPurpose || freshContact.botDigest !== loaded.config.botDigest || freshContact.chatId !== contact.chatId) {
      try {
        const stale = receipt.safeParse(await store.settle({ ...settlementBinding, p_status: 'failed', p_message_id: null, p_error_code: 'CONTACT_CHANGED' }));
        if (!stale.success) throw new AppError('INTERNAL_ERROR', 'The stale recovery notification outcome could not be verified.');
      } catch (error) {
        if (error instanceof AppError && error.code !== 'CONFLICT') throw error;
      }
      throw new AppError('CONSENT_REQUIRED', 'The recovery offer contact changed before delivery.');
    }
    config.chatId = freshContact.chatId;
    const firstName = cleanName(input.customerFirstName);
    const original = cleanName(input.originalProductName);
    const approved = cleanName(input.offerProductName);
    const text = `Hi ${firstName} — we’re sorry your ${original} shipment is running late. A matching ${approved} is waiting in your private Ambassadors storefront for ${money(input.priceCents)} (10% goodwill offer; catalog ${money(input.catalogPriceCents)}), until ${expiry(input.expiresAt)}. Review it in the storefront when you’re ready; this is a separate purchase and nothing has been purchased.`;
    let sent: { messageId: string };
    try {
      const visual = productVisuals[input.offerProductId];
      sent = visual ? await api.sendPhoto(config, visual.imageUrl, text.slice(0, 1024)) : await api.sendMessage(config, text.slice(0, 4096));
    } catch (error) {
      const status = error instanceof RecoveryTelegramApiError && error.definitive ? 'failed' : 'unknown';
      const settled = receipt.safeParse(await store.settle({ ...settlementBinding, p_status: status, p_message_id: null,
        p_error_code: status === 'failed' ? 'TELEGRAM_PROVIDER_REJECTED' : 'TELEGRAM_PROVIDER_UNKNOWN' }));
      if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The recovery notification outcome could not be persisted.');
      return { id: settled.data.id, status: settled.data.status === 'failed' ? 'failed' : 'unknown' };
    }
    const settled = receipt.safeParse(await store.settle({ ...settlementBinding, p_status: 'accepted', p_message_id: sent.messageId, p_error_code: null }));
    if (!settled.success) throw new AppError('INTERNAL_ERROR', 'The recovery notification acceptance could not be persisted.');
    return { id: settled.data.id, status: settled.data.status === 'accepted' ? 'accepted' : 'unknown' };
  }

  return { send };
}

const service = createRecoveryOfferTelegramService();
export const sendRecoveryOfferTelegram = (input: RecoveryOfferNotificationInput, options?: RecoverySendOptions) => service.send(input, options);
