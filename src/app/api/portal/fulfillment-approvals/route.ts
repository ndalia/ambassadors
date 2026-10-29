import { AppError } from '../../../../server/errors';
import { portalRequest } from '../../../../server/portal';
import { listFulfillmentApprovals } from '../../../../server/agents/fulfillment-approvals';

export const GET = (request: Request) => portalRequest(request, principal => {
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || query.getAll('customerId').length !== 1 || !query.get('customerId')) throw new AppError('INVALID_INPUT', 'The displayed storefront customer is required.');
  return listFulfillmentApprovals(principal, query.get('customerId')!);
});
