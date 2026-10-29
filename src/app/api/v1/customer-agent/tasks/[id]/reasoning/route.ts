import { customerAgentRequest, routeId, transitionInput, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';
import { getTaskReasoning, generateTaskReasoning } from '../../../../../../../server/agents/task-reasoning';
import { body } from '../../../../../../../server/http';

export const GET = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal =>
  getTaskReasoning(principal, await routeId(context)));
export const POST = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal =>
  generateTaskReasoning(principal, await routeId(context), await body(request, transitionInput)), true);
