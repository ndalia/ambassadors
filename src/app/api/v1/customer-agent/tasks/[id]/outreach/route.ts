import { customerAgentRequest, routeId, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';
import { getCustomerOutreach } from '../../../../../../../server/agents/customer-outreach';

export const GET = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async principal =>
  getCustomerOutreach(principal, await routeId(context)));
