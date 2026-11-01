import { A2A_PROTOCOL_VERSION, Extensions, SSE_HEADERS, formatSSEErrorEvent, formatSSEEvent } from '@a2a-js/sdk';
import { ServerCallContext } from '@a2a-js/sdk/server';
import { A2AError, toJsonRpcError } from '@a2a-js/sdk/errors';
import { AppError } from '../../../server/errors';
import { isDbConfigured } from '../../../server/db';
import { getCustomer } from '../../../server/repositories/reads';
import { assertA2AGrantBindingEnabled, assertA2AGrantBindingReady, resolveExternalAgent } from '../../../server/policies/external-agent';
import { readBodyText } from '../../../server/http';
import { EXTERNAL_AGENT_CONTEXT_KEY } from '../../../server/protocols/a2a/recommendation-executor';
import { getA2AServer } from '../../../server/protocols/a2a/server';
import { publicRequestOrigin } from '../../../server/protocols/a2a/agent-card';

export const runtime = 'nodejs';

const MAX_BODY_BYTES = 64 * 1024;

function protocolError(id: unknown, code: number, message: string, status: number): Response {
  return Response.json({
    jsonrpc: '2.0',
    id: typeof id === 'string' || typeof id === 'number' || id === null ? id : null,
    error: { code, message },
  }, {
    status,
    headers: { 'A2A-Version': A2A_PROTOCOL_VERSION, 'Cache-Control': 'no-store' },
  });
}

function errorResponse(error: unknown): Response {
  if (error instanceof AppError && error.code === 'RATE_LIMITED') return Response.json({ error: error.message }, { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String((error.details as { retryAfterSeconds: number }).retryAfterSeconds) } });
  if (error instanceof AppError && error.code === 'UNAUTHORIZED') {
    return Response.json({ error: 'A valid unexpired demo delegation is required.' }, {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer', 'Cache-Control': 'no-store' },
    });
  }
  if (error instanceof AppError && error.code === 'NOT_CONFIGURED') {
    return Response.json({ error: 'External agent service is not configured.' }, {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (error instanceof AppError && error.code === 'INVALID_INPUT'
    && typeof error.details === 'object' && error.details !== null
    && 'maxBytes' in error.details) {
    return protocolError(null, -32600, 'A2A request body is too large.', 413);
  }
  return Response.json({ error: 'The A2A request could not be completed.' }, {
    status: 500,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function withTrustedTenant(body: string, orgId: string): { body: string | Record<string, unknown>; error?: Response } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { body };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { body: body };

  const request = parsed as Record<string, unknown>;
  if (!request.params || typeof request.params !== 'object' || Array.isArray(request.params)) return { body: request };

  const params = request.params as Record<string, unknown>;
  if (Object.hasOwn(params, 'tenant') && typeof params.tenant !== 'string') {
    return { body: request, error: protocolError(request.id, -32602, 'Invalid tenant scope.', 400) };
  }
  if (typeof params.tenant === 'string' && params.tenant !== orgId) {
    return { body: request, error: protocolError(request.id, -32000, 'Tenant scope is not available.', 403) };
  }
  return { body: { ...request, params: { ...params, tenant: orgId } } };
}

function isAsyncGenerator(value: unknown): value is AsyncGenerator<unknown, void, undefined> {
  return Boolean(value && typeof value === 'object' && Symbol.asyncIterator in value);
}

function streamResponse(
  events: AsyncGenerator<unknown, void, undefined>,
  extensionHeaders: Record<string, string>,
  requestId: string | number | null,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of events) controller.enqueue(encoder.encode(formatSSEEvent(event)));
      } catch (error) {
        const safeError = error instanceof A2AError ? error : new Error('Internal error.');
        controller.enqueue(encoder.encode(formatSSEErrorEvent({
          jsonrpc: '2.0', id: requestId, error: toJsonRpcError(safeError),
        })));
      } finally {
        controller.close();
      }
    },
    async cancel() {
      await events.return?.();
    },
  });
  return new Response(stream, {
    headers: { ...SSE_HEADERS, ...extensionHeaders, 'A2A-Version': A2A_PROTOCOL_VERSION, 'Cache-Control': 'no-store' },
  });
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertA2AGrantBindingEnabled();
    const principal = await resolveExternalAgent(request);
    await assertA2AGrantBindingReady(principal);
    if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The isolated demo database is required.');
    const customer = await getCustomer(principal.customerId);
    if (!customer || !customer.consented) {
      throw new AppError('UNAUTHORIZED', 'This demo customer profile is not available for agent access.');
    }
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return protocolError(null, -32600, 'Content-Type must be application/json.', 415);
    }
    const body = await readBodyText(request, MAX_BODY_BYTES);

    const scoped = withTrustedTenant(body, principal.orgId);
    if (scoped.error) return scoped.error;

    const context = new ServerCallContext({
      // The TaskStore scopes snapshots to this authenticated actor and customer.
      user: { isAuthenticated: true, userName: `${principal.actorId}:${principal.customerId}` },
      requestedVersion: request.headers.get('A2A-Version') ?? A2A_PROTOCOL_VERSION,
      requestedExtensions: Extensions.parseServiceParameter(request.headers.get('A2A-Extensions') ?? undefined),
      state: new Map([[EXTERNAL_AGENT_CONTEXT_KEY, principal]]),
    });
    const { transport } = getA2AServer(publicRequestOrigin(request));
    const result = await transport.handle(scoped.body, context);
    const extensionHeaders: Record<string, string> = context.activatedExtensions?.length
      ? { 'A2A-Extensions': Extensions.toServiceParameter(context.activatedExtensions) }
      : {};
    const id = typeof scoped.body === 'object' ? scoped.body.id : null;
    const requestId = typeof id === 'string' || typeof id === 'number' ? id : null;
    return isAsyncGenerator(result)
      ? streamResponse(result, extensionHeaders, requestId)
      : Response.json(result, { headers: { ...extensionHeaders, 'A2A-Version': A2A_PROTOCOL_VERSION, 'Cache-Control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
