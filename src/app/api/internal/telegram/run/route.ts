import { handle } from '../../../../../server/http';
import { processHostedTelegram } from '../../../../../server/notifications/hosted-telegram';
export const GET = (request: Request) => handle(request, () => processHostedTelegram(request), { public: true });
export const maxDuration = 60;
