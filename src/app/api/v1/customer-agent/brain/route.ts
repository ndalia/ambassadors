import { customerAgentRequest, brainView } from '../../../../../server/agents/customer-agent-http';

export const GET = (request: Request) => customerAgentRequest(request, async principal => {
  return brainView(principal);
});
