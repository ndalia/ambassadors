import * as agents from '../../../../../server/agents/customer-agent';
import { taskInput, taskView, customerAgentRequest } from '../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../server/http';

export const POST = (request: Request) => customerAgentRequest(request, async principal => {
  const input = await body(request, taskInput);
  return taskView(await agents.createTask(principal, input));
}, true);
