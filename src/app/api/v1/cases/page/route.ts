import { handle } from '../../../../../server/http';
import { getCasePage, parsePage } from '../../../../../server/repositories/pages';

export const GET = (request: Request) => handle(request, () => getCasePage(parsePage(request, 'cases')), { role: 'staff' });
