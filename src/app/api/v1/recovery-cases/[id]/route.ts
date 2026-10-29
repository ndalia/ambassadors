import { handle } from '../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../server/notifications/local-outreach-http';
import { getRecoveryCase } from '../../../../../server/agents/recovery-offers';
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return getRecoveryCase(principal, (await context.params).id);
}, { role: 'staff' });
