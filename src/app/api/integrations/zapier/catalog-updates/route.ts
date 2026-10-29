import { body, handle } from '../../../../../server/http';
import { assertZapierRequest } from '../../../../../server/integrations/zapier-customer-updates';
import { applyZapierCatalogUpdate, zapierCatalogUpdateInput } from '../../../../../server/integrations/zapier-catalog-updates';
export const POST = (request: Request) => handle(request, async () => {
  assertZapierRequest(request, 'catalog_updates');
  return applyZapierCatalogUpdate(await body(request, zapierCatalogUpdateInput));
}, { public: true });
