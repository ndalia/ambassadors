import { AppError } from '../../../../../../server/errors';
import { createConfiguredTwilioWebhooks, smsRouteError } from '../../../../../../server/notifications/runtime';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const webhooks = createConfiguredTwilioWebhooks();
    if (!webhooks) throw new AppError('NOT_CONFIGURED', 'Twilio SMS callbacks are disabled.');
    return await webhooks.inbound(request);
  } catch (error) { return smsRouteError(error); }
}
