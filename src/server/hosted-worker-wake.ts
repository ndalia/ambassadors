import { getHostedAppOrigin } from './hosted-auth';
import { assertHostedRuntimeReady, hostedPilotEnabled } from './runtime';
import { rpc } from './db';
import { AppError } from './errors';
import { readBodyText } from './http';

/** Null selects manual authentication; false is an already consumed or inapplicable wake. */
export async function consumeHostedWorkerWake(request: Request, queue: 'relationship' | 'telegram' | 'sms'): Promise<boolean | null> {
  const id = request.headers.get('x-ambassadors-wake-id');
  const token = request.headers.get('x-ambassadors-wake-token');
  if (id === null && token === null) return null;
  const url = new URL(request.url); const origin = 'https://ambassadors-mvp.vercel.app';
  const path = queue === 'relationship' ? '/api/internal/relationship-agent/run' : queue === 'telegram' ? '/api/internal/telegram/run' : '/api/internal/sms/run';
  const enabled = queue === 'relationship' ? process.env.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED
    : queue === 'telegram' ? process.env.AMBASSADORS_HOSTED_TELEGRAM_ENABLED : process.env.AMBASSADORS_HOSTED_SMS_ENABLED;
  if (!hostedPilotEnabled() || getHostedAppOrigin() !== origin || enabled !== 'true' || request.method !== 'GET'
    || url.origin !== origin || url.pathname !== path || url.search || (request.headers.get('host') || url.host) !== new URL(origin).host
    || request.headers.has('authorization') || request.headers.has('cookie') || request.headers.has('origin')
    || (request.headers.has('x-forwarded-host') && request.headers.get('x-forwarded-host') !== new URL(origin).host)
    || (request.headers.has('x-forwarded-proto') && request.headers.get('x-forwarded-proto') !== 'https')
    || !id || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)
    || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new AppError('UNAUTHORIZED', 'The fixed scheduled worker wake is invalid.');
  }
  if (request.body !== null) await readBodyText(request, 0);
  await assertHostedRuntimeReady();
  const consumed = await rpc<unknown>('ambassadors_hosted_http_scheduler_consume', { p_queue: queue, p_dispatch: id, p_token: token });
  if (typeof consumed !== 'boolean') throw new AppError('INTERNAL_ERROR', 'The scheduled worker wake could not be verified.');
  return consumed;
}
