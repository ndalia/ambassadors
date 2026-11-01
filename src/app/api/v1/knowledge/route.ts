import { body, handle } from '../../../../server/http';
import { commandKnowledge, listKnowledge, proposeKnowledgeInput } from '../../../../server/agents/relationship-knowledge';
export const GET = (request: Request) => handle(request, principal => listKnowledge(principal, request.url), { role: 'staff' });
export const POST = (request: Request) => handle(request, async principal => commandKnowledge(principal, { action: 'propose', input: await body(request, proposeKnowledgeInput) }), { role: 'operator', mutation: true });
