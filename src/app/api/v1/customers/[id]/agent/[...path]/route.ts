import { z } from 'zod';
import { handle } from '../../../../../../../server/http';
import { staffAgentRequest } from '../../../../../../../server/agents/staff-agent';

type Context = { params: Promise<{ id: string; path: string[] }> };
async function execute(request: Request, context: Context, mutation = false) {
  return handle(request, async principal => {
    const { id, path } = await context.params;
    return staffAgentRequest(request, principal, z.string().min(1).max(128).parse(id), path);
  }, { role: 'staff', mutation });
}
export const GET = (request: Request, context: Context) => execute(request, context);
export const POST = (request: Request, context: Context) => execute(request, context, true);
