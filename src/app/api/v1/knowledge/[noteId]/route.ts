import { handle } from '../../../../../server/http';
import { getKnowledgeDetail } from '../../../../../server/agents/relationship-knowledge';
type Context = { params: Promise<{ noteId: string }> };
export const GET = (request: Request, context: Context) => handle(request, async principal => getKnowledgeDetail(principal, (await context.params).noteId, request.url), { role: 'staff' });
