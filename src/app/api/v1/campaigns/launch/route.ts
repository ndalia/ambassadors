import { z } from 'zod';
import { launchCampaign } from '../../../../../server/domain/campaigns';
import { body, handle } from '../../../../../server/http';

const requestSchema = z.object({
  campaignId: z.string().min(1),
  idempotencyKey: z.string().min(1).max(200),
}).strict();

export async function POST(request: Request) {
  return handle(request, async (principal) => {
    const input = await body(request, requestSchema);
    return launchCampaign(input.campaignId, input.idempotencyKey, principal.actorId);
  }, { role: 'staff', mutation: true });
}
