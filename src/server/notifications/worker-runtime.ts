import { timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors';
import { rpc } from '../db';
import { createSmsWorker } from './worker';
import { createSmsWorkerRepository } from './worker-repository';
import { getConfiguredSmsSettings } from './runtime';
import { officialTwilioSdk } from './official-sdk';
import { createTwilioProvider } from './twilio';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const loopbackForwarders = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function reject(message: string): never { throw new AppError('UNAUTHORIZED', message); }

/** Distinct local-only credential/origin guard for the SMS worker; no browser principal is accepted. */
export function assertSmsWorkerRequest(request: Request): void {
  const configuredOrigin = process.env.AMBASSADORS_APP_ORIGIN;
  const url = new URL(request.url);
  const actualHost = request.headers.get('host') || url.host;
  const requestOrigin = `${url.protocol}//${actualHost}`;
  let expected: URL;
  try { expected = new URL(configuredOrigin || ''); }
  catch { reject('The local SMS worker origin is not configured.'); }

  if (request.method !== 'POST' || expected.protocol !== 'http:' || expected.username || expected.password
    || expected.pathname !== '/' || expected.search || expected.hash || !loopbackHosts.has(expected.hostname)
    || requestOrigin !== configuredOrigin || !loopbackHosts.has(url.hostname)) {
    reject('The local SMS worker request must use the configured loopback origin.');
  }
  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedFor = request.headers.get('x-forwarded-for');
  const forwardedProto = request.headers.get('x-forwarded-proto');
  const suppliedOrigin = request.headers.get('origin');
  if ((forwardedHost !== null && forwardedHost !== actualHost)
    || (forwardedFor !== null && !loopbackForwarders.has(forwardedFor))
    || (forwardedProto !== null && forwardedProto !== 'http')
    || (suppliedOrigin !== null && suppliedOrigin !== configuredOrigin)
    || request.headers.has('cookie')) {
    reject('The local SMS worker forwarding headers are not trusted.');
  }

  const expectedToken = process.env.AMBASSADORS_SMS_WORKER_TOKEN;
  const authorization = request.headers.get('authorization');
  const suppliedToken = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined;
  const tokenMatches = Boolean(expectedToken && suppliedToken
    && Buffer.byteLength(expectedToken) === Buffer.byteLength(suppliedToken)
    && timingSafeEqual(Buffer.from(expectedToken), Buffer.from(suppliedToken)));
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !tokenMatches) {
    reject('The local SMS worker credential is required.');
  }
}

/** Production composition is official-Twilio-only and exists only for complete explicit configuration. */
export function createConfiguredSmsWorker() {
  const settings = getConfiguredSmsSettings();
  if (!settings) return null;
  const provider = createTwilioProvider({ enabled: true, config: settings.config, sdk: officialTwilioSdk });
  if (!provider) return null;
  const store = createSmsWorkerRepository({ enabled: true, rpc, deliveryScope: {
    accountSid: settings.config.accountSid,
    messagingServiceSid: settings.config.messagingServiceSid,
  } });
  if (!store) return null;
  return createSmsWorker({ store, provider, now: Date.now, appOrigin: settings.config.callbackOrigin });
}
