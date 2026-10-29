import { body } from '../../../../../../../server/http';
import { portalRequest } from '../../../../../../../server/portal';
import { changeTelegramContact, telegramPurposeInput } from '../../../../../../../server/notifications/telegram-contacts';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => portalRequest(request, async principal =>
  changeTelegramContact(request, principal, (await context.params).id, 'purpose', await body(request, telegramPurposeInput)), true);
