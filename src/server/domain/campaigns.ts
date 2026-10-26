import type { CampaignLaunchReceipt } from '../../contracts';
import { AppError } from '../http';
import { getDb, isDbConfigured, ORG_ID, rpc } from '../db';

export async function launchCampaign(campaignId: string, idempotencyKey: string, actorId: string): Promise<CampaignLaunchReceipt> {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Campaign launch requires the demo database.');
  try {
    return await rpc<CampaignLaunchReceipt>('ambassadors_launch', {
      p_org: ORG_ID,
      p_actor: actorId,
      p_payload: { campaignId, idempotencyKey },
    });
  } catch (error) {
    if (error instanceof AppError && error.code === 'CONFLICT') {
      let campaignWasSent = false;
      try {
        const { data, error: readError } = await getDb().from('campaigns')
          .select('status')
          .eq('org_id', ORG_ID)
          .eq('id', campaignId)
          .maybeSingle();
        campaignWasSent = !readError && data?.status === 'sent';
      } catch {
        // Keep the launch RPC conflict when the status read cannot confirm a sent campaign.
      }
      if (campaignWasSent) {
        throw new AppError('CONFLICT', 'Campaign has already been launched.', { campaignStatus: 'sent', campaignId });
      }
    }
    throw error;
  }
}
