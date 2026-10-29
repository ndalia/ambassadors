import { AppError, handle } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { automationReviewFilter, listAutomationReviews } from '../../../../server/agents/automation-reviews';
export const GET = (request: Request) => handle(request, principal => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  if ([...query.keys()].some(key => !['customerId', 'filter'].includes(key)) || query.getAll('customerId').length > 1 || query.getAll('filter').length > 1) throw new AppError('INVALID_INPUT', 'The review filters are invalid.');
  return listAutomationReviews(principal, query.has('customerId') ? query.get('customerId')! : undefined,
    query.has('filter') ? automationReviewFilter.parse(query.get('filter')) : 'unreviewed');
}, { role: 'staff' });
