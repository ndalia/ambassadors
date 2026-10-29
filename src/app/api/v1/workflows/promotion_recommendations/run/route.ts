import { z } from 'zod';
import { body, handle } from '../../../../../../server/http';
import { id, idempotencyKey } from '../../../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { runPromotionWorkflow } from '../../../../../../server/workflows';
const input = z.object({ customerId: id, idempotencyKey }).strict();
export const POST = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return runPromotionWorkflow(request, principal, await body(request, input));
}, { role: 'staff', mutation: true });
