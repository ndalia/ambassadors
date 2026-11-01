import { body, handle } from '../../../../../../server/http';
import { commandKnowledge, retractKnowledgeInput } from '../../../../../../server/agents/relationship-knowledge';
type Context = { params: Promise<{ noteId: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => commandKnowledge(principal, { action: 'retract', noteId: (await context.params).noteId, input: await body(request, retractKnowledgeInput) }), { role: 'manager', mutation: true });
