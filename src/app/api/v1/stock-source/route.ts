import { AppError, handle } from '../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../server/runtime';
import { getZapierStockSource } from '../../../../server/integrations/zapier-stock-adjustments';

export const GET = (request: Request) => handle(request, principal => {
  assertOperationalStaffRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'The stock source accepts no query parameters.');
  return getZapierStockSource(principal);
}, { role: 'staff' });
