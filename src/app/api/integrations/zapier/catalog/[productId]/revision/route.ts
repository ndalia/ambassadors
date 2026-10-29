import { AppError, handle } from '../../../../../../../server/http';
import { assertZapierRequest } from '../../../../../../../server/integrations/zapier-customer-updates';
import { getZapierCatalogRevision } from '../../../../../../../server/integrations/zapier-catalog-updates';
export const GET = (request: Request, context: { params: Promise<{ productId: string }> }) => handle(request, async () => {
  assertZapierRequest(request, 'catalog_updates');
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Use the exact catalog revision path.');
  return getZapierCatalogRevision((await context.params).productId);
}, { public: true });
