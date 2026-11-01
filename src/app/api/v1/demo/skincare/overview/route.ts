import { handle } from '../../../../../../server/http';
import { getSkincareOverview } from '../../../../../../server/skincare-demo';
export const GET = (request: Request) => handle(request, principal => getSkincareOverview(principal), { role: 'staff' });
