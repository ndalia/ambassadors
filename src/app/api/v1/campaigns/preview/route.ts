import { z } from 'zod';
import { previewCampaign } from '../../../../../server/domain/recommendations';
import { body, handle } from '../../../../../server/http';
import { id } from '../../../../../server/validation';

const requestSchema = z.object({
  campaignId: id,
  customerId: id,
}).strict();

export async function POST(request: Request) {
  return handle(request, async () => {
    const input = await body(request, requestSchema);
    return previewCampaign(input.campaignId, input.customerId);
  }, { role: 'staff', mutation: true });
}
