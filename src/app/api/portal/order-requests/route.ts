import { AppError } from '../../../../server/errors';
import { portalRequest } from '../../../../server/portal';
import { getPortalOrderOutcome } from '../../../../server/portal-order-outcomes';
import { id, idempotencyKey } from '../../../../server/validation';

export const GET = (request: Request) => portalRequest(request, async principal => {
  const query = new URL(request.url).searchParams;
  if (query.size !== 3 || ['customerId', 'productId', 'orderKey'].some(key => query.getAll(key).length !== 1)) throw new AppError('INVALID_INPUT', 'One customer, product and saved order key are required.');
  const customerId = id.parse(query.get('customerId')); const productId = id.parse(query.get('productId')); const orderKey = idempotencyKey.parse(query.get('orderKey'));
  if (customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The storefront session changed. Reopen the displayed customer before continuing.');
  return getPortalOrderOutcome(principal, productId, orderKey);
});
