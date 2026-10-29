import { body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { decideRecoveryOffer, recoveryDecisionInput } from '../../../../../../server/agents/recovery-offers';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return decideRecoveryOffer(principal, (await context.params).id, await body(request, recoveryDecisionInput));
}, { role: 'manager', mutation: true });
