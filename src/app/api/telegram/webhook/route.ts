import { handle } from '../../../../server/http';
import { ingestHostedTelegram } from '../../../../server/notifications/hosted-telegram';
export const POST = (request: Request) => handle(request, () => ingestHostedTelegram(request), { public: true });
export const maxDuration = 10;
