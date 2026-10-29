import { portalRequest } from '../../../../server/portal';
import { getCustomerContext } from '../../../../server/agents/customer-context';
import { AppError } from '../../../../server/errors';
export const GET = (request: Request) => portalRequest(request, async principal => {
  const query = new URL(request.url).searchParams;
  if (query.getAll('customerId').length > 1) throw new AppError('INVALID_INPUT', 'One expected customer is required.');
  const expected = query.get('customerId');
  if (expected && expected !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The storefront session changed. Reopen the displayed customer before continuing.');
  return getCustomerContext(principal, principal.customerId!);
});
