import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc, isDbConfigured: () => true, ORG_ID: 'northline', getDb: vi.fn() }));
import { issueSession } from '../../src/server/auth';
import { GET } from '../../src/app/api/v1/customers/[id]/relationship-objective/route';
import { POST as start } from '../../src/app/api/v1/customers/[id]/relationship-objective/start/route';
import { POST as check } from '../../src/app/api/v1/customers/[id]/relationship-objective/check/route';
import { POST as control } from '../../src/app/api/v1/customers/[id]/relationship-objective/control/route';
import { POST as decision } from '../../src/app/api/v1/customers/[id]/relationship-objective/proposals/[proposalId]/decision/route';
import { POST as tick } from '../../src/app/api/internal/relationship-agent/run/route';
const origin = 'http://127.0.0.1:3016';
const objectiveId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const proposalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const token = 'relationship-worker-private-token-12345678';
const params = { params: Promise.resolve({ id: 'maya' }) };
const base = { expectedActorId: 'operator_demo', idempotencyKey: 'relationship-route-key' };
const versioned = { ...base, objectiveId, expectedVersion: 1 };
function request(path: string, input?: unknown, persona = 'operator_demo', extra: Record<string, string> = {}) {
  return new Request(`${origin}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { cookie: issueSession(persona).cookie, origin, 'content-type': 'application/json', ...extra }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
}
function workspace() {
  return { customerId: 'maya', brain: { customer: { profile: { id: 'maya' } }, fingerprint: 'fingerprint' }, objective: null, proposal: null, history: [], historyLimit: 20, runtime: { enabled: false, lastWorkerCheckAt: null } };
}
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv('AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED', 'false'); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'session-private-secret-at-least-32-characters');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'true');
  vi.stubEnv('AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN', token); vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'false');
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === 'ambassadors_relationship_workspace') return workspace();
    if (name === 'ambassadors_relationship_due_tick') return { processed: false };
    return { id: proposalId, action: args.p_action, objectiveId, customerId: args.p_customer, actorId: args.p_actor, idempotencyKey: args.p_key,
      version: args.p_action === 'start' ? 1 : 2, createdAt: '2026-11-01T00:00:00Z' };
  });
});
afterEach(() => vi.unstubAllEnvs());
describe('relationship objective staff routes', () => {
  it('does not allow customers or anonymous callers to observe staff care context', async () => {
    expect((await GET(request('/api/v1/customers/maya/relationship-objective', undefined, 'maya'), params)).status).toBe(403);
    expect((await GET(new Request(`${origin}/api/v1/customers/maya/relationship-objective`), params)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('returns canonical context to staff without a mutation', async () => {
    const response = await GET(request('/api/v1/customers/maya/relationship-objective'), params);
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_relationship_workspace', { p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya' });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
  it.each([start, check, control])('rejects a changed actor before any RPC %#', async route => {
    const input = route === start ? base : route === control ? { ...versioned, action: 'pause' } : versioned;
    expect((await route(request('/mutation', input, 'manager_demo'), params)).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('fences proposal decisions after a role switch as well', async () => {
    const response = await decision(request('/decision', { ...versioned, decision: 'reviewed' }, 'manager_demo'), { params: Promise.resolve({ id: 'maya', proposalId }) });
    expect(response.status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('requires explicit same-origin staff action', async () => {
    for (const originValue of ['', 'https://evil.invalid']) {
      expect((await start(request('/start', base, 'operator_demo', { origin: originValue }), params)).status).toBe(403);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('rejects extra authority/budget fields before persistence', async () => {
    expect((await start(request('/start', { ...base, modelCalls: 1 }), params)).status).toBe(400);
    expect((await check(request('/check', { ...versioned, expectedVersion: -1 }), params)).status).toBe(400);
    expect((await control(request('/control', { ...versioned, action: 'purchase' }), params)).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('binds path-scoped customer and proposal to the canonical command', async () => {
    const response = await decision(request('/decision', { ...versioned, decision: 'dismissed' }), { params: Promise.resolve({ id: 'maya', proposalId }) });
    expect(response.status).toBe(200);
    expect(mocks.rpc.mock.calls[0]).toEqual(['ambassadors_relationship_command', { p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya', p_action: 'dismissed', p_objective: objectiveId, p_expected_version: 1, p_proposal: proposalId, p_key: base.idempotencyKey }]);
  });
  it('returns server-derived manager identity when explicitly selected', async () => {
    const response = await start(request('/start', { ...base, expectedActorId: 'manager_demo' }, 'manager_demo'), params);
    expect(response.status).toBe(200); expect(mocks.rpc.mock.calls[0][1].p_actor).toBe('manager_demo');
  });
});
describe('independent observe-only relationship worker boundary', () => {
  function worker(extra: Record<string, string> = {}, suffix = '', body?: string) {
    return new Request(`${origin}/api/internal/relationship-agent/run${suffix}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, ...extra }, body });
  }
  it('accepts its own credential with all provider workflows off', async () => {
    const response = await tick(worker());
    expect(response.status).toBe(200); expect(await response.json()).toEqual({ ok: true, data: { processed: false } });
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_relationship_due_tick', { p_org: 'northline' });
  });
  it.each<Record<string, string>>([{ authorization: '' }, { authorization: token }, { authorization: `Bearer ${token}x` }, { authorization: 'Bearer provider-workflow-token' },
    { host: 'evil.invalid' }, { origin: 'https://evil.invalid' }, { 'x-forwarded-host': 'evil.invalid' }, { 'x-forwarded-for': '198.51.100.2' }, { 'x-forwarded-for': '127.0.0.1, 198.51.100.2' }])('rejects untrusted worker claims %#', async headers => {
    expect((await tick(worker(headers))).status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('accepts the zero-byte stream supplied by a server Request adapter', async () => {
    const adapted = worker({}, '', '');
    expect(adapted.body).not.toBeNull();
    expect((await tick(adapted)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_relationship_due_tick', { p_org: 'northline' });
  });
  it('accepts Next loopback host normalization', async () => {
    const response = await tick(new Request('http://localhost:3016/api/internal/relationship-agent/run', { method: 'POST', headers: { authorization: `Bearer ${token}`, host: '127.0.0.1:3016', 'x-forwarded-host': '127.0.0.1:3016', 'x-forwarded-for': '127.0.0.1' } }));
    expect(response.status).toBe(200);
  });
  it.each([['AMBASSADORS_RELATIONSHIP_AGENT_ENABLED', 'false'], ['AMBASSADORS_AUTH_MODE', 'supabase'], ['AMBASSADORS_LOCAL_DEMO', 'false'], ['AMBASSADORS_APP_ORIGIN', 'https://public.invalid'], ['AMBASSADORS_APP_ORIGIN', `${origin}/path`]])('rejects disabled or nonlocal worker runtime %s', async (key, value) => {
    vi.stubEnv(key, value); expect((await tick(worker())).status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('rejects worker bodies and query selectors instead of reaching provider lanes', async () => {
    expect((await tick(worker({}, '?queue=manual_experience'))).status).toBe(400);
    expect((await tick(worker({}, '', '{}'))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
