import { AppError, body, handle } from '../../../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../../../server/notifications/local-outreach-http';
import { releaseTelegramRecommendationInput, releaseTelegramRecommendationRequest } from '../../../../../../../../server/agents/telegram-feedback';

export const POST = (request: Request, context: { params: Promise<{ id: string; commandId: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Recommendation request release accepts no query parameters.');
  const params = await context.params;
  return releaseTelegramRecommendationRequest(principal, params.id, params.commandId, await body(request, releaseTelegramRecommendationInput));
}, { role: 'manager', mutation: true });
