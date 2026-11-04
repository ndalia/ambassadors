import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TestPrincipal = { actorId: string; role: 'customer' | 'operator' | 'manager'; orgId: 'northline'; customerId?: string; expiresAt: number };

const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  hosted: true,
  principal: { actorId: 'manager_demo', role: 'manager' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60_000 } as TestPrincipal,
}));

vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/auth', () => ({
  isSupabaseAuthMode: () => m.hosted,
  resolvePrincipal: async () => m.principal,
  requireRole: () => undefined,
  assertSameOrigin: () => undefined,
}));

import { GET } from '../../src/app/api/v1/team/access/route';
import { POST } from '../../src/app/api/v1/team/access/disable/route';
import { AppError } from '../../src/server/errors';
import { disableTeamAccess, getTeamAccess } from '../../src/server/team-access';

const origin = 'https://invited.example.test';
const at = '2026-11-04T20:00:00.000Z';
const roster = {
  asOf: at,
  items: [{ actorId: 'operator_demo', role: 'operator', enabled: true, version: 1, createdAt: at, disabledAt: null }, { actorId: 'manager_demo', role: 'manager', enabled: true, version: 1, createdAt: at, disabledAt: null }],
  scope: 'single_workspace',
  mode: 'hosted',
} as const;
const receipt = { id: '11111111-1111-4111-8111-111111111111', actorId: 'operator_demo', enabled: false, version: 2, disabledAt: at, disabledBy: 'manager_demo', replayed: false } as const;

function request(method: 'GET' | 'POST', value?: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/v1/team/access${method === 'POST' ? '/disable' : ''}`, {
    method,
    headers: { ...(method === 'POST' ? { origin, 'content-type': 'application/json' } : {}), ...headers },
    ...(method === 'POST' ? { body: JSON.stringify(value) } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.hosted = true;
  m.principal = { actorId: 'manager_demo', role: 'manager', orgId: 'northline', expiresAt: Date.now() + 60_000 };
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_roster') ? roster : receipt);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'false');
});

afterEach(() => vi.unstubAllEnvs());

describe('hosted team access review', () => {
  it('returns only the fixed staff roster and no opaque Auth identity', async () => {
    const response = await GET(request('GET'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: roster });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(JSON.stringify(roster)).not.toContain('auth');
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_team_access_roster', { p_org: 'northline', p_actor: 'manager_demo' });
  });

  it('accepts a same-origin Manager disable and verifies the receipt identity', async () => {
    const input = { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'team-access-disable-001' };
    const response = await POST(request('POST', input));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: receipt });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_team_access_disable', { p_org: 'northline', p_actor: 'manager_demo', p_target_actor: 'operator_demo', p_expected_version: 1, p_key: input.idempotencyKey });
  });

  it('keeps an exact command replay a read-only RPC result', async () => {
    const input = { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'team-access-replay-001' };
    m.rpc.mockResolvedValue({ ...receipt, replayed: true });
    expect(await disableTeamAccess(m.principal, input)).toMatchObject({ actorId: 'operator_demo', disabledBy: 'manager_demo', replayed: true });
    expect(m.rpc).toHaveBeenCalledTimes(1);
  });

  it('denies customer/operator callers, local signed authority, wrong origins, and forged input before RPC', async () => {
    for (const principal of [
      { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60_000 },
      { actorId: 'maya', role: 'customer' as const, customerId: 'maya', orgId: 'northline' as const, expiresAt: Date.now() + 60_000 },
    ]) {
      m.principal = principal;
      expect((await GET(request('GET'))).status).toBe(403);
    }
    m.principal = { actorId: 'manager_demo', role: 'manager', orgId: 'northline', expiresAt: Date.now() + 60_000 };
    m.rpc.mockRejectedValueOnce(new AppError('UNAUTHORIZED', 'Only the Operator may be disabled.'));
    expect((await POST(request('POST', { actorId: 'manager_demo', expectedVersion: 1, idempotencyKey: 'team-access-bad-001' }))).status).toBe(403);
    m.rpc.mockClear();
    for (const value of [{}, { actorId: 'operator_demo', expectedVersion: 0, idempotencyKey: 'team-access-bad-002' }, { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'short' }, { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'team-access-bad-003', extra: true }]) expect((await POST(request('POST', value))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('reports local mode as not configured rather than pretending offboarding works', async () => {
    m.hosted = false;
    await expect(getTeamAccess(m.principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    await expect(disableTeamAccess(m.principal, { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'team-access-local-001' })).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('fails closed on malformed or forged SQL receipts', async () => {
    m.rpc.mockResolvedValue({ ...receipt, actorId: 'manager_demo' });
    await expect(disableTeamAccess(m.principal, { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'team-access-forged-001' })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.rpc.mockResolvedValue({ ...receipt, version: 1 });
    await expect(disableTeamAccess(m.principal, { actorId: 'operator_demo', expectedVersion: 1, idempotencyKey: 'team-access-forged-002' })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
