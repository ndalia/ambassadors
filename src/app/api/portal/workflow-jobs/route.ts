import { z } from 'zod';
import { AppError } from '../../../../server/errors';
import { portalRequest } from '../../../../server/portal';
import { listWorkflowJobs } from '../../../../server/workflow-jobs';
export const GET = (request: Request) => portalRequest(request, async principal => {
  const query = new URL(request.url).searchParams;
  if (query.getAll('customerId').length !== 1 || query.getAll('orderId').length !== 1 || query.size !== 2) throw new AppError('INVALID_INPUT', 'An expected customer and order are required.');
  if (query.get('customerId') !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The storefront session changed. Reopen the displayed customer.');
  return listWorkflowJobs(principal, { customerId: principal.customerId, orderId: z.uuid().parse(query.get('orderId')) });
});
