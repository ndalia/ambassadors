import { body, handle } from '../../../../../../../../server/http';
import { revokeCustomerSmsConsent } from '../../../../../../../../server/notifications/customer-sms';
import { routeId, type TaskRouteContext } from '../../../../../../../../server/agents/customer-agent-http';
import type { RevokeCustomerSmsConsentInput } from '../../../../../../../../contracts/portal-sms';
import { z } from 'zod';

const input = z.object({ idempotencyKey: z.string().trim().min(8).max(160) }).strict();

export const POST = (request: Request, context: TaskRouteContext) => handle(request, async principal => {
  return revokeCustomerSmsConsent(principal, {
    consentId: await routeId(context),
    ...(await body<Pick<RevokeCustomerSmsConsentInput, 'idempotencyKey'>>(request, input)),
  });
}, { role: 'customer', mutation: true });
