import { z } from 'zod';
import { AppError, body, handle } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { createCampaignBatch, listCampaignBatches, parseBatchList } from '../../../../server/campaign-batches';

export const GET = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return listCampaignBatches(principal, parseBatchList(request));
}, { role: 'staff' });

export const POST = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Campaign drafts accept no query parameters.');
  return createCampaignBatch(principal, await body(request, z.unknown()));
}, { role: 'staff', mutation: true });
