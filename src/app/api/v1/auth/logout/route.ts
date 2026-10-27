import { handle } from '../../../../../server/http';
import { clearHostedAuthCookies, logoutHostedSession } from '../../../../../server/hosted-auth';

export async function POST(request: Request) {
  const response = await handle(request, async () => {
    await logoutHostedSession(request);
    return { signedOut: true as const };
  }, { mutation: true, public: true });

  return response.ok ? clearHostedAuthCookies(response) : response;
}
