import * as agents from '../../../../../../../server/agents/customer-agent';
import { customerAgentRequest, routeId, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';
import { buildTaskSurface } from '../../../../../../../server/protocols/a2ui/task-surface';

export const GET = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal => {
  const task = await agents.getTask(principal, await routeId(context));
  return buildTaskSurface(task);
});
