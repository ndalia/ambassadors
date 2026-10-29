import { AppError } from '../../../../server/errors';
import { portalRequest } from '../../../../server/portal';
import { getTelegramConnections } from '../../../../server/notifications/telegram-contacts';
export const GET = (request: Request) => portalRequest(request, principal => {
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || query.getAll('customerId').length !== 1 || !query.get('customerId')) throw new AppError('INVALID_INPUT', 'The displayed customer is required.');
  return getTelegramConnections(request, principal, query.get('customerId')!);
});
