import { AppError, body, handle } from '../../../../../server/http';
import { assertZapierRequest } from '../../../../../server/integrations/zapier-customer-updates';
import { applyZapierStockAdjustment, zapierStockAdjustmentInput } from '../../../../../server/integrations/zapier-stock-adjustments';

export const POST = (request: Request) => handle(request, async () => {
  assertZapierRequest(request, 'stock_adjustments');
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Stock adjustments accept no query parameters.');
  return applyZapierStockAdjustment(await body(request, zapierStockAdjustmentInput));
}, { public: true });
