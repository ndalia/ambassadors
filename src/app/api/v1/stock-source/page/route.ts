import { handle } from '../../../../../server/http';
import { getZapierStockSourcePage } from '../../../../../server/integrations/zapier-stock-adjustments';
import { parseStockSourcePage } from '../../../../../server/source-pages';
import { assertOperationalStaffRequest } from '../../../../../server/runtime';

export const GET = (request: Request) => handle(request, principal => {
  assertOperationalStaffRequest(request);
  return getZapierStockSourcePage(principal, parseStockSourcePage(request));
}, { role: 'staff' });
