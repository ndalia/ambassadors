import { AppError, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { listTelegramFeedbackRefreshes } from '../../../../../../server/agents/telegram-feedback';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Feedback refreshes accept no query parameters.');
  return listTelegramFeedbackRefreshes(principal, (await context.params).id);
}, { role: 'staff' });
