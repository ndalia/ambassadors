import { body, handle } from '../../../../../../../server/http';
import { commandRelationshipObjective, relationshipExecutionInput } from '../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const input = await body(request, relationshipExecutionInput);
  return commandRelationshipObjective(principal, (await context.params).id, { ...input, action: 'authorize_execution' });
}, { role: 'manager', mutation: true });
