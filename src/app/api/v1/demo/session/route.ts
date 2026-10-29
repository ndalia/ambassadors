import { z } from 'zod';
import { assertLocalDemo, issueLocalCustomerSession } from '../../../../../server/auth';
import { body, handle } from '../../../../../server/http';

export async function POST(request: Request) {
  let cookie: string | undefined;
  const response = await handle(request, async () => {
    assertLocalDemo(request);
    const { persona } = await body(request, z.object({ persona: z.string() }));
    const session = await issueLocalCustomerSession(persona);
    cookie = session.cookie;
    return { actorId: session.principal.actorId, role: session.principal.role, customerId: session.principal.customerId, expiresAt: new Date(session.principal.expiresAt).toISOString(), simulated: true as const };
  }, { public: true });
  if (cookie) response.headers.set('Set-Cookie', cookie);
  return response;
}
