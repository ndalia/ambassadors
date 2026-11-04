import { handle } from '../../../../../server/http';
import { getZapierCatalogSourcePage } from '../../../../../server/integrations/zapier-catalog-updates';
import { parseCatalogSourcePage } from '../../../../../server/source-pages';
import { assertOperationalStaffRequest } from '../../../../../server/runtime';

export const GET = (request: Request) => handle(request, principal => {
  assertOperationalStaffRequest(request);
  return getZapierCatalogSourcePage(principal, parseCatalogSourcePage(request));
}, { role: 'staff' });
