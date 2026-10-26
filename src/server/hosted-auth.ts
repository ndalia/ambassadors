import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { AppError } from './errors';
import { getDb, rpc } from './db';
import type { Principal, Role } from './auth';

if (typeof window !== 'undefined') throw new Error('Hosted authentication is server-only');

export const HOSTED_ACCESS_COOKIE = 'ambassadors_auth_access';
export const HOSTED_REFRESH_COOKIE = 'ambassadors_auth_refresh';

export type HostedAuthSession = {
  actorId: string;
  role: Role;
  customerId?: string;
  orgId: 'northline';
  expiresAt: number;
  simulated: false;
};

export type HostedAuthCookies = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

type AuthBinding = {
  actor_id: string;
  role: string;
  customer_id: string | null;
  org_id: string;
};

type VerifiedToken = {
  userId: string;
  sessionId: string;
  expiresAt: number;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const customerActors = new Set(['maya', 'jordan', 'priya']);
const staffActors: Record<string, Role> = { operator_demo: 'operator', manager_demo: 'manager' };

function requireSupabaseMode(): void {
  if (process.env.AMBASSADORS_AUTH_MODE?.trim().toLowerCase() !== 'supabase') {
    throw new AppError('NOT_CONFIGURED', 'Hosted authentication is disabled.');
  }
}

function loopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname.toLowerCase());
}

export function getHostedAppOrigin(): string {
  const configured = process.env.AMBASSADORS_APP_ORIGIN;
  if (!configured) throw new AppError('NOT_CONFIGURED', 'A fixed application origin is required for hosted authentication.');
  let origin: URL;
  try { origin = new URL(configured); }
  catch { throw new AppError('NOT_CONFIGURED', 'The configured application origin is invalid.'); }
  const isLoopback = loopback(origin.hostname);
  if ((origin.protocol !== 'https:' && !(origin.protocol === 'http:' && isLoopback))
    || origin.username || origin.password || (origin.pathname !== '/' && origin.pathname !== '')
    || origin.search || origin.hash) {
    throw new AppError('NOT_CONFIGURED', 'The application origin must be a fixed HTTPS origin, except for loopback development.');
  }
  return origin.origin;
}

function authClient(): SupabaseClient {
  const supabaseUrl = process.env.SUPABASE_URL;
  const publicKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !publicKey) throw new AppError('NOT_CONFIGURED', 'Hosted authentication is not configured.');
  let url: URL;
  try { url = new URL(supabaseUrl); }
  catch { throw new AppError('NOT_CONFIGURED', 'Hosted authentication is not configured.'); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url.hostname))) {
    throw new AppError('NOT_CONFIGURED', 'Hosted authentication requires HTTPS.');
  }
  return createClient(supabaseUrl, publicKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function cookieValue(request: Request, name: string): string | undefined {
  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value || undefined;
  }
  return undefined;
}

function sessionCookies(request: Request): { accessToken?: string; refreshToken?: string } {
  return {
    accessToken: cookieValue(request, HOSTED_ACCESS_COOKIE),
    refreshToken: cookieValue(request, HOSTED_REFRESH_COOKIE),
  };
}

function authFailure(error: unknown, fallback: 'unauthorized' | 'unavailable' = 'unauthorized'): never {
  const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
  if (status === undefined || status >= 500) {
    throw new AppError('NOT_CONFIGURED', 'Hosted authentication is temporarily unavailable.');
  }
  if (fallback === 'unavailable') throw new AppError('NOT_CONFIGURED', 'Hosted authentication is temporarily unavailable.');
  throw new AppError('UNAUTHORIZED', 'The hosted session is invalid or expired.');
}

async function verifyToken(accessToken: string, client = authClient()): Promise<VerifiedToken> {
  const { data: userData, error: userError } = await client.auth.getUser(accessToken);
  if (userError || !userData.user) authFailure(userError);

  const { data: claimData, error: claimError } = await client.auth.getClaims(accessToken);
  if (claimError || !claimData?.claims) authFailure(claimError);
  const claims = claimData.claims as Record<string, unknown>;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (claims.sub !== userData.user.id || typeof claims.session_id !== 'string' || !uuid.test(claims.session_id)
    || typeof claims.exp !== 'number' || claims.exp <= nowSeconds) {
    throw new AppError('UNAUTHORIZED', 'The hosted session is invalid or expired.');
  }
  return { userId: userData.user.id, sessionId: claims.session_id, expiresAt: claims.exp * 1000 };
}

function principalFromBinding(binding: AuthBinding, expiresAt: number): Principal {
  const role = binding.role;
  if (binding.org_id !== 'northline' || !binding.actor_id) throw new AppError('UNAUTHORIZED', 'This account is not authorized for Northline.');

  if (role === 'customer' && customerActors.has(binding.actor_id) && binding.customer_id === binding.actor_id) {
    return { actorId: binding.actor_id, role, customerId: binding.customer_id, orgId: 'northline', expiresAt };
  }
  if ((role === 'operator' || role === 'manager') && staffActors[binding.actor_id] === role && binding.customer_id === null) {
    return { actorId: binding.actor_id, role, orgId: 'northline', expiresAt };
  }
  throw new AppError('UNAUTHORIZED', 'This account is not authorized for Northline.');
}

