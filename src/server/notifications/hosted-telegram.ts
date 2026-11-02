import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CustomerExperience, CustomerExperienceList } from '../../contracts';
import type { Principal } from '../auth';
import { rpc } from '../db';
import { AppError } from '../errors';
import { readBodyText } from '../http';
import { getCustomerContext } from '../agents/customer-context';
import { intakeCustomerReply } from '../agents/customer-replies';
import { productVisuals } from '../../fixtures/product-visuals';
import { verifyTelegramLinkProof } from './telegram-contacts';
import { hostedTelegramConfiguration, assertHostedTelegramRequest } from './hosted-telegram-config';
import { assertHostedRuntimeReady } from '../runtime';
import { consumeHostedWorkerWake } from '../hosted-worker-wake';

const update = z.object({ update_id: z.number().int().nonnegative().safe() }).passthrough();
const message = z.object({ message_id: z.number().int().positive().safe(), text: z.string().max(4096),
  from: z.object({ id: z.number().int().positive().safe(), is_bot: z.literal(false) }).passthrough(),
  chat: z.object({ id: z.number().int().positive().safe(), type: z.literal('private') }).passthrough(),
  reply_to_message: z.object({ message_id: z.number().int().positive().safe(), from: z.object({ id: z.number().int().positive().safe(), is_bot: z.literal(true) }).passthrough() }).passthrough().optional(),
}).passthrough();
const payload = z.object({ method: z.enum(['sendMessage', 'sendPhoto']), text: z.string().min(1).max(4096), photo: z.string().optional(), url: z.string().url(), label: z.string().min(1).max(64) }).strict();
const claim = z.object({ id: z.uuid(), owner: z.uuid(), fence: z.number().int().positive(), customerId: z.string(), kind: z.enum(['experience', 'order']),
  contactId: z.uuid(), contactRevision: z.number().int().positive(), contactPurpose: z.enum(['transactional', 'transactional_and_proactive']),
  parts: z.array(z.object({ id: z.uuid(), ordinal: z.number().int().min(0).max(3), status: z.enum(['queued', 'sending', 'accepted', 'failed', 'unknown']), payload })).min(1).max(4) });

