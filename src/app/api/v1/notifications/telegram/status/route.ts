import { handle } from '../../../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../../../server/notifications/local-outreach-http';
import { getLocalTelegramStatus } from '../../../../../../server/notifications/local-outreach-telegram';

export const GET = (request: Request) => handle(request, async () => {
  assertLocalOutreachRequest(request);
  return getLocalTelegramStatus(request);
});
