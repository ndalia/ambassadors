import type { CampaignLaunchReceipt } from '../../contracts';
import { AppError } from '../http';
import { isDbConfigured, ORG_ID, rpc } from '../db';

export async function launchCampaign(campaignId: string, idempotencyKey: string, actorId: string): Promise<CampaignLaunchReceipt> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Campaign launch requires the demo database.');
  return rpc<CampaignLaunchReceipt>('ambassadors_launch', {
    p_org: ORG_ID,
    p_actor: actorId,
    p_payload: { campaignId, idempotencyKey },
  });
}
