import { z } from 'zod';
import { AppError, body, handle } from '../../../../server/http';
import { id } from '../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { customerExperienceInput, enqueueCustomerExperience, listCustomerExperiences } from '../../../../server/customer-experiences';

const filters = z.object({ customerId: id.optional() }).strict();
export const GET = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  for (const key of query.keys()) if (query.getAll(key).length !== 1) throw new AppError('INVALID_INPUT', 'Repeated customer experience filters are not supported.');
  return listCustomerExperiences(principal, filters.parse(Object.fromEntries(query)).customerId);
}, { role: 'staff' });
export const POST = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Customer experience submissions accept no query parameters.');
  return enqueueCustomerExperience(request, principal, await body(request, customerExperienceInput));
}, { role: 'staff', mutation: true });
