import { body, handle } from '../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../server/runtime';
import { revokeRecoveryOffer, recoveryRevokeInput } from '../../../../../../server/agents/recovery-offers';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  return revokeRecoveryOffer(principal, (await context.params).id, await body(request, recoveryRevokeInput));
}, { role: 'manager', mutation: true });
