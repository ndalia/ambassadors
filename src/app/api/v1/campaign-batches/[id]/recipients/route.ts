import { z } from 'zod';
import { AppError, body, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { appendCampaignBatchRecipients, listCampaignBatchRecipients, parseRecipientPage } from '../../../../../../server/campaign-batches';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const id = (await context.params).id;
  return listCampaignBatchRecipients(principal, id, parseRecipientPage(request, id));
}, { role: 'staff' });

export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Recipient appends accept no query parameters.');
  return appendCampaignBatchRecipients(principal, (await context.params).id, await body(request, z.unknown()));
}, { role: 'staff', mutation: true });