async function principalForToken(accessToken: string, client = authClient()): Promise<Principal> {
  const verified = await verifyToken(accessToken, client);
  const rows = await rpc<AuthBinding[]>('ambassadors_resolve_auth_session', {
    p_auth_user_id: verified.userId,
    p_session_id: verified.sessionId,
  });
  if (!Array.isArray(rows) || rows.length !== 1) throw new AppError('UNAUTHORIZED', 'This account has no active Northline authorization.');
  return principalFromBinding(rows[0], verified.expiresAt);
}

export function hostedAuthSession(principal: Principal): HostedAuthSession {
  return {
    actorId: principal.actorId,
    role: principal.role,
    ...(principal.customerId ? { customerId: principal.customerId } : {}),
    orgId: 'northline',
    expiresAt: principal.expiresAt,
    simulated: false,
  };
}

function cookiePair(session: { access_token: string; refresh_token: string; expires_at?: number }, expiresAt: number): HostedAuthCookies {
  return { accessToken: session.access_token, refreshToken: session.refresh_token, expiresAt: session.expires_at ? session.expires_at * 1000 : expiresAt };
}

async function bindNewSession(session: { access_token: string; refresh_token: string; expires_at?: number }, client: SupabaseClient) {
  try {
    const principal = await principalForToken(session.access_token, client);
    return { session: hostedAuthSession(principal), cookies: cookiePair(session, principal.expiresAt) };
  } catch (error) {
    try { await getAdminClient().auth.admin.signOut(session.access_token, 'local'); }
    catch { /* Do not issue cookies if the account cannot be mapped. */ }
    throw error;
  }
}

function getAdminClient(): SupabaseClient {
  return getDb();
}

export async function signInHostedUser(email: string, password: string) {
  requireSupabaseMode();
  getHostedAppOrigin();
  const client = authClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) {
    const status = error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    if (status === undefined || status >= 500) authFailure(error, 'unavailable');
    throw new AppError('UNAUTHORIZED', 'Email or password is incorrect.');
  }
  return bindNewSession(data.session, client);
}

export async function refreshHostedSession(request: Request) {
  requireSupabaseMode();
  getHostedAppOrigin();
  const refreshToken = sessionCookies(request).refreshToken;
  if (!refreshToken) throw new AppError('UNAUTHORIZED', 'The hosted session is invalid or expired.');
  const client = authClient();
  const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session) authFailure(error);
  return bindNewSession(data.session, client);
}

export async function getHostedSession(request: Request): Promise<HostedAuthSession> {
  requireSupabaseMode();
  getHostedAppOrigin();
  const accessToken = sessionCookies(request).accessToken;
  if (!accessToken) throw new AppError('UNAUTHORIZED', 'A hosted session is required.');
  return hostedAuthSession(await principalForToken(accessToken));
}

export async function resolveHostedPrincipal(request: Request): Promise<Principal> {
  requireSupabaseMode();
  getHostedAppOrigin();
  const accessToken = sessionCookies(request).accessToken;
  if (!accessToken) throw new AppError('UNAUTHORIZED', 'A hosted session is required.');
  return principalForToken(accessToken);
}

async function tryRefreshForLogout(client: SupabaseClient, refreshToken: string) {
  const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
  if (error || !data.session) {
    const status = error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    if (status === 400 || status === 401 || status === 404) return undefined;
    authFailure(error, 'unavailable');
  }
  return data.session.access_token;
}

export async function logoutHostedSession(request: Request): Promise<void> {
  requireSupabaseMode();
  getHostedAppOrigin();
  const { accessToken, refreshToken } = sessionCookies(request);
  if (!accessToken && !refreshToken) return;
  const client = authClient();
  let token = accessToken;
  if (token) {
    try { await verifyToken(token, client); }
    catch (error) {
      if (!(error instanceof AppError) || error.code !== 'UNAUTHORIZED') throw error;
      token = undefined;
    }
  }
  if (!token && refreshToken) token = await tryRefreshForLogout(client, refreshToken);
  if (!token) return;
  const { error } = await getAdminClient().auth.admin.signOut(token, 'local');
  if (error) {
    const status = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    if (status === 401 || status === 404) return;
    authFailure(error, 'unavailable');
  }
}

function cookieOptions(allowMissingOrigin = false) {
  let secure: boolean;
  try { secure = new URL(getHostedAppOrigin()).protocol === 'https:'; }
  catch (error) {
    if (!allowMissingOrigin) throw error;
    secure = process.env.AMBASSADORS_APP_ORIGIN?.trim().toLowerCase().startsWith('https://') ?? false;
  }
  return { httpOnly: true, secure, sameSite: 'strict' as const, path: '/api/v1' };
}

export function setHostedAuthCookies(response: NextResponse, cookies: HostedAuthCookies): NextResponse {
  const options = cookieOptions();
  const maxAge = Math.max(0, Math.floor((cookies.expiresAt - Date.now()) / 1000));
  response.cookies.set(HOSTED_ACCESS_COOKIE, cookies.accessToken, { ...options, maxAge });
  response.cookies.set(HOSTED_REFRESH_COOKIE, cookies.refreshToken, options);
  return response;
}

export function clearHostedAuthCookies(response: NextResponse): NextResponse {
  const options = cookieOptions(true);
  const expired = { ...options, maxAge: 0, expires: new Date(0) };
  response.cookies.set(HOSTED_ACCESS_COOKIE, '', expired);
  response.cookies.set(HOSTED_REFRESH_COOKIE, '', expired);
  return response;
}
