import * as agents from '../../../../../../../server/agents/customer-agent';
import { customerAgentRequest, consentView, routeId, keyInput, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../../../server/http';

export const POST = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal => {
  const input = await body(request, keyInput);
  return consentView(await agents.revokeMemoryConsent(principal, await routeId(context), input.idempotencyKey));
}, true);
