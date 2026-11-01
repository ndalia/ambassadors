import { handle } from '../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../server/runtime';
import { getFulfillmentApproval } from '../../../../../../server/agents/fulfillment-approvals';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  return getFulfillmentApproval(principal, (await context.params).id);
}, { role: 'staff' });
