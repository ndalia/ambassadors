import { body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { getOperatorReply, queueOperatorReply, operatorReplyInput } from '../../../../../../server/agents/operator-replies';
type Context = { params: Promise<{ id: string }> };
export const GET = (request: Request, context: Context) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return getOperatorReply(principal,(await context.params).id);
}, {role:'staff'});
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return queueOperatorReply(principal,(await context.params).id,await body(request,operatorReplyInput));
}, {role:'operator',mutation:true});
