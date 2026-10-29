import { AppError, body, handle } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { enqueueQueuedCampaign, listQueuedCampaigns, queuedCampaignInput } from '../../../../server/queued-campaigns';
export const GET = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Queued campaigns accept no query parameters.');
  return listQueuedCampaigns(principal);
}, { role: 'staff' });
export const POST = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Queued campaigns accept no query parameters.');
  return enqueueQueuedCampaign(request, principal, await body(request, queuedCampaignInput));
}, { role: 'staff', mutation: true });
