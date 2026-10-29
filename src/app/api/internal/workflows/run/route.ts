import { timingSafeEqual } from 'node:crypto';
import { handle } from '../../../../../server/http';
import { AppError } from '../../../../../server/errors';
import { processNextOperatorReply } from '../../../../../server/notifications/operator-reply-telegram';
import { processNextWorkflowJob } from '../../../../../server/workflow-jobs';
import { processNextTelegramFeedbackRefresh } from '../../../../../server/agents/telegram-feedback-refresh';
import { processNextMerchantOrderNotification } from '../../../../../server/agents/merchant-order-notifications';
import { processNextCustomerExperience } from '../../../../../server/customer-experiences';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const loopbackForwarders = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function reject(message: string): never {
  throw new AppError('UNAUTHORIZED', message);
}

function assertWorkerRequest(request: Request): void {
  const configuredOrigin = process.env.AMBASSADORS_APP_ORIGIN;
  const url = new URL(request.url);
  const actualHost = request.headers.get('host') || url.host;
  const requestOrigin = `${url.protocol}//${actualHost}`;

  let expected: URL;
  try { expected = new URL(configuredOrigin || ''); }
  catch { reject('The local workflow worker origin is not configured.'); }
  if (expected.protocol !== 'http:' || expected.username || expected.password || expected.pathname !== '/'
    || expected.search || expected.hash || !loopbackHosts.has(expected.hostname)
    || requestOrigin !== configuredOrigin || !loopbackHosts.has(url.hostname)) {
    reject('The local workflow worker request must use the configured loopback origin.');
  }

  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedFor = request.headers.get('x-forwarded-for');
  const suppliedOrigin = request.headers.get('origin');
  if ((forwardedHost !== null && forwardedHost !== actualHost)
    || (forwardedFor !== null && !loopbackForwarders.has(forwardedFor))
    || (suppliedOrigin !== null && suppliedOrigin !== configuredOrigin)) {
    reject('The local workflow worker forwarding headers are not trusted.');
  }

  const expectedToken = process.env.AMBASSADORS_WORKFLOW_WORKER_TOKEN;
  const authorization = request.headers.get('authorization');
  const suppliedToken = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined;
  const tokenMatches = Boolean(expectedToken && suppliedToken
    && Buffer.byteLength(expectedToken) === Buffer.byteLength(suppliedToken)
    && timingSafeEqual(Buffer.from(expectedToken), Buffer.from(suppliedToken)));
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true'
    || process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED !== 'true' || !tokenMatches) {
    reject('The local workflow worker credential is required.');
  }
}

export const POST = (request: Request) => handle(request, async () => {
  assertWorkerRequest(request);
  const query = new URL(request.url).searchParams;
  if (!query.size) return processNextWorkflowJob(request);
  if (query.size !== 1 || query.getAll('queue').length !== 1 || !['customer_reply', 'recommendation_refresh', 'merchant_order', 'manual_experience'].includes(query.get('queue') ?? '')) throw new AppError('INVALID_INPUT', 'The worker queue selector is invalid.');
  if (query.get('queue') === 'customer_reply') return processNextOperatorReply();
  if (query.get('queue') === 'manual_experience') return processNextCustomerExperience();
  return query.get('queue') === 'recommendation_refresh' ? processNextTelegramFeedbackRefresh() : processNextMerchantOrderNotification();
}, { public: true });
