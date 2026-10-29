import { body } from '../../../../../server/http';
import { portalRequest } from '../../../../../server/portal';
import { issueTelegramLink, telegramBrowserCookie, telegramIssueInput } from '../../../../../server/notifications/telegram-contacts';
export const POST = async (request: Request) => {
  const binding = telegramBrowserCookie(request);
  const response = await portalRequest(request, async principal => issueTelegramLink(principal, await body(request, telegramIssueInput), binding), true);
  if (response.ok && binding.setCookie) response.headers.append('Set-Cookie', binding.setCookie);
  return response;
};
