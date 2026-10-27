import * as agents from '../../../../../server/agents/customer-agent';
import { keyInput, agentView, customerAgentRequest } from '../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../server/http';

export const POST = (request: Request) => customerAgentRequest(request, async principal => {
  const input = await body(request, keyInput);
  return agentView(await agents.bootstrap(principal, input.idempotencyKey));
}, true);
