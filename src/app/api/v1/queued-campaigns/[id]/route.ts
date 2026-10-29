import { AppError, handle } from '../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../server/notifications/local-outreach-http';
import { getQueuedCampaign } from '../../../../../server/queued-campaigns';
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Queued campaign details accept no query parameters.');
  return getQueuedCampaign(principal, (await context.params).id);
}, { role: 'staff' });
