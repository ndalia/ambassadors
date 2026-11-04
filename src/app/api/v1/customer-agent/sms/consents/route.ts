import { body, handle } from '../../../../../../server/http';
import { grantCustomerSmsConsent } from '../../../../../../server/notifications/customer-sms';
import type { GrantCustomerSmsConsentInput } from '../../../../../../contracts/portal-sms';
import { z } from 'zod';

const input = z.object({ contactId: z.uuid(), expiresInSeconds: z.number().int().min(60).max(3600), idempotencyKey: z.string().trim().min(8).max(160) }).strict();

export const POST = (request: Request) => handle(request, async principal => {
  return grantCustomerSmsConsent(principal, await body<GrantCustomerSmsConsentInput>(request, input));
}, { role: 'customer', mutation: true });
