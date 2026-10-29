import { timingSafeEqual } from 'node:crypto';
import { handle } from '../../../../../server/http';
import { AppError } from '../../../../../server/errors';
import { pollLocalTelegramCallbacks } from '../../../../../server/notifications/local-outreach-telegram';

export const POST = (request: Request) => handle(request, async () => {
  const url = new URL(request.url);
  const expected = process.env.AMBASSADORS_TELEGRAM_WORKER_TOKEN;
  const supplied = request.headers.get('authorization')?.replace(/^Bearer /, '');
  const actualHost = request.headers.get('host') || url.host;
  const requestOrigin = `${url.protocol}//${actualHost}`;
  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true'
    || process.env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true'
    || requestOrigin !== process.env.AMBASSADORS_APP_ORIGIN || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || (forwardedHost && forwardedHost !== actualHost)
    || (forwardedFor && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(forwardedFor))
    || !expected || !supplied || Buffer.byteLength(expected) !== Buffer.byteLength(supplied)
    || !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) {
    throw new AppError('UNAUTHORIZED', 'The local Telegram worker credential is required.');
  }
  return pollLocalTelegramCallbacks();
}, { public: true });
