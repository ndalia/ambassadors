import { body, handle } from '../../../../../server/http';
import { assertZapierRequest } from '../../../../../server/integrations/zapier-customer-updates';
import { ingestZapierOrderEvent, zapierOrderEventInput } from '../../../../../server/integrations/zapier-order-events';
export const POST = (request: Request) => handle(request, async () => {
  assertZapierRequest(request, 'order_events');
  return ingestZapierOrderEvent(await body(request, zapierOrderEventInput));
}, { public: true });
