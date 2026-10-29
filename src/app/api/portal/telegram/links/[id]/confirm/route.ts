import { body } from '../../../../../../../server/http';
import { portalRequest } from '../../../../../../../server/portal';
import { confirmTelegramLink, telegramConfirmInput } from '../../../../../../../server/notifications/telegram-contacts';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => portalRequest(request, async principal =>
  confirmTelegramLink(request, principal, (await context.params).id, await body(request, telegramConfirmInput)), true);
