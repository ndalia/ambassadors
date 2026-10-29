import { AppError, handle } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { getZapierStockSource } from '../../../../server/integrations/zapier-stock-adjustments';

export const GET = (request: Request) => handle(request, principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'The stock source accepts no query parameters.');
  return getZapierStockSource(principal);
}, { role: 'staff' });
