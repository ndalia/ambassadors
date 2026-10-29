import { AppError } from '../../../../server/errors';
import { portalRequest } from '../../../../server/portal';
import { getPortalCatalogAvailability } from '../../../../server/portal-catalog-availability';
import { id } from '../../../../server/validation';

export const GET = (request: Request) => portalRequest(request, async principal => {
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || query.getAll('customerId').length !== 1) throw new AppError('INVALID_INPUT', 'One expected customer is required.');
  const expected = id.parse(query.get('customerId'));
  if (expected !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The storefront session changed. Reopen the displayed customer before continuing.');
  return getPortalCatalogAvailability(principal);
});
