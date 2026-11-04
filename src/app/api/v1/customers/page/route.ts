import { handle } from '../../../../../server/http';
import { getCustomerPage, parsePage } from '../../../../../server/repositories/pages';

export const GET = (request: Request) => handle(request, () => getCustomerPage(parsePage(request, 'customers')), { role: 'staff' });
