import { z } from 'zod';
import { assertLocalDemo } from '../../../../server/auth';
import { body, handle } from '../../../../server/http';
import { issuePortalSession } from '../../../../server/portal';
import { id } from '../../../../server/validation';

export async function POST(request: Request) {
  let cookie: string | undefined;
  const response = await handle(request, async () => {
    assertLocalDemo(request);
    const input = await body(request, z.object({ customerId: id }).strict());
    const session = await issuePortalSession(input.customerId);
    cookie = session.cookie;
    return { customerId: session.principal.customerId!, role: 'customer' as const, expiresAt: new Date(session.principal.expiresAt).toISOString(), simulated: true as const };
  }, { public: true, mutation: true });
  if (cookie) response.headers.set('Set-Cookie', cookie);
  return response;
}
