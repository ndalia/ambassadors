import { body, handle } from '../../../../../../../server/http';
import { commandRelationshipObjective, relationshipCheckInput } from '../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const input = await body(request, relationshipCheckInput);
  return commandRelationshipObjective(principal, (await context.params).id, { ...input, action: 'check' });
}, { role: 'staff', mutation: true });
