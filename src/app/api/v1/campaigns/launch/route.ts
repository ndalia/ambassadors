import { z } from 'zod';
import { launchCampaign } from '../../../../../server/domain/campaigns';
import { body, handle } from '../../../../../server/http';
import { id, idempotencyKey } from '../../../../../server/validation';

const requestSchema = z.object({
  campaignId: id,
  idempotencyKey,
}).strict();

export async function POST(request: Request) {
  return handle(request, async (principal) => {
    const input = await body(request, requestSchema);
    return launchCampaign(input.campaignId, input.idempotencyKey, principal.actorId);
  }, { role: 'staff', mutation: true });
}
