import { z } from 'zod';
import { handle, AppError } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { listWorkflowJobs } from '../../../../server/workflow-jobs';
const filters = z.object({ customerId: z.string().min(1).max(128).optional(), state: z.enum(['queued','running','accepted','skipped','failed','needs_attention','cancelled']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional() }).strict();
export const GET = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  for (const key of query.keys()) if (query.getAll(key).length !== 1) throw new AppError('INVALID_INPUT', 'Repeated job filters are not supported.');
  return listWorkflowJobs(principal, filters.parse(Object.fromEntries(query)));
}, { role: 'staff' });
