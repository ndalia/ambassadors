import { z } from 'zod';
import { AppError, body } from '../../../../../server/http';
import { portalRequest } from '../../../../../server/portal';
import { closePortalOrderRequest } from '../../../../../server/portal-order-outcomes';
import { id, idempotencyKey } from '../../../../../server/validation';

const input = z.object({ customerId: id, productId: id, idempotencyKey }).strict();
export const POST = (request: Request) => portalRequest(request, async principal => {
  if (new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT', 'This endpoint accepts no query parameters.');
  const payload = await body(request, input);
  if (payload.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The storefront session changed. Reopen the displayed customer before continuing.');
  return closePortalOrderRequest(principal, payload.productId, payload.idempotencyKey);
}, true);
