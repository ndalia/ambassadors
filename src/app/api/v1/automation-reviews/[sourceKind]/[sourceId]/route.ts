import { AppError, handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { automationSourceKind, getAutomationReview } from '../../../../../../server/agents/automation-reviews';
export const GET = (request: Request, context: { params: Promise<{ sourceKind: string; sourceId: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Review detail accepts no query parameters.');
  const params = await context.params; return getAutomationReview(principal, automationSourceKind.parse(params.sourceKind), params.sourceId);
}, { role: 'staff' });
