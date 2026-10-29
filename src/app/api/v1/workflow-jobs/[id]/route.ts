import { z } from 'zod';
import { handle } from '../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../server/notifications/local-outreach-http';
import { getWorkflowJob } from '../../../../../server/workflow-jobs';
export const GET = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return getWorkflowJob(principal, z.uuid().parse((await context.params).id));
}, { role: 'staff' });
