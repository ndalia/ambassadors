import { AppError, handle } from '../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../server/runtime';
import { getCustomerExperience } from '../../../../../server/customer-experiences';

export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Customer experience details accept no query parameters.');
  return getCustomerExperience(principal, (await context.params).id);
}, { role: 'staff' });
