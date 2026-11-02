import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { TelegramContact, TelegramConnectionWorkspace, TelegramLinkIssue } from '../../contracts';
import type { Principal } from '../auth';
import { rpc, ORG_ID } from '../db';
import { AppError } from '../errors';
import { hostedTelegramConfiguration } from './hosted-telegram-config';

export const TELEGRAM_BROWSER_COOKIE = 'ambassadors_telegram_browser';
const opaque = /^[A-Za-z0-9_-]{43}$/;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const purpose = z.enum(['transactional', 'transactional_and_proactive']);
const key = z.string().trim().min(8).max(160);
const customerId = z.string().min(1).max(128);
export const telegramIssueInput = z.object({ customerId, purpose, expectedContactRevision: z.number().int().positive().nullable(), idempotencyKey: key }).strict();
export const telegramConfirmInput = telegramIssueInput.omit({ purpose: true });
export const telegramRevokeInput = z.object({ customerId, expectedRevision: z.number().int().positive(), idempotencyKey: key }).strict();
export const telegramPurposeInput = telegramRevokeInput.extend({ purpose }).strict();

function local(): void {
  if (process.env.AMBASSADORS_AUTH_MODE === 'supabase') { hostedTelegramConfiguration(); return; }
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true') throw new AppError('NOT_CONFIGURED', 'Telegram connections are available only in the local workspace.');
}
export function assertTelegramCustomer(principal: Principal, expectedCustomerId: string): string {
  local();
  if (principal.role !== 'customer' || !principal.customerId || principal.customerId !== expectedCustomerId || principal.actorId !== principal.customerId || principal.orgId !== ORG_ID) {
    throw new AppError('UNAUTHORIZED', 'The connection must belong to the displayed storefront customer.');
  }
  return principal.customerId;
}
function browser(request: Request): string | null {
  const values = (request.headers.get('cookie') ?? '').split(';').map(item => item.trim()).filter(item => item.startsWith(`${TELEGRAM_BROWSER_COOKIE}=`));
  if (values.length !== 1) return null;
  const token = values[0]!.slice(TELEGRAM_BROWSER_COOKIE.length + 1);
  return opaque.test(token) ? token : null;
}
export function telegramBrowserCookie(request: Request): { digest: string; setCookie?: string } {
  const current = browser(request);
  const token = current ?? randomBytes(32).toString('base64url');
  const hosted = process.env.AMBASSADORS_AUTH_MODE === 'supabase';
  return { digest: hash(token), ...(!current ? { setCookie: `${TELEGRAM_BROWSER_COOKIE}=${token}; Path=${hosted ? '/api/v1/portal/telegram' : '/api/portal/telegram'}; HttpOnly; SameSite=Strict; Max-Age=2592000${hosted ? '; Secure' : ''}` } : {}) };
}
function browserDigest(request: Request, required = false): string | null {
  const token = browser(request);
  if (required && !token) throw new AppError('UNAUTHORIZED', 'Return to the browser that started this Telegram connection.');
  return token ? hash(token) : null;
}
export function telegramBotDigest(): string {
  local();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new AppError('NOT_CONFIGURED', 'The Telegram bot is not configured.');
  return hash(token);
}
export function getTelegramConnections(request: Request, principal: Principal, expectedCustomerId: string): Promise<TelegramConnectionWorkspace> {
  const actor = assertTelegramCustomer(principal, expectedCustomerId);
  return rpc('ambassadors_local_telegram_contact_workspace', { p_org: ORG_ID, p_actor: actor, p_browser_hash: browserDigest(request) });
}
export async function issueTelegramLink(principal: Principal, input: z.infer<typeof telegramIssueInput>, binding: { digest: string }): Promise<TelegramLinkIssue> {
  const actor = assertTelegramCustomer(principal, input.customerId);
  const username = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '');
  if (!username || !/^[A-Za-z0-9_]{5,32}$/.test(username)) throw new AppError('NOT_CONFIGURED', 'The Telegram bot username is not configured.');
  const challenge = randomBytes(32).toString('base64url');
  const metadata = await rpc<Omit<TelegramLinkIssue, 'deepLink'>>('ambassadors_local_telegram_link_issue', { p_org: ORG_ID, p_actor: actor,
    p_bot_digest: telegramBotDigest(), p_browser_hash: binding.digest, p_challenge_hash: hash(challenge), p_purpose: input.purpose,
    p_expected_revision: input.expectedContactRevision, p_key: input.idempotencyKey });
  return { ...metadata, deepLink: `https://t.me/${username}?start=${challenge}` };
}
export function confirmTelegramLink(request: Request, principal: Principal, id: string, input: z.infer<typeof telegramConfirmInput>): Promise<TelegramConnectionWorkspace> {
  const actor = assertTelegramCustomer(principal, input.customerId);
  return rpc('ambassadors_local_telegram_link_confirm', { p_org: ORG_ID, p_actor: actor, p_id: z.uuid().parse(id),
    p_browser_hash: browserDigest(request, true), p_expected_revision: input.expectedContactRevision, p_key: input.idempotencyKey });
}
export function changeTelegramContact(request: Request, principal: Principal, id: string, action: 'revoke' | 'purpose', input: z.infer<typeof telegramRevokeInput> & { purpose?: z.infer<typeof purpose> }): Promise<TelegramConnectionWorkspace> {
  const actor = assertTelegramCustomer(principal, input.customerId);
  return rpc('ambassadors_local_telegram_contact_change', { p_org: ORG_ID, p_actor: actor, p_id: z.uuid().parse(id), p_action: action,
    p_purpose: input.purpose ?? null, p_expected_revision: input.expectedRevision, p_key: input.idempotencyKey, p_browser_hash: browserDigest(request) });
}

/** Internal transport-only destination; never return this object from a browser route. */
export type ResolvedTelegramContact = TelegramContact & { customerId: string; botDigest: string; chatId: string };
export async function resolveTelegramContact(customer: string, intent: 'transactional' | 'proactive', expected?: { contactId: string; revision: number }): Promise<ResolvedTelegramContact | null> {
  const contact = await rpc<ResolvedTelegramContact | null>('ambassadors_local_telegram_contact_resolve', { p_org: ORG_ID, p_customer: customer, p_bot_digest: telegramBotDigest(), p_purpose: intent,
    p_contact_id: expected?.contactId ?? null, p_revision: expected?.revision ?? null });
  if (process.env.AMBASSADORS_AUTH_MODE === 'supabase' && contact && (contact.mode !== 'customer_linked' || !contact.verifiedAt)) return null;
  return contact;
}
export async function verifyTelegramLinkProof(input: { botDigest: string; challenge: string; chatId: string; senderId: string; isPrivate: boolean }): Promise<{ verified: boolean }> {
  local();
  if (!opaque.test(input.challenge) || !/^[a-f0-9]{64}$/.test(input.botDigest) || !input.isPrivate || input.chatId !== input.senderId || !/^[1-9][0-9]{0,19}$/.test(input.chatId)) return { verified: false };
  return rpc('ambassadors_local_telegram_link_proof', { p_bot_digest: input.botDigest, p_challenge_hash: hash(input.challenge), p_chat_id: input.chatId, p_sender_id: input.senderId, p_private: true });
}
