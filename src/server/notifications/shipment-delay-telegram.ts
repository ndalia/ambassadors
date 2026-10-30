import { createHash } from 'node:crypto';
import { z } from 'zod';
import { rpc } from '../db';
import { AppError } from '../errors';
import { resolveTelegramContact, type ResolvedTelegramContact } from './telegram-contacts';

const purpose = z.enum(['transactional', 'transactional_and_proactive']);
const inputSchema = z.object({ jobId: z.uuid(), owner: z.uuid(), fence: z.number().int().positive().safe(),
  caseId: z.uuid(), reportVersion: z.literal(1), customerId: z.string().min(1).max(128),
  customerFirstName: z.string().trim().min(1).max(80), originalProductName: z.string().trim().min(1).max(160),
  contactId: z.uuid(), contactRevision: z.number().int().positive().safe(), contactPurpose: purpose }).strict();
const receiptSchema = z.object({ id: z.uuid(), jobId: z.uuid(), caseId: z.uuid(), reportVersion: z.literal(1),
  contactId: z.uuid(), contactRevision: z.number().int().positive().safe(), contactPurpose: purpose,
  status: z.enum(['sending', 'accepted', 'failed', 'unknown']), messageId: z.string().max(128).nullable(),
  providerStatus: z.string().max(40).nullable(), errorCode: z.string().max(80).nullable(),
  createdAt: z.string().datetime({ offset: true }), updatedAt: z.string().datetime({ offset: true }), newlyReserved: z.boolean().optional(),
}).strict().refine(value => value.status !== 'accepted' || Boolean(value.messageId));
export type ShipmentDelayNotificationInput = z.infer<typeof inputSchema>;
export type ShipmentDelayNotificationResult = { id: string; status: 'accepted' | 'failed' | 'unknown' };
type Contact = Pick<ResolvedTelegramContact, 'id' | 'revision' | 'purpose' | 'botDigest' | 'chatId'>;
type Config = { token: string; botDigest: string; chatId: string };
type Store = { reserve(input: Record<string, unknown>): Promise<unknown>; settle(input: Record<string, unknown>): Promise<unknown> };
type Dependencies = { env?: () => NodeJS.ProcessEnv;
  resolveContact?: (customer: string, intent: 'transactional', expected: { contactId: string; revision: number }) => Promise<Contact | null>;
  store?: Store; fetchImpl?: typeof fetch; api?: { sendMessage(config: Config, text: string): Promise<{ messageId: string }> } };
type SendOptions = { beforeEffect?: () => Promise<void> };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

class ProviderError extends Error {
  constructor(readonly definitive: boolean) { super('The Telegram delay update was not accepted.'); }
}

function configuration(env: NodeJS.ProcessEnv): Omit<Config, 'chatId'> {
  if (env.AMBASSADORS_AUTH_MODE !== 'local' || env.AMBASSADORS_LOCAL_DEMO !== 'true'
    || env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true' || env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED !== 'true') {
    throw new AppError('NOT_CONFIGURED', 'The local shipment-delay transport is disabled.');
  }
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token)) throw new AppError('NOT_CONFIGURED', 'The local Telegram bot is not configured.');
  return { token, botDigest: hash(token) };
}

