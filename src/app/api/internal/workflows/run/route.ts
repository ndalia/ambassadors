import { assertWorkerRequest } from '../../../../../server/worker-auth';
import { handle } from '../../../../../server/http';
import { AppError } from '../../../../../server/errors';
import { processNextOperatorReply } from '../../../../../server/notifications/operator-reply-telegram';
import { processNextWorkflowJob } from '../../../../../server/workflow-jobs';
import { processNextTelegramFeedbackRefresh } from '../../../../../server/agents/telegram-feedback-refresh';
import { processNextMerchantOrderNotification } from '../../../../../server/agents/merchant-order-notifications';
import { processNextCustomerExperience } from '../../../../../server/customer-experiences';

export const POST = (request: Request) => handle(request, async () => {
  assertWorkerRequest(request);
  const query = new URL(request.url).searchParams;
  if (!query.size) return processNextWorkflowJob(request);
  if (query.size !== 1 || query.getAll('queue').length !== 1 || !['customer_reply', 'recommendation_refresh', 'merchant_order', 'manual_experience', 'purchase_transactional', 'purchase_recommendation', 'merchant_transactional', 'merchant_recommendation'].includes(query.get('queue') ?? '')) throw new AppError('INVALID_INPUT', 'The worker queue selector is invalid.');
  if (query.get('queue') === 'purchase_transactional') return processNextWorkflowJob(request, 'transactional');
  if (query.get('queue') === 'purchase_recommendation') return processNextWorkflowJob(request, 'recommendation');
  if (query.get('queue') === 'merchant_transactional') return processNextMerchantOrderNotification('transactional');
  if (query.get('queue') === 'merchant_recommendation') return processNextMerchantOrderNotification('recommendation');
  if (query.get('queue') === 'customer_reply') return processNextOperatorReply();
  if (query.get('queue') === 'manual_experience') return processNextCustomerExperience();
  return query.get('queue') === 'recommendation_refresh' ? processNextTelegramFeedbackRefresh() : processNextMerchantOrderNotification();
}, { public: true });
