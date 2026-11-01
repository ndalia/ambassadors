import { body, handle } from '../../../../../../../../server/http';
import { commandKnowledge, reviewKnowledgeInput } from '../../../../../../../../server/agents/relationship-knowledge';
type Context = { params: Promise<{ noteId: string; revisionId: string }> };
export const POST = (request: Request, context: Context) => handle(request, async principal => commandKnowledge(principal, { action: 'review', ...await context.params, input: await body(request, reviewKnowledgeInput) }), { role: 'manager', mutation: true });