function staff(principal: Principal) {
  if (!principal || principal.orgId !== 'northline' || !['operator_demo', 'manager_demo'].includes(principal.actorId) || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A current staff session is required.');
}
export async function enqueueHostedTelegramExperience(principal: Principal, input: { customerId: string; idempotencyKey: string; expectedActorId: string }): Promise<CustomerExperience> {
  staff(principal);
  if (input.expectedActorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'The authenticated staff actor changed.');
  const replay = await rpc<CustomerExperience | null>('ambassadors_hosted_telegram_experience_replay', { p_org: 'northline', p_actor: principal.actorId, p_customer: input.customerId, p_key: input.idempotencyKey });
  if (replay) return replay;
  const config = hostedTelegramConfiguration();
  const revision = await rpc<string>('ambassadors_hosted_telegram_source', { p_org: 'northline', p_actor: principal.actorId, p_customer: input.customerId });
  const context = await getCustomerContext(principal, input.customerId);
  const candidates = context.recommendations.slice(0, 3); if (!candidates.length) throw new AppError('CONFLICT', 'No current eligible products are available.');
  const url = `${config.origin}/shop/${encodeURIComponent(input.customerId)}`;
  const parts: z.infer<typeof payload>[] = [{ method: 'sendMessage', text: `Hi ${context.customer.name.split(' ')[0]} — here is your personal ${context.customer.beauty ? 'Dew Edit' : 'Ambassadors'} edit, based on your saved preferences and current availability. Prices and eligibility are checked again at checkout. No purchase has been made.`, url, label: 'Open your private storefront' }];
  for (const { product, reason } of candidates) {
    const visual = productVisuals[product.id];
    const photo = visual?.imageUrl.startsWith('/ui/dew-edit/') ? `${config.origin}${visual.imageUrl}` : undefined;
    parts.push({ method: photo ? 'sendPhoto' : 'sendMessage', ...(photo ? { photo } : {}),
      text: `${product.name} — $${(product.priceCents / 100).toFixed(2)}\n${reason}\n\nReview your edit and approve any simulated purchase separately in Ambassadors.`.slice(0, photo ? 1024 : 4096), url, label: 'Review in your storefront' });
  }
  return rpc('ambassadors_hosted_telegram_experience_enqueue', { p_org: 'northline', p_actor: principal.actorId, p_customer: input.customerId, p_key: input.idempotencyKey,
    p_revision: revision, p_snapshot: { customerName: context.customer.name, products: candidates.map(item => item.product.id), parts }, p_bot_digest: config.botDigest });
}
export function listHostedTelegramExperiences(principal: Principal, customer?: string): Promise<CustomerExperienceList> {
  staff(principal); return rpc('ambassadors_hosted_telegram_experience_list', { p_org: 'northline', p_actor: principal.actorId, p_customer: customer ?? null });
}
export function getHostedTelegramExperience(principal: Principal, id: string): Promise<CustomerExperience> {
  staff(principal); return rpc('ambassadors_hosted_telegram_experience_get', { p_org: 'northline', p_actor: principal.actorId, p_id: id });
}
export async function ingestHostedTelegram(request: Request) {
  const config = assertHostedTelegramRequest(request, 'webhook');
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AppError('INVALID_INPUT', 'Use a JSON Telegram update.');
  let parsed: z.infer<typeof update>;
  try { parsed = update.parse(JSON.parse(await readBodyText(request, 32768))); }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError('INVALID_INPUT', 'The Telegram update is invalid.'); }
  return rpc('ambassadors_hosted_telegram_ingest', { p_bot_digest: config.botDigest, p_update_id: parsed.update_id, p_payload: parsed });
}

async function processInbox(config: ReturnType<typeof hostedTelegramConfiguration>) {
  const owner = randomUUID();
  const raw = await rpc<unknown>('ambassadors_hosted_telegram_inbox_claim', { p_bot_digest: config.botDigest, p_owner: owner });
  if (raw === null) return false;
  const work = z.object({ id: z.uuid(), owner: z.uuid(), fence: z.number().int().positive(), payload: update, updateId: z.number().int().nonnegative().safe(), botDigest: z.string() }).parse(raw);
  if (work.owner !== owner || work.botDigest !== config.botDigest || work.payload.update_id !== work.updateId) throw new AppError('INTERNAL_ERROR', 'The Telegram inbox binding is invalid.');
  const parsed = message.safeParse(work.payload.message); let result: Record<string, unknown> = { disposition: 'ignored', reason: 'UNSUPPORTED_UPDATE' };
  if (parsed.success && parsed.data.chat.id === parsed.data.from.id) {
    const item = parsed.data; const chatId = String(item.chat.id);
    const start = /^\/start(?:@[A-Za-z0-9_]{5,32})?\s+([A-Za-z0-9_-]{43})$/.exec(item.text);
    if (start) result = await verifyTelegramLinkProof({ botDigest: config.botDigest, challenge: start[1], chatId, senderId: chatId, isPrivate: true });
    else if (/^\/stop(?:@[A-Za-z0-9_]{5,32})?\s*$/.test(item.text)) result = await rpc('ambassadors_hosted_telegram_stop', { p_bot_digest: config.botDigest, p_chat: chatId, p_update_id: work.updateId });
    else if (item.reply_to_message && String(item.reply_to_message.from.id) === config.botId) {
      result = { ...await intakeCustomerReply({ botDigest: config.botDigest, updateId: work.updateId, chatId, senderId: chatId, messageId: String(item.message_id), replyMessageId: String(item.reply_to_message.message_id), replyFromBot: true, isPrivate: true, text: item.text }) };
    }
  }
  await rpc('ambassadors_hosted_telegram_inbox_finish', { p_id: work.id, p_owner: owner, p_fence: work.fence, p_result: result });
  return true;
}

