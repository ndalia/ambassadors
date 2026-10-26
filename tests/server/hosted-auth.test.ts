import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getDb: vi.fn(),
  isDbConfigured: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }));
vi.mock('../../src/server/db', () => ({ getDb: mocks.getDb, isDbConfigured: mocks.isDbConfigured, rpc: mocks.rpc }));

import { NextResponse } from 'next/server';
import { assertLocalDemo, assertSameOrigin, resolvePrincipal } from '../../src/server/auth';
import { handle } from '../../src/server/http';
import {
  clearHostedAuthCookies,
  getHostedAppOrigin,
  getHostedSession,
  HOSTED_ACCESS_COOKIE,
  HOSTED_REFRESH_COOKIE,
  logoutHostedSession,
  refreshHostedSession,
  setHostedAuthCookies,
  signInHostedUser,
} from '../../src/server/hosted-auth';
import { POST as loginRoute } from '../../src/app/api/v1/auth/login/route';
import { POST as logoutRoute } from '../../src/app/api/v1/auth/logout/route';
import { POST as refreshRoute } from '../../src/app/api/v1/auth/refresh/route';
import { GET as sessionRoute } from '../../src/app/api/v1/auth/session/route';

const authUserId = '11111111-1111-4111-8111-111111111111';
const authSessionId = '22222222-2222-4222-8222-222222222222';
const expiresAt = Math.floor(Date.now() / 1000) + 1800;

function makeClient(overrides: Record<string, unknown> = {}) {
  const auth = {
    getUser: vi.fn().mockResolvedValue({ data: { user: { id: authUserId } }, error: null }),
    getClaims: vi.fn().mockResolvedValue({ data: { claims: { sub: authUserId, session_id: authSessionId, exp: expiresAt } }, error: null }),
    signInWithPassword: vi.fn(),
    refreshSession: vi.fn(),
    admin: { signOut: vi.fn().mockResolvedValue({ error: null }) },
    ...overrides,
  };
  return { auth };
}

function request(cookie?: string, options: { method?: string; origin?: string; headers?: Record<string, string> } = {}) {
  const headers = new Headers(options.headers);
  if (cookie) headers.set('cookie', cookie);
  if (options.origin) headers.set('origin', options.origin);
  return new Request('http://internal.example/api/v1/resource', { method: options.method ?? 'GET', headers });
}

function setAuthBinding(binding = { actor_id: 'maya', role: 'customer', customer_id: 'maya', org_id: 'northline' }) {
  mocks.rpc.mockResolvedValue([binding]);
}

function session(accessToken = 'access-token', refreshToken = 'refresh-token') {
  return { access_token: accessToken, refresh_token: refreshToken, expires_at: expiresAt, user: { id: authUserId } };
}

beforeEach(() => {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
  vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'https://shop.example.test');
  vi.stubEnv('SUPABASE_URL', 'https://demo.supabase.co');
  vi.stubEnv('SUPABASE_PUBLISHABLE_KEY', 'publishable-test-key');
  vi.stubEnv('SUPABASE_ANON_KEY', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'server-only-test-key');
  mocks.createClient.mockReset();
  mocks.getDb.mockReset();
  mocks.isDbConfigured.mockReset().mockReturnValue(true);
  mocks.rpc.mockReset();
  mocks.getDb.mockReturnValue({ auth: { admin: { signOut: vi.fn().mockResolvedValue({ error: null }) } } });
});

afterEach(() => vi.unstubAllEnvs());

