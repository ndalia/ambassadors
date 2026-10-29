import { AppError, body } from '../../../../server/http';
import { portalRequest } from '../../../../server/portal';
import { getRecommendationFeedback, recommendationFeedbackInput, setRecommendationFeedback } from '../../../../server/agents/recommendation-feedback';

export const GET = (request: Request) => portalRequest(request, principal => {
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || query.getAll('customerId').length !== 1 || !query.get('customerId')) throw new AppError('INVALID_INPUT', 'The displayed storefront customer is required.');
  return getRecommendationFeedback(principal, query.get('customerId')!);
});
export const POST = (request: Request) => portalRequest(request, async principal =>
  setRecommendationFeedback(principal, await body(request, recommendationFeedbackInput)), true);
