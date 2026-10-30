import { body, handle } from '../../../../../server/http';
import { assertZapierRequest } from '../../../../../server/integrations/zapier-customer-updates';
import { ingestZapierShipmentDelayEvent, zapierShipmentDelayEventInput } from '../../../../../server/integrations/zapier-shipment-delay-events';

export const POST = (request: Request) => handle(request, async () => {
  assertZapierRequest(request, 'shipment_delays');
  return ingestZapierShipmentDelayEvent(await body(request, zapierShipmentDelayEventInput));
}, { public: true });
