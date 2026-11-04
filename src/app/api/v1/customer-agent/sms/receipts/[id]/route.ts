import { handle } from '../../../../../../../server/http';
import { getCustomerSmsReceipt } from '../../../../../../../server/notifications/customer-sms';
import { routeId, type TaskRouteContext } from '../../../../../../../server/agents/customer-agent-http';

export const GET = (request: Request, context: TaskRouteContext) => handle(request, async principal => {
  return getCustomerSmsReceipt(principal, await routeId(context));
}, { role: 'customer' });
