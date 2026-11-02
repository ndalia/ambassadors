import { handle, AppError } from '../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../server/runtime';
import { listCustomerReplies } from '../../../../server/agents/customer-replies';
import { id } from '../../../../server/validation';
export const GET = (request: Request) => handle(request, principal => {
  assertOperationalStaffRequest(request);
  const query = new URL(request.url).searchParams;
  if (query.size > 1 || (query.size === 1 && query.getAll('customerId').length !== 1)) throw new AppError('INVALID_INPUT', 'Use one optional customer filter.');
  return listCustomerReplies(principal, query.has('customerId') ? id.parse(query.get('customerId')) : undefined);
}, { role: 'staff' });
