import { AppError,handle } from '../../../../server/http';
import { getStockIngressDiagnostics } from '../../../../server/integrations/stock-ingress-diagnostics';
export const GET=(request:Request)=>handle(request,async principal=>{
 if(new URL(request.url).searchParams.size)throw new AppError('INVALID_INPUT','Stock ingress diagnostics accept no query parameters.');
 return getStockIngressDiagnostics(principal);
},{role:'staff'});
