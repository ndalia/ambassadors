import { handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { getFulfillmentApproval } from '../../../../../../server/agents/fulfillment-approvals';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return getFulfillmentApproval(principal, (await context.params).id);
}, { role: 'staff' });