export async function processHostedTelegram(request: Request, fetchImpl: typeof fetch = fetch) {
  const wake = await consumeHostedWorkerWake(request, 'telegram');
  if (wake === false) return { processed: false };
  const config = wake === true ? hostedTelegramConfiguration() : assertHostedTelegramRequest(request, 'worker');
  if (request.body !== null) await readBodyText(request, 0);
  await assertHostedRuntimeReady();
  const inbound = await processInbox(config);
  await rpc('ambassadors_hosted_telegram_receipts_enqueue', { p_bot_digest: config.botDigest, p_origin: config.origin });
  const owner = randomUUID(); const raw = await rpc<unknown>('ambassadors_hosted_telegram_outbox_claim', { p_bot_digest: config.botDigest, p_owner: owner });
  if (raw === null) return { processed: inbound };
  const work = claim.parse(raw); if (work.owner !== owner) throw new AppError('INTERNAL_ERROR', 'The Telegram delivery owner is invalid.');
  for (const part of work.parts) {
    if (part.status !== 'queued') continue;
    // Env, current source, consent, purpose and contact are checked again before each effect.
    if (hostedTelegramConfiguration().botDigest !== config.botDigest) throw new AppError('CONFLICT', 'The Telegram transport changed.');
    const start = z.object({ send: z.boolean(), chatId: z.string().regex(/^[1-9][0-9]{0,19}$/).optional(), payload: payload.optional() }).parse(await rpc('ambassadors_hosted_telegram_part_start', { p_id: work.id, p_owner: owner, p_fence: work.fence, p_part: part.id }));
    if (!start.send) break;
    const data = payload.parse(start.payload); const link = new URL(data.url);
    if (JSON.stringify(data) !== JSON.stringify(part.payload)) throw new AppError('INTERNAL_ERROR', 'The immutable Telegram part changed.');
    if (link.origin !== config.origin || link.pathname !== `/shop/${encodeURIComponent(work.customerId)}` || link.search || link.hash) throw new AppError('INTERNAL_ERROR', 'The saved storefront link is invalid.');
    if (data.method === 'sendPhoto' && (!data.photo || !Object.values(productVisuals).some(visual => visual.imageUrl.startsWith('/ui/dew-edit/') && data.photo === config.origin + visual.imageUrl))) throw new AppError('INTERNAL_ERROR', 'The saved product asset is invalid.');
    let status: 'accepted' | 'failed' | 'unknown' = 'unknown'; let messageId: string | null = null;
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${config.token}/${data.method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ chat_id: start.chatId, ...(data.method === 'sendPhoto' ? { photo: data.photo, caption: data.text } : { text: data.text }), reply_markup: { inline_keyboard: [[{ text: data.label, url: data.url }]] } }) });
      const reply: unknown = await response.json();
      const accepted = z.object({ ok: z.literal(true), result: z.object({ message_id: z.number().int().positive().safe(), chat: z.object({ id: z.union([z.number().int().safe(), z.string()]) }) }) }).safeParse(reply);
      if (response.ok && accepted.success && String(accepted.data.result.chat.id) === start.chatId) { status = 'accepted'; messageId = String(accepted.data.result.message_id); }
      else if (response.status >= 400 && response.status < 500 && response.status !== 408) status = 'failed';
    } catch { /* A lost response can have sent a message; it must never trigger an automatic resend. */ }
    await rpc('ambassadors_hosted_telegram_part_settle', { p_id: work.id, p_owner: owner, p_fence: work.fence, p_part: part.id, p_status: status, p_message_id: messageId, p_error: status === 'accepted' ? null : status === 'failed' ? 'PROVIDER_REJECTED' : 'PROVIDER_OUTCOME_UNKNOWN' });
    if (status !== 'accepted') break;
  }
  return { processed: true };
}
