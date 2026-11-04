import { handle } from '../../../../../server/http';
import { getTeamAccess } from '../../../../../server/team-access';

export const GET = (request: Request) => handle(request, principal => getTeamAccess(principal), { role: 'manager' });
