import { z } from 'zod';
import { rpc } from '../db';
import { AppError } from '../errors';
import { createSmsWebhookRepository, type SmsDeliveryScope } from './repository';
import { createTaskNotificationHandler } from './customer-task';
import { officialTwilioSdk } from './official-sdk';
import { createTwilioProvider } from './twilio';
import { createTwilioWebhooks } from './webhooks';
import { httpsOrigin, type TwilioConfig } from './twilio';

const configSchema = z.object({
  accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/),
  authToken: z.string().min(1),
  messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/),
  callbackOrigin: z.string().url(),
}).strict();

export type SmsConfigurationState = 'disabled' | 'configuration_incomplete' | 'server_configured';

/** Pure server-environment status. It deliberately does not construct a provider or contact Twilio. */
export function getSmsConfigurationState(env: NodeJS.ProcessEnv = process.env): SmsConfigurationState {
  if (env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true') return 'disabled';
  const parsed = configSchema.safeParse({
    accountSid: env.TWILIO_ACCOUNT_SID,
    authToken: env.TWILIO_AUTH_TOKEN,
    messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
    callbackOrigin: env.AMBASSADORS_SMS_CALLBACK_ORIGIN,
  });
  if (!parsed.success) return 'configuration_incomplete';
  try { httpsOrigin(parsed.data.callbackOrigin); } catch { return 'configuration_incomplete'; }
  const inbound = (env.AMBASSADORS_SMS_INBOUND_NUMBERS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (!inbound.length || inbound.some(value => !/^\+[1-9][0-9]{7,14}$/.test(value))) return 'configuration_incomplete';
  return 'server_configured';
}

/** Returns only the configured provider scope for server-side consent fencing; no secret or provider call crosses this boundary. */
export function getSmsDeliveryScope(env: NodeJS.ProcessEnv = process.env): SmsDeliveryScope | null {
  if (getSmsConfigurationState(env) !== 'server_configured') return null;
  const parsed = z.object({
    accountSid: z.string().regex(/^AC[0-9a-fA-F]{32}$/),
    messagingServiceSid: z.string().regex(/^MG[0-9a-fA-F]{32}$/),
  }).strict().safeParse({ accountSid: env.TWILIO_ACCOUNT_SID, messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID });
  return parsed.success ? parsed.data : null;
}

function configured(): { config: TwilioConfig; inboundNumbers: string[] } | null {
  if (process.env.AMBASSADORS_SMS_NOTIFICATIONS_ENABLED !== 'true') return null;
  const parsed = configSchema.safeParse({
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID,
    callbackOrigin: process.env.AMBASSADORS_SMS_CALLBACK_ORIGIN,
  });
  if (!parsed.success) throw new AppError('NOT_CONFIGURED', 'Twilio SMS server configuration is incomplete.');
  const inbound = (process.env.AMBASSADORS_SMS_INBOUND_NUMBERS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (!inbound.length || inbound.some(value => !/^\+[1-9][0-9]{7,14}$/.test(value))) {
    throw new AppError('NOT_CONFIGURED', 'At least one approved Twilio inbound number is required.');
  }
  return { config: parsed.data, inboundNumbers: inbound };
}

/** Server-only settings accessor for the internal worker composition; callers must never serialize its provider credentials. */
export function getConfiguredSmsSettings(): { config: TwilioConfig; inboundNumbers: string[] } | null {
  return configured();
}

/** Returns an explicit server binding for the bounded pilot task-notification flow. Disabled or incomplete configuration never selects a provider. */
export function createConfiguredTaskNotificationHandler() {
  // The handler still needs to authenticate and attempt a read-only replay
  // when SMS is disabled or incomplete. Only a missing replay reaches this
  // unconfigured admission path.
  if (getSmsConfigurationState() !== 'server_configured') return createTaskNotificationHandler();
  const settings = configured();
  if (!settings) return createTaskNotificationHandler();
  const provider = createTwilioProvider({ enabled: true, config: settings.config, sdk: officialTwilioSdk });
  if (!provider) return createTaskNotificationHandler();
  return createTaskNotificationHandler({ provider, deliveryScope: { accountSid: settings.config.accountSid, messagingServiceSid: settings.config.messagingServiceSid }, appOrigin: settings.config.callbackOrigin });
}

export function createConfiguredTwilioWebhooks() {
  const settings = configured();
  if (!settings) return null;
  const store = createSmsWebhookRepository({ enabled: true, allowProduction: true, rpc, accountSid: settings.config.accountSid, messagingServiceSid: settings.config.messagingServiceSid });
  if (!store) return null;
  return createTwilioWebhooks({ enabled: true, runtime: 'production', config: settings.config, sdk: officialTwilioSdk, store, inboundNumbers: settings.inboundNumbers });
}

export function smsRouteError(error: unknown): Response {
  const code = error instanceof AppError ? error.code : 'INTERNAL_ERROR';
  const status = code === 'UNAUTHORIZED' ? 403 : code === 'INVALID_INPUT' ? 400 : code === 'CONFLICT' ? 409 : 503;
  return new Response(JSON.stringify({ ok: false, error: { code, message: code === 'INTERNAL_ERROR' ? 'The SMS provider callback could not be processed.' : error instanceof AppError ? error.message : 'The SMS provider callback is unavailable.' } }), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
