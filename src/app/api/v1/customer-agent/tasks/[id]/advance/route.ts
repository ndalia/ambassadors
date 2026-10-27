import * as agents from '../../../../../../../server/agents/customer-agent';
import { customerAgentRequest, taskView, routeId, transitionInput, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../../../server/http';

export const POST = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal => {
  const input = await body(request, transitionInput);
  return taskView(await agents.advanceTask(principal, await routeId(context), input));
}, true);
