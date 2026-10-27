import * as agents from '../../../../../server/agents/customer-agent';
import { memoryInput, memoryView, customerAgentRequest } from '../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../server/http';

export const POST = (request: Request) => customerAgentRequest(request, async principal => {
  const input = await body(request, memoryInput);
  return memoryView(await agents.saveMemory(principal, input));
}, true);
