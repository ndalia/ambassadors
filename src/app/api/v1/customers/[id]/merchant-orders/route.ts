import { AppError, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { getZapierOrderSource } from '../../../../../../server/integrations/zapier-order-events';
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Merchant orders accept no query parameters.');
  return getZapierOrderSource(principal, (await context.params).id);
}, { role: 'staff' });
