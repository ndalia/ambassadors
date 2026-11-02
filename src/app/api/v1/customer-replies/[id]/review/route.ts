import { body, handle } from '../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../server/runtime';
import { customerReplyReviewInput, reviewCustomerReply } from '../../../../../../server/agents/customer-replies';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  return reviewCustomerReply(principal, (await context.params).id, await body(request, customerReplyReviewInput));
}, { role: 'operator', mutation: true });
