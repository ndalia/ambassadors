import { customerAgentRequest, routeId, type TaskRouteContext } from '../../../../../../../../../server/agents/customer-agent-http';
import { assertLocalOutreachRequest } from '../../../../../../../../../server/notifications/local-outreach-http';
import { getLocalTelegramPreview } from '../../../../../../../../../server/notifications/local-outreach-telegram';

export const GET = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async () => {
  assertLocalOutreachRequest(request);
  return getLocalTelegramPreview(request, await routeId(context));
});
