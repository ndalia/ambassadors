import { handle } from '../../../../../server/http';
import { refreshHostedSession, setHostedAuthCookies, type HostedAuthCookies } from '../../../../../server/hosted-auth';

export async function POST(request: Request) {
  let cookies: HostedAuthCookies | undefined;
  const response = await handle(request, async () => {
    const result = await refreshHostedSession(request);
    cookies = result.cookies;
    return result.session;
  }, { mutation: true, public: true });

  return cookies ? setHostedAuthCookies(response, cookies) : response;
}
