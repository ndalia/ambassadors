import { handle } from '../../../../../../server/http';
import { getRelationshipObjective } from '../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const GET = (request: Request, context: Context) => handle(request, async principal =>
  getRelationshipObjective(principal, (await context.params).id), { role: 'staff' });
