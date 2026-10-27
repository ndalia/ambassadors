import * as agents from '../../../../../../../server/agents/customer-agent';
import { customerAgentRequest, routeId, taskView, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';
import { taskActionInput, validateTaskAction } from '../../../../../../../server/protocols/a2ui/task-surface';
import { body } from '../../../../../../../server/http';

export const POST = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal => {
  const input = await body(request, taskActionInput);
  const id = await routeId(context);
  const task = await agents.getTask(principal, id);
  const validated = validateTaskAction(input, task);
  const transition = { expectedVersion: validated.message.action.context.expectedVersion, idempotencyKey: validated.idempotencyKey };
  const result = validated.message.action.name === 'resume_task'
    ? await agents.advanceTask(principal, id, transition)
    : await agents.cancelTask(principal, id, transition);
  return taskView(result);
}, true);
