import { z } from 'zod';
import { body, handle } from '../../../../../../server/http';
import { idempotencyKey } from '../../../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { controlWorkflowJob } from '../../../../../../server/workflow-jobs';
const input = z.object({ expectedVersion: z.number().int().positive(), idempotencyKey }).strict();
export const POST = (request: Request, context: { params: Promise<{ id: string; action: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const params = await context.params;
  return controlWorkflowJob(principal, z.uuid().parse(params.id), z.enum(['retry','cancel']).parse(params.action), await body(request, input));
}, { role: 'manager', mutation: true });
