import { AppError, body } from '../../../../server/http';
import { portalRequest } from '../../../../server/portal';
import { customerMessagingInput, setCustomerMessagingPreference } from '../../../../server/agents/customer-context';
import { id } from '../../../../server/validation';
const input = customerMessagingInput.extend({ customerId: id.optional() }).strict();
export const POST = (request: Request) => portalRequest(request, async principal => {
  const { customerId, ...preference } = await body(request, input);
  if (customerId && customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The preference must belong to the displayed storefront customer.');
  return setCustomerMessagingPreference(principal, preference);
}, true);
