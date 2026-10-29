import { AppError, body, handle } from '../../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../../server/notifications/local-outreach-http';
import { acknowledgeAutomationReview, automationReviewInput, automationSourceKind } from '../../../../../../../server/agents/automation-reviews';
export const POST = (request: Request, context: { params: Promise<{ sourceKind: string; sourceId: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Acknowledgement accepts no query parameters.');
  const params = await context.params; return acknowledgeAutomationReview(principal, automationSourceKind.parse(params.sourceKind), params.sourceId, await body(request, automationReviewInput));
}, { role: 'manager', mutation: true });
