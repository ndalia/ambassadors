import { handle } from '../../../../../server/http';
import { getPlaybookPage, parsePage } from '../../../../../server/repositories/pages';

export const GET = (request: Request) => handle(request, () => getPlaybookPage(parsePage(request, 'playbooks')), { role: 'staff' });
