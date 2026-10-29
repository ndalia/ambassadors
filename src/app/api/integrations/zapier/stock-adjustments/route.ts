import { AppError, body, handle } from '../../../../../server/http';
import { assertZapierRequest } from '../../../../../server/integrations/zapier-customer-updates';
import { applyZapierStockAdjustment, zapierStockAdjustmentInput } from '../../../../../server/integrations/zapier-stock-adjustments';
import { recordStockIngressDiagnostic } from '../../../../../server/integrations/stock-ingress-diagnostics';

export const POST = async (request: Request) => {
  let diagnosticId:string|undefined;
  const response=await handle(request, async () => {
    assertZapierRequest(request, 'stock_adjustments');
    let input;
    try {
      if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Stock adjustments accept no query parameters.');
      input=await body(request,zapierStockAdjustmentInput);
    } catch(error) {
      if(error instanceof AppError&&error.code==='INVALID_INPUT') diagnosticId=(await recordStockIngressDiagnostic())?.id;
      throw error;
    }
    return applyZapierStockAdjustment(input);
  }, { public: true });
  if(response.status===400&&diagnosticId)response.headers.set('X-Ambassadors-Diagnostic-Id',diagnosticId);
  return response;
};