describe('hosted Supabase authentication', () => {
  it('requires a fixed HTTPS application origin and ignores Host as an identity source', () => {
    expect(getHostedAppOrigin()).toBe('https://shop.example.test');
    expect(() => assertSameOrigin(request(undefined, {
      method: 'POST',
      origin: 'https://attacker.example',
      headers: { host: 'shop.example.test' },
    }))).toThrow('same-origin');

    expect(() => assertSameOrigin(request(undefined, {
      method: 'POST',
      origin: 'https://shop.example.test',
      headers: { host: 'attacker.example', 'x-forwarded-host': 'attacker.example', 'sec-fetch-site': 'same-origin' },
    }))).not.toThrow();

    vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://public.example.test');
    expect(() => getHostedAppOrigin()).toThrow('fixed HTTPS origin');
  });

  it('disables local persona sessions when Supabase auth mode is explicit', () => {
    expect(() => assertLocalDemo(new Request('http://localhost/api/v1/demo/session', { method: 'GET' })))
      .toThrow('Local demo sessions are disabled');

    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
    expect(() => assertLocalDemo(new Request('http://localhost/api/v1/demo/session', { method: 'GET' }))).not.toThrow();
  });

  it('fails closed before public seeded reads when Supabase mode has no configured database', async () => {
    mocks.isDbConfigured.mockReturnValue(false);
    const action = vi.fn().mockResolvedValue({ source: 'seeded' });

    const response = await handle(request(), action, { public: true });
    const json = await response.json();

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ ok: false, error: { code: 'NOT_CONFIGURED' } });
    expect(action).not.toHaveBeenCalled();
  });

  it('rejects unknown explicit auth modes instead of falling back to local or public reads', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'production');
    mocks.isDbConfigured.mockReturnValue(false);
    const action = vi.fn().mockResolvedValue({ source: 'seeded' });

    const response = await handle(request(), action, { public: true });
    const json = await response.json();

    expect(response.status).toBe(503);
    expect(json).toMatchObject({ ok: false, error: { code: 'NOT_CONFIGURED' } });
    expect(action).not.toHaveBeenCalled();
  });

  it('keeps fixture-only public reads available in legacy local mode without a database', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
    mocks.isDbConfigured.mockReturnValue(false);
    const action = vi.fn().mockResolvedValue({ source: 'seeded' });

    const response = await handle(request(), action, { public: true });
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({ ok: true, data: { source: 'seeded' } });
    expect(response.headers.get('x-data-mode')).toBe('seeded');
    expect(action).toHaveBeenCalledOnce();
  });

  it('allows the fixed HTTP loopback app origin for hosted-auth development', () => {
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://localhost:3000');
    expect(getHostedAppOrigin()).toBe('http://localhost:3000');

    const response = NextResponse.json({ ok: true });
    setHostedAuthCookies(response, { accessToken: 'access-token', refreshToken: 'refresh-token', expiresAt: Date.now() + 60_000 });
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)).toMatchObject({ secure: false, httpOnly: true, path: '/api/v1' });
  });

  it('allows an HTTP loopback Supabase Auth backend during local development', async () => {
    vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://localhost:3000');
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:54321');
    const client = makeClient({ signInWithPassword: vi.fn().mockResolvedValue({ data: { session: session() }, error: null }) });
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();

    await signInHostedUser('maya@example.test', 'password-test');

    expect(mocks.createClient).toHaveBeenCalledWith('http://127.0.0.1:54321', 'publishable-test-key', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  });

  it('validates access tokens with Auth and resolves only the durable active binding', async () => {
    const client = makeClient();
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();

    const principal = await resolvePrincipal(request(`${HOSTED_ACCESS_COOKIE}=access-token`));

    expect(principal).toEqual({ actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: expiresAt * 1000 });
    expect(client.auth.getUser).toHaveBeenCalledWith('access-token');
    expect(client.auth.getClaims).toHaveBeenCalledWith('access-token');
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_resolve_auth_session', {
      p_auth_user_id: authUserId,
      p_session_id: authSessionId,
    });
  });

  it('rejects unmapped, wrong-tenant, and malformed-session tokens', async () => {
    const client = makeClient();
    mocks.createClient.mockReturnValue(client);
    mocks.rpc.mockResolvedValue([]);
    await expect(getHostedSession(request(`${HOSTED_ACCESS_COOKIE}=access-token`)))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    mocks.rpc.mockResolvedValue([{ actor_id: 'maya', role: 'customer', customer_id: 'maya', org_id: 'other' }]);
    await expect(getHostedSession(request(`${HOSTED_ACCESS_COOKIE}=access-token`)))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    client.auth.getClaims.mockResolvedValueOnce({ data: { claims: { sub: authUserId, session_id: 'not-a-session', exp: expiresAt } }, error: null });
    await expect(resolvePrincipal(request(`${HOSTED_ACCESS_COOKIE}=access-token`)))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('fails closed when Auth cannot validate the access token', async () => {
    const unavailable = Object.assign(new Error('provider detail must not escape'), { status: 503 });
    const client = makeClient({ getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: unavailable }) });
    mocks.createClient.mockReturnValue(client);

    await expect(resolvePrincipal(request(`${HOSTED_ACCESS_COOKIE}=access-token`)))
      .rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('signs in by password, maps the Auth user, and returns no tokens in the session DTO', async () => {
    const client = makeClient({ signInWithPassword: vi.fn().mockResolvedValue({ data: { session: session() }, error: null }) });
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();

    const issued = await signInHostedUser('maya@example.test', 'password-test');

    expect(issued.session).toEqual({ actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: expiresAt * 1000, simulated: false });
    expect(JSON.stringify(issued.session)).not.toContain('access-token');
    expect(JSON.stringify(issued.session)).not.toContain('refresh-token');
    expect(issued.cookies).toEqual({ accessToken: 'access-token', refreshToken: 'refresh-token', expiresAt: expiresAt * 1000 });
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'maya@example.test', password: 'password-test' });
  });

  it('uses a generic credential error instead of revealing Auth provider details', async () => {
    const providerError = Object.assign(new Error('No user found for the requested email.'), { status: 400 });
    const client = makeClient({ signInWithPassword: vi.fn().mockResolvedValue({ data: { session: null }, error: providerError }) });
    mocks.createClient.mockReturnValue(client);

    await expect(signInHostedUser('unknown@example.test', 'wrong-password'))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED', message: 'Email or password is incorrect.' });
  });

  it('rejects and revokes a valid Auth login with an unexpected local role binding', async () => {
    const client = makeClient({ signInWithPassword: vi.fn().mockResolvedValue({ data: { session: session() }, error: null }) });
    mocks.createClient.mockReturnValue(client);
    mocks.rpc.mockResolvedValue([{ actor_id: 'operator_demo', role: 'customer', customer_id: 'maya', org_id: 'northline' }]);
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.getDb.mockReturnValue({ auth: { admin: { signOut } } });

    await expect(signInHostedUser('operator@example.test', 'password-test'))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(signOut).toHaveBeenCalledWith('access-token', 'local');
  });

  it('rotates the refresh token and returns replacement cookies without returning either token in the DTO', async () => {
    const client = makeClient({ refreshSession: vi.fn().mockResolvedValue({ data: { session: session('new-access', 'new-refresh') }, error: null }) });
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();

    const refreshed = await refreshHostedSession(request(`${HOSTED_REFRESH_COOKIE}=old-refresh`));

    expect(client.auth.refreshSession).toHaveBeenCalledWith({ refresh_token: 'old-refresh' });
    expect(refreshed.session.actorId).toBe('maya');
    expect(JSON.stringify(refreshed.session)).not.toContain('new-access');
    expect(JSON.stringify(refreshed.session)).not.toContain('new-refresh');
    expect(refreshed.cookies).toMatchObject({ accessToken: 'new-access', refreshToken: 'new-refresh' });
  });

  it('refresh endpoint rotates both HTTP-only cookies and omits their values from JSON', async () => {
    const client = makeClient({ refreshSession: vi.fn().mockResolvedValue({ data: { session: session('new-access', 'new-refresh') }, error: null }) });
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();
    const req = new Request('https://shop.example.test/api/v1/auth/refresh', {
      method: 'POST',
      headers: { origin: 'https://shop.example.test', cookie: `${HOSTED_REFRESH_COOKIE}=old-refresh` },
    });

    const response = await refreshRoute(req);
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.data.actorId).toBe('maya');
    expect(JSON.stringify(json)).not.toContain('new-access');
    expect(JSON.stringify(json)).not.toContain('new-refresh');
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)?.value).toBe('new-access');
    expect(response.cookies.get(HOSTED_REFRESH_COOKIE)?.value).toBe('new-refresh');
  });

  it('session endpoint returns the active bound identity without exposing Auth claims or tokens', async () => {
    const client = makeClient();
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();
    const req = request(`${HOSTED_ACCESS_COOKIE}=access-token`);

    const response = await sessionRoute(req);
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.data).toEqual({ actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: expiresAt * 1000, simulated: false });
    expect(JSON.stringify(json)).not.toContain('session_id');
    expect(JSON.stringify(json)).not.toContain('access-token');
  });

  it('revokes only the current Supabase session on logout', async () => {
    const client = makeClient();
    mocks.createClient.mockReturnValue(client);
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.getDb.mockReturnValue({ auth: { admin: { signOut } } });

    await logoutHostedSession(request(`${HOSTED_ACCESS_COOKIE}=access-token; ${HOSTED_REFRESH_COOKIE}=refresh-token`));

    expect(client.auth.getUser).toHaveBeenCalledWith('access-token');
    expect(signOut).toHaveBeenCalledWith('access-token', 'local');
  });

  it('sets HTTP-only cookies on password login and keeps tokens out of the JSON response', async () => {
    const client = makeClient({ signInWithPassword: vi.fn().mockResolvedValue({ data: { session: session() }, error: null }) });
    mocks.createClient.mockReturnValue(client);
    setAuthBinding();
    const req = new Request('http://internal.example/api/v1/auth/login', {
      method: 'POST',
      headers: { origin: 'https://shop.example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'maya@example.test', password: 'password-test' }),
    });

    const response = await loginRoute(req);
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.data).toMatchObject({ actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', simulated: false });
    expect(JSON.stringify(json)).not.toContain('access-token');
    expect(JSON.stringify(json)).not.toContain('refresh-token');
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)).toMatchObject({ value: 'access-token', httpOnly: true, secure: true, sameSite: 'strict', path: '/api/v1' });
    expect(response.cookies.get(HOSTED_REFRESH_COOKIE)).toMatchObject({ value: 'refresh-token', httpOnly: true, secure: true, sameSite: 'strict', path: '/api/v1' });
  });

  it('rejects a cross-origin login before contacting Supabase', async () => {
    const req = new Request('https://shop.example.test/api/v1/auth/login', {
      method: 'POST',
      headers: { origin: 'https://attacker.example', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'maya@example.test', password: 'password-test' }),
    });

    const response = await loginRoute(req);

    expect(response.status).toBe(403);
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it('revokes then clears cookies on same-origin logout', async () => {
    const client = makeClient();
    mocks.createClient.mockReturnValue(client);
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.getDb.mockReturnValue({ auth: { admin: { signOut } } });
    const req = new Request('https://shop.example.test/api/v1/auth/logout', {
      method: 'POST',
      headers: {
        origin: 'https://shop.example.test',
        cookie: `${HOSTED_ACCESS_COOKIE}=access-token; ${HOSTED_REFRESH_COOKIE}=refresh-token`,
      },
    });

    const response = await logoutRoute(req);

    expect(response.status).toBe(200);
    expect(signOut).toHaveBeenCalledWith('access-token', 'local');
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)?.maxAge).toBe(0);
    expect(response.cookies.get(HOSTED_REFRESH_COOKIE)?.maxAge).toBe(0);
  });

  it('does not clear cookies when Auth has not confirmed session revocation', async () => {
    const client = makeClient();
    mocks.createClient.mockReturnValue(client);
    const signOutError = Object.assign(new Error('provider detail must not escape'), { status: 500 });
    mocks.getDb.mockReturnValue({ auth: { admin: { signOut: vi.fn().mockResolvedValue({ error: signOutError }) } } });
    const req = new Request('https://shop.example.test/api/v1/auth/logout', {
      method: 'POST',
      headers: { origin: 'https://shop.example.test', cookie: `${HOSTED_ACCESS_COOKIE}=access-token; ${HOSTED_REFRESH_COOKIE}=refresh-token` },
    });

    const response = await logoutRoute(req);
    const json = await response.json();

    expect(response.status).toBe(503);
    expect(json.error.message).not.toContain('provider detail');
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)).toBeUndefined();
    expect(response.cookies.get(HOSTED_REFRESH_COOKIE)).toBeUndefined();
  });

  it('sets host-only HTTP-only API cookies and clears them on logout', () => {
    const response = NextResponse.json({ ok: true });
    setHostedAuthCookies(response, { accessToken: 'access-token', refreshToken: 'refresh-token', expiresAt: Date.now() + 60_000 });

    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)).toMatchObject({ value: 'access-token', httpOnly: true, secure: true, sameSite: 'strict', path: '/api/v1' });
    expect(response.cookies.get(HOSTED_REFRESH_COOKIE)).toMatchObject({ value: 'refresh-token', httpOnly: true, secure: true, sameSite: 'strict', path: '/api/v1' });
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)).not.toHaveProperty('domain');

    clearHostedAuthCookies(response);
    expect(response.cookies.get(HOSTED_ACCESS_COOKIE)?.maxAge).toBe(0);
    expect(response.cookies.get(HOSTED_REFRESH_COOKIE)?.maxAge).toBe(0);
  });
});
