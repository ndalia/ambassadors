import { AppError, body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { applyCustomerReplyContext, customerReplyContextInput, getCustomerReplyContext } from '../../../../../../server/agents/customer-reply-context';
type Context = { params: Promise<{ id: string }> };
export const GET = (request: Request, context: Context) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Use the exact reply context path.');
  return getCustomerReplyContext(principal, (await context.params).id);
}, { role: 'staff' });
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Use the exact reply context path.');
  return applyCustomerReplyContext(principal, (await context.params).id, await body(request, customerReplyContextInput));
}, { role: 'operator', mutation: true });
