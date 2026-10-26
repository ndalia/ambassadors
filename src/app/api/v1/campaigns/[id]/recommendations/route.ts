import { getPersistedRecommendationSet } from '../../../../../../server/domain/persisted-recommendations';
import { handle } from '../../../../../../server/http';
import { id } from '../../../../../../server/validation';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, async principal => {
    const campaignId = id.parse((await params).id);
    const customerId = id.parse(new URL(request.url).searchParams.get('customerId'));
    return getPersistedRecommendationSet(campaignId, customerId, principal);
  });
}
