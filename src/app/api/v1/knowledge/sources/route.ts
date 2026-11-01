import { handle } from '../../../../../server/http';
import { getKnowledgeSources } from '../../../../../server/agents/relationship-knowledge';
export const GET = (request: Request) => handle(request, principal => getKnowledgeSources(principal, request.url), { role: 'staff' });
