import { body, handle } from '../../../../../../../server/http';
import { commandRelationshipObjective, relationshipControlInput } from '../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const input = await body(request, relationshipControlInput);
  return commandRelationshipObjective(principal, (await context.params).id, input);
}, { role: 'staff', mutation: true });
