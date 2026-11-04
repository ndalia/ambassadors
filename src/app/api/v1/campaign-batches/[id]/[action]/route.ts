import { z } from 'zod';
import { AppError, body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { cancelCampaignBatch, launchCampaignBatch, replayCampaignBatch, tickCampaignBatch } from '../../../../../../server/campaign-batches';

export const POST = (request: Request, context: { params: Promise<{ id: string; action: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Campaign actions accept no query parameters.');
  const { id, action } = await context.params;
  if (action === 'tick') return tickCampaignBatch(principal, id, await body(request, z.unknown()));
  const input = await body(request, z.unknown());
  if (action === 'launch') return launchCampaignBatch(principal, id, input);
  if (action === 'cancel') return cancelCampaignBatch(principal, id, input);
  if (action === 'replay') return replayCampaignBatch(principal, id, input);
  throw new AppError('NOT_FOUND', 'Campaign action not found.');
}, { role: 'staff', mutation: true });
