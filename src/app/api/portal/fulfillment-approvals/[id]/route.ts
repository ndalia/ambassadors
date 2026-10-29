import { body } from '../../../../../server/http';
import { portalRequest } from '../../../../../server/portal';
import { fulfillmentApprovalInput, reapproveFulfillment } from '../../../../../server/agents/fulfillment-approvals';

export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => portalRequest(request, async principal =>
  reapproveFulfillment(principal, (await context.params).id, await body(request, fulfillmentApprovalInput)), true);
