import * as agents from '../../../../../server/agents/customer-agent';
import { memoryConsentInput, consentView, customerAgentRequest } from '../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../server/http';

export const POST = (request: Request) => customerAgentRequest(request, async principal => {
  const input = await body(request, memoryConsentInput);
  return consentView(await agents.grantMemoryConsent(principal, input));
}, true);
