import { handle } from '../../../../../server/http';
import { runRelationshipObjectiveTick } from '../../../../../server/agents/relationship-objective';
export const POST = (request: Request) => handle(request, () => runRelationshipObjectiveTick(request), { public: true });
