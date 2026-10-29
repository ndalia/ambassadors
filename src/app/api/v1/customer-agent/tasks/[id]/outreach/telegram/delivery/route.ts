import { z } from 'zod';
import { customerAgentRequest, routeId, type TaskRouteContext } from '../../../../../../../../../server/agents/customer-agent-http';
import { AppError } from '../../../../../../../../../server/errors';
import { assertLocalOutreachRequest } from '../../../../../../../../../server/notifications/local-outreach-http';
import { pollLocalOutreachTelegram } from '../../../../../../../../../server/notifications/local-outreach-telegram';

export const GET = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async () => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || query.getAll('receiptId').length !== 1) throw new AppError('INVALID_INPUT', 'One message receipt ID is required.');
  return pollLocalOutreachTelegram(request, await routeId(context), z.uuid().parse(query.get('receiptId')));
});
