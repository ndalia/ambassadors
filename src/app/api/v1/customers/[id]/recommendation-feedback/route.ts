import { AppError, handle } from '../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../server/runtime';
import { getRecommendationFeedback } from '../../../../../../server/agents/recommendation-feedback';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Recommendation feedback accepts no query parameters.');
  return getRecommendationFeedback(principal, (await context.params).id);
}, { role: 'staff' });
