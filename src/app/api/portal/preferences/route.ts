import { body } from '../../../../server/http';
import { portalRequest } from '../../../../server/portal';
import { customerMessagingInput, setCustomerMessagingPreference } from '../../../../server/agents/customer-context';
export const POST = (request: Request) => portalRequest(request, async principal =>
  setCustomerMessagingPreference(principal, await body(request, customerMessagingInput)), true);
