import { createHash, timingSafeEqual } from 'node:crypto';
import { hostedPilotEnabled } from '../runtime';
import { getHostedAppOrigin } from '../hosted-auth';
import { AppError } from '../errors';

const secret = (value: string | undefined): value is string => Boolean(value && /^[A-Za-z0-9_-]{32,256}$/.test(value));
export function hostedTelegramConfiguration() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const username = process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '');
  const botId = token?.split(':')[0];
  const webhookSecret = process.env.AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET;
  const workerToken = process.env.AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN;
  if (!hostedPilotEnabled() || process.env.AMBASSADORS_HOSTED_TELEGRAM_ENABLED !== 'true'
    || !token || !/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token)
    || !username || !/^[A-Za-z0-9_]{5,32}$/.test(username)
    || !botId || !/^[1-9][0-9]{4,19}$/.test(botId) || token.split(':')[0] !== botId
    || !secret(webhookSecret) || !secret(workerToken) || webhookSecret === workerToken
    || [workerToken, webhookSecret].some(value => value === process.env.CRON_SECRET || value === process.env.AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN)) {
    throw new AppError('NOT_CONFIGURED', 'The hosted Telegram channel is not ready.');
  }
  const origin = getHostedAppOrigin();
  if (!origin.startsWith('https://')) throw new AppError('NOT_CONFIGURED', 'Hosted Telegram requires the configured HTTPS origin.');
  return { token, username, botId, webhookSecret, workerToken, origin, botDigest: createHash('sha256').update(token).digest('hex') };
}

export function assertHostedTelegramRequest(request: Request, kind: 'webhook' | 'worker') {
  const config = hostedTelegramConfiguration(); const url = new URL(request.url); const expected = new URL(config.origin);
  const host = request.headers.get('host') ?? url.host;
  const authorization = request.headers.get('authorization');
  const supplied = kind === 'webhook' ? request.headers.get('x-telegram-bot-api-secret-token') : authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;
  const credential = kind === 'webhook' ? config.webhookSecret : config.workerToken;
  const matches = Boolean(supplied && Buffer.byteLength(supplied) === Buffer.byteLength(credential) && timingSafeEqual(Buffer.from(supplied), Buffer.from(credential)));
  if (!matches || url.origin !== config.origin || host !== expected.host || url.search || url.pathname !== (kind === 'webhook' ? '/api/telegram/webhook' : '/api/internal/telegram/run')
    || request.headers.has('cookie') || request.headers.has('origin')
    || (request.headers.has('x-forwarded-host') && request.headers.get('x-forwarded-host') !== expected.host)
    || (request.headers.has('x-forwarded-proto') && request.headers.get('x-forwarded-proto') !== 'https')
    || request.method !== (kind === 'webhook' ? 'POST' : 'GET')) {
    throw new AppError('UNAUTHORIZED', 'The scoped Telegram transport credential and origin are required.');
  }
  return config;
}
