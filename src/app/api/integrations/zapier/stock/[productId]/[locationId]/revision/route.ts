import { z } from 'zod';
import { AppError, handle } from '../../../../../../../../server/http';
import { assertZapierRequest } from '../../../../../../../../server/integrations/zapier-customer-updates';
import { getZapierStockRevision } from '../../../../../../../../server/integrations/zapier-stock-adjustments';

export const GET = (request: Request, context: { params: Promise<{ productId: string; locationId: string }> }) => handle(request, async () => {
  assertZapierRequest(request, 'stock_adjustments');
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Use the exact stock revision path.');
  const params = await context.params;
  return getZapierStockRevision(params.productId, z.enum(['ONLINE', 'SF-STORE']).parse(params.locationId));
}, { public: true });
