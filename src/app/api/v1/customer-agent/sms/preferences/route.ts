import { handle } from '../../../../../../server/http';
import { getCustomerSmsPreferences } from '../../../../../../server/notifications/customer-sms';

export const GET = (request: Request) => handle(request, principal => getCustomerSmsPreferences(principal), { role: 'customer' });
