import { AppError, handle } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { getZapierCatalogSource } from '../../../../server/integrations/zapier-catalog-updates';
export const GET = (request: Request) => handle(request, principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'The catalog source accepts no query parameters.');
  return getZapierCatalogSource(principal);
}, { role: 'staff' });
