import { body, handle } from '../../../../../../../server/http';
import { commandRelationshipObjective, relationshipPlannerInput } from '../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const input = await body(request, relationshipPlannerInput);
  return commandRelationshipObjective(principal, (await context.params).id, { ...input, action: 'planner_mode' });
}, { role: 'manager', mutation: true });
