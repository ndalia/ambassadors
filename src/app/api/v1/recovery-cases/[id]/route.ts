import { handle } from '../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../server/runtime';
import { getRecoveryCase } from '../../../../../server/agents/recovery-offers';
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  return getRecoveryCase(principal, (await context.params).id);
}, { role: 'staff' });
