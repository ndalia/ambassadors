import { body, handle } from '../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../server/runtime';
import { proposeRecoveryOffer, recoveryProposalInput } from '../../../../../../server/agents/recovery-offers';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  return proposeRecoveryOffer(principal, (await context.params).id, await body(request, recoveryProposalInput));
}, { role: 'operator', mutation: true });
