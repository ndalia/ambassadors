import { portalRequest } from '../../../../server/portal';
import { getCustomerContext } from '../../../../server/agents/customer-context';
export const GET = (request: Request) => portalRequest(request, principal => getCustomerContext(principal, principal.customerId!));
