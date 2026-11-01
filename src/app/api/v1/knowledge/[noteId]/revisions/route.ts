import { body, handle } from '../../../../../../server/http';
import { commandKnowledge, correctKnowledgeInput } from '../../../../../../server/agents/relationship-knowledge';
type Context = { params: Promise<{ noteId: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => commandKnowledge(principal, { action: 'correct', noteId: (await context.params).noteId, input: await body(request, correctKnowledgeInput) }), { role: 'operator', mutation: true });
