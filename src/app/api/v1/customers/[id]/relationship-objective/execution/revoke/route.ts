import { body, handle } from '../../../../../../../../server/http';
import { commandRelationshipObjective, relationshipExecutionRevokeInput } from '../../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const input = await body(request, relationshipExecutionRevokeInput);
  return commandRelationshipObjective(principal, (await context.params).id, { ...input, action: 'revoke_execution' });
}, { role: 'manager', mutation: true });
