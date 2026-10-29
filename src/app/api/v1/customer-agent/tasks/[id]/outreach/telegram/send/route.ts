import { z } from 'zod';
import { customerAgentRequest, routeId, type TaskRouteContext } from '../../../../../../../../../server/agents/customer-agent-http';
import { body } from '../../../../../../../../../server/http';
import { idempotencyKey } from '../../../../../../../../../server/validation';
import { assertLocalOutreachRequest } from '../../../../../../../../../server/notifications/local-outreach-http';
import { sendLocalOutreachTelegram } from '../../../../../../../../../server/notifications/local-outreach-telegram';

const input = z.object({ expectedVersion: z.number().int().nonnegative().max(2_147_483_647), idempotencyKey }).strict();

export const POST = (request: Request, context: TaskRouteContext) => customerAgentRequest(request, async () => {
  assertLocalOutreachRequest(request);
  return sendLocalOutreachTelegram(request, await routeId(context), await body(request, input));
}, true);
