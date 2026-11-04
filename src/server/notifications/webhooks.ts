import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors';
import { readBodyText } from '../http';
import type { SmsWebhookStore } from './contracts';
import { httpsOrigin, messageSid, phone, twilioStatus, validateTwilioConfig, type TwilioConfig, type TwilioSdk } from './twilio';

/** Unregistered test-only handlers. SDK signature verification is mandatory; there is no permissive fallback. */
export function createTwilioWebhooks(options: { enabled?: boolean; runtime?: 'test' | 'production'; config: TwilioConfig; sdk: TwilioSdk;
  inboundNumbers: string[]; store: SmsWebhookStore }) {
  if (options.enabled !== true || (options.runtime === 'production' ? process.env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true' : process.env.NODE_ENV !== 'test')) return null;
  const config = validateTwilioConfig(options.config); const origin = httpsOrigin(config.callbackOrigin);
  const inboundNumbers = z.array(phone).min(1).max(5).parse(options.inboundNumbers);
  async function verified(request: Request, kind: 'status' | 'inbound') {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== `/api/v1/notifications/twilio/${kind}`
      || request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      throw new AppError('INVALID_INPUT', 'An encoded Twilio POST is required.');
    }
    const params = new URLSearchParams(await readBodyText(request)); const fields: Record<string, string> = Object.create(null);
    if ([...params].length > 64) throw new AppError('INVALID_INPUT', 'Webhook parameter limit exceeded.');
    for (const [key, value] of params) {
      if (Object.hasOwn(fields, key)) throw new AppError('INVALID_INPUT', 'Duplicate webhook parameters are unsupported.');
      fields[key] = value;
    }
    const signature = request.headers.get('x-twilio-signature'); let valid = false;
    // Use the configured exact public URL, never Host/X-Forwarded-*; pass ALL parameters before filtering.
    try { valid = Boolean(signature && options.sdk.validateRequest(config.authToken, signature, origin + url.pathname + url.search, fields)); }
    catch { valid = false; }
    if (!valid || fields.AccountSid !== config.accountSid
      || (fields.MessagingServiceSid !== undefined && fields.MessagingServiceSid !== config.messagingServiceSid)) {
      throw new AppError('UNAUTHORIZED', 'The Twilio webhook could not be verified.');
    }
    return { url, fields };
  }
  return {
    async status(request: Request): Promise<Response> {
      const { url, fields } = await verified(request, 'status');
      const entries = [...url.searchParams];
      if (entries.length !== 2 || url.searchParams.getAll('notificationId').length !== 1 || url.searchParams.getAll('attemptId').length !== 1) {
        throw new AppError('INVALID_INPUT', 'A bound notification attempt is required.');
      }
      const parsed = z.object({ notificationId: z.uuid(), attemptId: z.uuid(), messageSid, status: twilioStatus,
        errorCode: z.string().regex(/^[0-9]{1,8}$/).nullable() }).safeParse({
        notificationId: url.searchParams.get('notificationId'), attemptId: url.searchParams.get('attemptId'),
        messageSid: fields.MessageSid, status: fields.MessageStatus, errorCode: fields.ErrorCode || null,
      });
      if (!parsed.success) throw new AppError('INVALID_INPUT', 'Unsupported SMS delivery callback.');
      const event = { orgId: 'northline' as const, accountSid: config.accountSid, ...parsed.data };
      const fingerprint = createHash('sha256').update(JSON.stringify(event)).digest('hex');
      await options.store.applyStatus({ ...event, fingerprint });
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    },
    async inbound(request: Request): Promise<Response> {
      const { url, fields } = await verified(request, 'inbound');
      if (url.search || fields.MessagingServiceSid !== config.messagingServiceSid || !phone.safeParse(fields.From).success || !inboundNumbers.includes(fields.To)
        || !messageSid.safeParse(fields.MessageSid).success) throw new AppError('UNAUTHORIZED', 'The inbound SMS is outside the approved sender scope.');
      const keyword = (fields.Body ?? '').trim().toUpperCase();
      if (fields.OptOutType === 'STOP' || ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'].includes(keyword)) {
        await options.store.suppressContact({ orgId: 'northline', accountSid: config.accountSid, messagingServiceSid: config.messagingServiceSid,
          from: fields.From, inboundSid: fields.MessageSid });
      }
      // Twilio handles Advanced Opt-Out replies. START/HELP or ordinary text never grant app authority or trigger a send.
      return new Response('<Response/>', { status: 200, headers: { 'Content-Type': 'text/xml', 'Cache-Control': 'no-store' } });
    },
  };
}
