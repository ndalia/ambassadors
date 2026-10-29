import { body, handle } from '../../../../../server/http';
import { applyZapierCustomerUpdate, assertZapierRequest, zapierCustomerUpdateInput } from '../../../../../server/integrations/zapier-customer-updates';
export const POST = (request: Request) => handle(request, async () => {
  assertZapierRequest(request);
  return applyZapierCustomerUpdate(await body(request, zapierCustomerUpdateInput));
}, { public: true });
