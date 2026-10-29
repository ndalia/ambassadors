import { handle } from '../../../../../../server/http';
import { id } from '../../../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { getShipmentRecoveryPreview } from '../../../../../../server/agents/shipment-recovery';

export const GET = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const customerId = id.parse(new URL(request.url).searchParams.get('customerId'));
  return getShipmentRecoveryPreview(principal, customerId);
}, { role: 'staff' });
