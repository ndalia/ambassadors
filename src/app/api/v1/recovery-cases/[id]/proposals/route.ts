import { body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { proposeRecoveryOffer, recoveryProposalInput } from '../../../../../../server/agents/recovery-offers';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return proposeRecoveryOffer(principal, (await context.params).id, await body(request, recoveryProposalInput));
}, { role: 'operator', mutation: true });
