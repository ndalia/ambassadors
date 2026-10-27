import { handle } from '../../../../../server/http';
import { getHostedSession } from '../../../../../server/hosted-auth';

export async function GET(request: Request) {
  return handle(request, async () => getHostedSession(request), { public: true });
}
