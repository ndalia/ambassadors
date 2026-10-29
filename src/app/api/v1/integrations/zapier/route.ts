import { handle, AppError } from '../../../../../server/http';
import { id } from '../../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../../server/notifications/local-outreach-http';
import { getZapierCustomerSource } from '../../../../../server/integrations/zapier-customer-updates';
export const GET = (request: Request) => handle(request, principal => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || query.getAll('customerId').length !== 1) throw new AppError('INVALID_INPUT', 'One customer is required.');
  return getZapierCustomerSource(principal, id.parse(query.get('customerId')));
}, { role: 'staff' });
