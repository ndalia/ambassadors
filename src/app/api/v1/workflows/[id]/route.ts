import { z } from 'zod';
import { body, handle } from '../../../../../server/http';
import { idempotencyKey } from '../../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../../server/notifications/local-outreach-http';
import { updateWorkflow } from '../../../../../server/workflows';
const input = z.object({ expectedRevision: z.number().int().positive(), enabled: z.boolean(), idempotencyKey }).strict();
export const PUT = (request: Request, context: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  const id = z.enum(['purchase_confirmation', 'personalized_followup']).parse((await context.params).id);
  return updateWorkflow(principal, id, await body(request, input));
}, { role: 'manager', mutation: true });
