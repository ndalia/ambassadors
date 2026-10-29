import { handle, AppError } from '../../../../../../../server/http';
import { id } from '../../../../../../../server/validation';
import { assertZapierRequest, getZapierCustomerRevision } from '../../../../../../../server/integrations/zapier-customer-updates';
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async () => {
  assertZapierRequest(request);
  if (new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT', 'Use the exact customer revision path.');
  return getZapierCustomerRevision(id.parse((await context.params).id));
}, { public: true });
