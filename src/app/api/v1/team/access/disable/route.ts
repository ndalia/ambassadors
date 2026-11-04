import { body, handle } from '../../../../../../server/http';
import { disableTeamAccess, teamAccessDisableInput } from '../../../../../../server/team-access';

export const POST = (request: Request) => handle(request, async principal => {
  return disableTeamAccess(principal, await body(request, teamAccessDisableInput));
}, { role: 'manager', mutation: true });
