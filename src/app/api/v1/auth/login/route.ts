import { z } from 'zod';
import { body, handle } from '../../../../../server/http';
import { setHostedAuthCookies, signInHostedUser, type HostedAuthCookies } from '../../../../../server/hosted-auth';

const loginSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(1024),
}).strict();

export async function POST(request: Request) {
  let cookies: HostedAuthCookies | undefined;
  const response = await handle(request, async () => {
    const input = await body(request, loginSchema);
    const result = await signInHostedUser(input.email, input.password);
    cookies = result.cookies;
    return result.session;
  }, { mutation: true, public: true });

  return cookies ? setHostedAuthCookies(response, cookies) : response;
}