function createApi(fetchImpl: typeof fetch) {
  return { async sendMessage(config: Config, text: string): Promise<{ messageId: string }> {
    let response: Response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${config.token}/sendMessage`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: config.chatId, text }), signal: AbortSignal.timeout(10000) });
    } catch { throw new ProviderError(false); }
    let body: unknown;
    try { body = await response.json(); } catch { throw new ProviderError(false); }
    const result = z.object({ ok: z.boolean(), error_code: z.number().int().optional(), result: z.unknown().optional() }).safeParse(body);
    if (!response.ok || !result.success || !result.data.ok) {
      const code = result.success ? result.data.error_code ?? response.status : response.status;
      throw new ProviderError(code >= 400 && code < 500 && code !== 408);
    }
    const message = z.object({ message_id: z.number().int().positive().safe(),
      chat: z.object({ id: z.union([z.number().int().positive().safe(), z.string().regex(/^[1-9][0-9]{0,19}$/)]) }) }).safeParse(result.data.result);
    if (!message.success || String(message.data.chat.id) !== config.chatId) throw new ProviderError(false);
    return { messageId: String(message.data.message_id) };
  } };
}

export function createShipmentDelayTelegramService(options: Dependencies = {}) {
  const env = options.env ?? (() => process.env);
  const resolve = options.resolveContact ?? resolveTelegramContact;
  const store = options.store ?? { reserve: input => rpc('ambassadors_local_shipment_delay_delivery_reserve', input),
    settle: input => rpc('ambassadors_local_shipment_delay_delivery_settle', input) } satisfies Store;
  const api = options.api ?? createApi(options.fetchImpl ?? fetch);

  async function send(raw: ShipmentDelayNotificationInput, hooks: SendOptions = {}): Promise<ShipmentDelayNotificationResult> {
    const input = inputSchema.parse(raw);
    const loaded = configuration(env());
    const expected = { contactId: input.contactId, revision: input.contactRevision };
    const matches = (contact: Contact | null): contact is Contact => Boolean(contact && contact.id === input.contactId
      && contact.revision === input.contactRevision && contact.purpose === input.contactPurpose
      && contact.botDigest === loaded.botDigest && /^[1-9][0-9]{0,19}$/.test(contact.chatId));
    const contact = await resolve(input.customerId, 'transactional', expected);
    if (!matches(contact)) throw new AppError('CONSENT_REQUIRED', 'The shipment-delay contact is no longer current.');
    const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    const text = `Hi ${clean(input.customerFirstName)} — your ${clean(input.originalProductName)} shipment has been reported as delayed. We’re sorry for the delay.`;
    const binding = { p_job: input.jobId, p_owner: input.owner, p_fence: input.fence, p_case: input.caseId,
      p_report_version: input.reportVersion, p_org: 'northline', p_actor: input.customerId,
      p_key: `job-${input.jobId}-shipment-delay`, p_fingerprint: hash(JSON.stringify([input.jobId, input.caseId, input.reportVersion,
        input.customerId, input.contactId, input.contactRevision, input.contactPurpose, loaded.botDigest, hash(contact.chatId), text])),
      p_chat_hash: hash(contact.chatId), p_bot_digest: loaded.botDigest, p_contact_id: input.contactId,
      p_contact_revision: input.contactRevision, p_contact_purpose: input.contactPurpose };
    function receipt(value: unknown) {
      const parsed = receiptSchema.safeParse(value);
      if (!parsed.success || parsed.data.jobId !== input.jobId || parsed.data.caseId !== input.caseId
        || parsed.data.reportVersion !== input.reportVersion || parsed.data.contactId !== input.contactId
        || parsed.data.contactRevision !== input.contactRevision || parsed.data.contactPurpose !== input.contactPurpose) {
        throw new AppError('INTERNAL_ERROR', 'The shipment-delay receipt could not be verified.');
      }
      return parsed.data;
    }
    const reserved = receipt(await store.reserve(binding));
    const outcome = (value: z.infer<typeof receiptSchema>): ShipmentDelayNotificationResult => ({ id: value.id,
      status: value.status === 'accepted' ? 'accepted' : value.status === 'failed' ? 'failed' : 'unknown' });
    if (reserved.status !== 'sending' || reserved.newlyReserved !== true) return outcome(reserved);
    const settle = async (status: 'accepted' | 'failed' | 'unknown', messageId: string | null, errorCode: string | null) => {
      const saved = receipt(await store.settle({ ...binding, p_status: status, p_message_id: messageId, p_error_code: errorCode }));
      if (saved.id !== reserved.id) throw new AppError('INTERNAL_ERROR', 'The shipment-delay settlement belongs to another reservation.');
      return outcome(saved);
    };
    try {
      await hooks.beforeEffect?.();
      const freshContact = await resolve(input.customerId, 'transactional', expected);
      if (!matches(freshContact) || freshContact.chatId !== contact.chatId) throw new AppError('CONSENT_REQUIRED', 'The shipment-delay contact changed before delivery.');
      if (configuration(env()).botDigest !== loaded.botDigest) throw new AppError('NOT_CONFIGURED', 'The Telegram bot changed before delivery.');
    } catch (error) {
      await settle('failed', null, error instanceof AppError && error.code === 'CONSENT_REQUIRED' ? 'CONTACT_CHANGED' : 'DELIVERY_NOT_STARTED');
      throw error;
    }
    let sent: { messageId: string };
    try { sent = await api.sendMessage({ ...loaded, chatId: contact.chatId }, text); }
    catch (error) {
      const failed = error instanceof ProviderError && error.definitive;
      return settle(failed ? 'failed' : 'unknown', null, failed ? 'TELEGRAM_PROVIDER_REJECTED' : 'TELEGRAM_PROVIDER_UNKNOWN');
    }
    if (!/^[1-9][0-9]{0,19}$/.test(sent.messageId)) return settle('unknown', null, 'TELEGRAM_PROVIDER_UNKNOWN');
    return settle('accepted', sent.messageId, null);
  }
  return { send };
}

const service = createShipmentDelayTelegramService();
export const sendShipmentDelayTelegram = (input: ShipmentDelayNotificationInput, options?: SendOptions) => service.send(input, options);
