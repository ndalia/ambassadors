import { body, handle } from '../../../../../../../../../server/http';
import { commandRelationshipObjective, relationshipDecisionInput } from '../../../../../../../../../server/agents/relationship-objective';
type Context = { params: Promise<{ id: string; proposalId: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => {
  const { decision, ...input } = await body(request, relationshipDecisionInput);
  const { id, proposalId } = await context.params;
  return commandRelationshipObjective(principal, id, { ...input, action: decision, proposalId });
}, { role: 'staff', mutation: true });
