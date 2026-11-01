import { NextResponse } from 'next/server';
import { ZodError, type ZodType } from 'zod';
import type { Result } from '../contracts';
import { isSupabaseAuthMode, resolvePrincipal, requireRole, assertSameOrigin, type Principal, type Role } from './auth';
import { isDbConfigured } from './db';
import { AppError } from './errors';
import { assertHostedRuntimeReady, hostedPilotEnabled } from './runtime';
import { enforceHostedRateLimit, hostedLimitPolicy } from './hosted-rate-limit';
export { AppError } from './errors';

const statuses: Record<string, number> = { NOT_CONFIGURED: 503, NOT_FOUND: 404, INVALID_INPUT: 400, UNAUTHORIZED: 403, CONSENT_REQUIRED: 403, INSUFFICIENT_STOCK: 409, STORE_FULFILLMENT_RULE_MISSING: 409, APPROVAL_REQUIRED: 403, CONFLICT: 409, IDEMPOTENCY_REPLAY: 409, RATE_LIMITED: 429 };

export async function readBodyText(request: Request, limit = 16_384): Promise<string> {
  if (Number(request.headers.get('content-length') || 0) > limit) throw new AppError('INVALID_INPUT', 'Request is too large.', { maxBytes: limit });
  const reader = request.body?.getReader();
  if (!reader) throw new AppError('INVALID_INPUT', 'A JSON body is required.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new AppError('INVALID_INPUT', 'Request is too large.', { maxBytes: limit });
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

export async function body<T>(request: Request, schema: ZodType<T>): Promise<T> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new AppError('INVALID_INPUT', 'Use application/json.');
  const text = await readBodyText(request);
  try { return schema.parse(JSON.parse(text)); }
  catch (error) {
    if (error instanceof ZodError || error instanceof SyntaxError) throw new AppError('INVALID_INPUT', 'Request body does not match the endpoint contract.');
    throw error;
  }
}

export async function handle<T>(request: Request, action: (principal: Principal) => Promise<T>, options: { role?: Role | 'staff'; mutation?: boolean; public?: boolean; successStatus?: (data: T) => number } = {}): Promise<NextResponse<Result<T>>> {
  try {
    const supabaseAuthMode = isSupabaseAuthMode();
    if (options.mutation) assertSameOrigin(request);
    if (supabaseAuthMode && !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Hosted authentication requires the configured demo database.');
    if (options.mutation && !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'No demo database is configured; writes are disabled.');
    const limitPolicy = hostedLimitPolicy(new URL(request.url).pathname);
    if (supabaseAuthMode && limitPolicy && ['auth_login', 'auth_refresh', 'integration'].includes(limitPolicy)) await enforceHostedRateLimit(limitPolicy);
    const requiresSession = !options.public && (supabaseAuthMode || isDbConfigured() || options.mutation);
    const principal = requiresSession ? await resolvePrincipal(request) : undefined;
    if (principal && options.role) requireRole(principal, options.role);
    if (supabaseAuthMode && limitPolicy && !['auth_login', 'auth_refresh', 'integration'].includes(limitPolicy)) await enforceHostedRateLimit(limitPolicy, principal?.actorId);
    if (supabaseAuthMode && principal && hostedPilotEnabled()) await assertHostedRuntimeReady();
    const data = await action(principal as Principal);
    return NextResponse.json({ ok: true, data }, { status: options.successStatus?.(data) || 200, headers: { 'X-Data-Mode': isDbConfigured() ? 'live_demo' : 'seeded', 'Cache-Control': 'no-store' } });
  } catch (error) {
    const typed = error instanceof AppError ? error : error instanceof ZodError ? new AppError('INVALID_INPUT', 'The resource ID is invalid.') : new AppError('INTERNAL_ERROR', 'The action could not be completed.');
    return NextResponse.json({ ok: false, error: { code: typed.code, message: typed.message, ...(typed.details === undefined ? {} : { details: typed.details }) } }, { status: statuses[typed.code] || 500, headers: { 'Cache-Control': 'no-store', ...(typed.code === 'RATE_LIMITED' ? { 'Retry-After': String((typed.details as { retryAfterSeconds: number }).retryAfterSeconds) } : {}) } });
  }
}
