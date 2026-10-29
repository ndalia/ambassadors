import { body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { customerReplyReviewInput, reviewCustomerReply } from '../../../../../../server/agents/customer-replies';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return reviewCustomerReply(principal, (await context.params).id, await body(request, customerReplyReviewInput));
}, { role: 'operator', mutation: true });
