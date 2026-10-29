import { body, handle } from '../../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../../server/notifications/local-outreach-http';
import { acknowledgeOperatorReply, operatorReplyReviewInput } from '../../../../../../../server/agents/operator-replies';
export const POST = (request:Request,context:{params:Promise<{id:string}>}) => handle(request,async principal=>{
  assertLocalOutreachRequest(request);
  return acknowledgeOperatorReply(principal,(await context.params).id,await body(request,operatorReplyReviewInput));
},{role:'manager',mutation:true});
