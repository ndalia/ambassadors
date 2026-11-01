import { body, handle } from '../../../../../../../server/http';
import { commandRelationshipObjective, relationshipStartInput } from '../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const input = await body(request, relationshipStartInput);
  return commandRelationshipObjective(principal, (await context.params).id, { ...input, action: 'start' });
}, { role: 'staff', mutation: true });
