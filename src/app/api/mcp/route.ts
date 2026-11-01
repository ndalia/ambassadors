import { createMcpHandler } from '@modelcontextprotocol/server';
import { getDb } from '../../../server/db';
import { AppError } from '../../../server/errors';
import { resolveExternalAgent } from '../../../server/policies/external-agent';
import { createMcpServer } from '../../../server/protocols/mcp/server';
import { getCustomer } from '../../../server/repositories/reads';

export const runtime = 'nodejs';

async function route(request: Request): Promise<Response> {
  try {
    const principal = await resolveExternalAgent(request);
    getDb();
    const customer = await getCustomer(principal.customerId);
    if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'The delegated customer is unavailable or has withdrawn consent.');
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    const handler = createMcpHandler(() => createMcpServer(principal), { legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: 16_384 });
    try { return await handler.fetch(request); }
    finally { await handler.close(); }
  } catch (error) {
    const typed = error instanceof AppError ? error : new AppError('INTERNAL_ERROR', 'MCP request could not complete.');
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: typed.message, data: { code: typed.code } } }, {
      status: typed.code === 'RATE_LIMITED' ? 429 : typed.code === 'NOT_CONFIGURED' ? 503 : typed.code === 'UNAUTHORIZED' ? 401 : 500,
      headers: { 'Cache-Control': 'no-store', ...(typed.code === 'RATE_LIMITED' ? { 'Retry-After': String((typed.details as { retryAfterSeconds: number }).retryAfterSeconds) } : {}), ...(typed.code === 'UNAUTHORIZED' ? { 'WWW-Authenticate': 'Bearer' } : {}) },
    });
  }
}
export const POST = route;
export const GET = route;
export const DELETE = route;
