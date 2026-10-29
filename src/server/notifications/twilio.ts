import { z } from 'zod';
import { AppError } from '../errors';

export const phone = z.string().regex(/^\+[1-9][0-9]{7,14}$/);
export const messageSid = z.string().regex(/^SM[a-fA-F0-9]{32}$/);
export const twilioStatus = z.enum(['accepted', 'queued', 'sending', 'sent', 'delivered', 'undelivered', 'failed', 'canceled']);
export type TwilioStatus = z.infer<typeof twilioStatus>;
const configSchema = z.object({ accountSid: z.string().regex(/^AC[a-fA-F0-9]{32}$/), authToken: z.string().min(1),
  messagingServiceSid: z.string().regex(/^MG[a-fA-F0-9]{32}$/), callbackOrigin: z.string().url() }).strict();
export type TwilioConfig = z.infer<typeof configSchema>;
export const validateTwilioConfig = (value: unknown): TwilioConfig => configSchema.parse(value);
export type ProviderResult = { kind: 'accepted'; sid: string; status: TwilioStatus }
  | { kind: 'retry_safe'; code: 'TWILIO_20429' }
  | { kind: 'rejected'; code: string; optedOut: boolean }
  | { kind: 'unknown'; code: 'PROVIDER_RESULT_UNKNOWN' };
export type TwilioSdk = {
  /** Supply the official twilio-node export. No SDK/dependency/credential default is selected. */
  createClient(accountSid: string, authToken: string, options: { autoRetry: false; maxRetries: 0; timeout: number }): {
    api: { v2010: { accounts(accountSid: string): { fetch(): Promise<unknown> } } };
    messages: { create(input: { to: string; body: string; messagingServiceSid: string; statusCallback: string; validityPeriod: number }): Promise<unknown> };
  };
  validateRequest(authToken: string, signature: string, exactPublicUrl: string, allFormParameters: Record<string, string>): boolean;
};

export function httpsOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || url.hostname.includes('_')) throw new AppError('NOT_CONFIGURED', 'A fixed HTTPS origin is required.');
  return url.origin;
}

/** Explicit test-only SDK binding. No environment reads or network call at construction. */
export function createTwilioProvider(options: { enabled?: boolean; config: TwilioConfig; sdk: TwilioSdk }) {
  if (options.enabled !== true || (process.env.NODE_ENV !== 'test' && process.env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true')) return null;
  const config = validateTwilioConfig(options.config); const origin = httpsOrigin(config.callbackOrigin);
  const client = options.sdk.createClient(config.accountSid, config.authToken, { autoRetry: false, maxRetries: 0, timeout: 10_000 });
  async function assertCustomSmsCapability(): Promise<void> {
    const accountSchema = z.object({ sid: z.string().regex(/^AC[a-fA-F0-9]{32}$/), ownerAccountSid: z.string().regex(/^AC[a-fA-F0-9]{32}$/),
      type: z.enum(['Trial', 'Full']), status: z.enum(['active', 'suspended', 'closed']) });
    async function fullAccount(sid: string) {
      let value: unknown;
      try { value = await client.api.v2010.accounts(sid).fetch(); }
      catch { throw new AppError('NOT_CONFIGURED', 'Custom-link SMS account capability could not be verified.'); }
      // Account resources can include secrets. Read only these four metadata fields; never log/store the resource.
      const parsed = accountSchema.safeParse(value);
      if (!parsed.success || parsed.data.sid !== sid || parsed.data.type !== 'Full' || parsed.data.status !== 'active') {
        throw new AppError('NOT_CONFIGURED', 'The personalized SMS demo requires a verified active non-trial account.', { reason: 'CUSTOM_LINK_SMS_UNAVAILABLE' });
      }
      return parsed.data;
    }
    const account = await fullAccount(config.accountSid);
    if (account.ownerAccountSid !== account.sid) {
      const parent = await fullAccount(account.ownerAccountSid);
      if (parent.ownerAccountSid !== parent.sid) throw new AppError('NOT_CONFIGURED', 'Custom-link SMS parent-account capability is unresolved.');
    }
  }
  return {
    assertCustomSmsCapability,
    async send(input: { to: string; body: string; notificationId: string; attemptId: string; validitySeconds: number }): Promise<ProviderResult> {
      const parsed = z.object({ to: phone, body: z.string().min(1).max(480), notificationId: z.uuid(), attemptId: z.uuid(),
        validitySeconds: z.number().int().min(6).max(300) }).strict().parse(input);
      await assertCustomSmsCapability(); // Trial templates cannot satisfy this custom body/link flow. No cached/caller-declared account tier.
      const callback = new URL('/api/v1/notifications/twilio/status', origin);
      callback.searchParams.set('notificationId', parsed.notificationId); callback.searchParams.set('attemptId', parsed.attemptId);
      let value: unknown;
      try {
        value = await client.messages.create({ to: parsed.to, body: parsed.body, messagingServiceSid: config.messagingServiceSid,
          statusCallback: callback.href, validityPeriod: parsed.validitySeconds });
      } catch (error) {
        const source = error && typeof error === 'object' ? error as Record<string, unknown> : {};
        if (source.status === 429 && source.code === 20429) return { kind: 'retry_safe', code: 'TWILIO_20429' };
        if (typeof source.status === 'number' && source.status >= 400 && source.status < 500 && source.status !== 408
          && typeof source.code === 'number' && Number.isSafeInteger(source.code) && source.code > 0) {
          return { kind: 'rejected', code: `TWILIO_${source.code}`, optedOut: source.code === 21610 };
        }
        return { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' };
      }
      const response = z.object({ sid: messageSid, accountSid: z.literal(config.accountSid), status: twilioStatus }).safeParse(value);
      return response.success ? { kind: 'accepted', sid: response.data.sid, status: response.data.status }
        : { kind: 'unknown', code: 'PROVIDER_RESULT_UNKNOWN' };
    },
  };
}

const order: Record<string, number> = { accepted: 0, queued: 1, sending: 2, sent: 3 };
const terminal = new Set<TwilioStatus>(['delivered', 'undelivered', 'failed', 'canceled']);
export function reduceTwilioStatus(current: TwilioStatus, incoming: TwilioStatus): { status: TwilioStatus; decision: 'apply' | 'ignore' | 'conflict' } {
  if (current === incoming) return { status: current, decision: 'ignore' };
  if (terminal.has(current)) return { status: current, decision: terminal.has(incoming) ? 'conflict' : 'ignore' };
  return terminal.has(incoming) || order[incoming] > order[current]
    ? { status: incoming, decision: 'apply' } : { status: current, decision: 'ignore' };
}
