import * as agents from '../../../../../../server/agents/customer-agent';
import { customerAgentRequest, taskView, routeId, type TaskRouteContext } from '../../../../../../server/agents/customer-agent-http';

export const GET = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal => {
  return taskView(await agents.getTask(principal, await routeId(context)));
});
