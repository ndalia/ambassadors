import { handle } from '../../../../../server/http';
import { runRelationshipObjectiveTick } from '../../../../../server/agents/relationship-objective';
export const POST = (request: Request) => handle(request, () => runRelationshipObjectiveTick(request), { public: true });
// Private scheduled dispatch has its own credential; browser sessions grant no authority.
export const GET = POST;
export const maxDuration = 30;
