import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), principal: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc, isDbConfigured: () => true, ORG_ID: 'northline' }));
vi.mock('../../src/server/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/server/auth')>();
  return { ...actual, resolvePrincipal: mocks.principal };
});
import { resolveExternalAgent } from '../../src/server/policies/external-agent';
import { POST as issue } from '../../src/app/api/v1/agent-delegations/route';
import { POST as revoke } from '../../src/app/api/v1/agent-delegations/[id]/revoke/route';

const token = 'amb_' + 'a'.repeat(64);
const grantId = '11111111-1111-4111-8111-111111111111';
const origin = 'https://ambassadors.example';
function request(path: string, input?: object, headers: Record<string, string> = {}) {
  return new Request(origin + path, {
    method: input ? 'POST' : 'GET',
    headers: { origin, ...(input ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(input ? { body: JSON.stringify(input) } : {}),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  mocks.principal.mockResolvedValue({ actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: Date.now() + 60_000 });
});
afterEach(() => vi.unstubAllEnvs());

describe('hosted agent authority', () => {
  it('resolves only the digest of a persisted customer token and never uses the environment demo token', async () => {
    mocks.rpc.mockResolvedValue([{ id: grantId, customer_id: 'maya', org_id: 'northline', allow_purchases: false }]);
    await expect(resolveExternalAgent(request('/api/mcp', undefined, { authorization: `Bearer ${token}` })))
      .resolves.toEqual({ actorId: 'personal_agent_demo', customerId: 'maya', orgId: 'northline', allowPurchases: false, delegationId: grantId });
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_resolve_agent_delegation', { p_token_hash: createHash('sha256').update(token).digest('hex') });
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(token);
    vi.stubEnv('AMBASSADORS_AGENT_TOKEN', 'environment-only-demo-token-at-least32');
    await expect(resolveExternalAgent(request('/api/mcp', undefined, { authorization: 'Bearer environment-only-demo-token-at-least32' })))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it('fails closed for revoked, expired, disabled, or mismatched authority and cross-origin requests', async () => {
    mocks.rpc.mockResolvedValue([]);
    await expect(resolveExternalAgent(request('/api/mcp', undefined, { authorization: `Bearer ${token}` }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    mocks.rpc.mockResolvedValue([{ id: grantId, customer_id: 'maya', org_id: 'other', allow_purchases: true }]);
    await expect(resolveExternalAgent(request('/api/mcp', undefined, { authorization: `Bearer ${token}` }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    mocks.rpc.mockClear();
    await expect(resolveExternalAgent(request('/api/mcp', undefined, { authorization: `Bearer ${token}`, origin: 'https://other.example' }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('issues grants using the authenticated actor and rejects forged scope or staff issuance', async () => {
    mocks.rpc.mockResolvedValue({ id: grantId, customerId: 'maya', allowPurchases: false, expiresAt: new Date().toISOString(), token });
    const input = { expiresInSeconds: 600, idempotencyKey: 'issue-grant-test-001' };
    const response = await issue(request('/api/v1/agent-delegations', input));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_issue_agent_delegation', {
      p_org: 'northline', p_actor: 'maya', p_payload: { ...input, allowPurchases: false },
    });
    mocks.rpc.mockClear();
    expect((await issue(request('/api/v1/agent-delegations', { ...input, customerId: 'jordan' }))).status).toBe(400);
    mocks.principal.mockResolvedValue({ actorId: 'operator_demo', role: 'operator', orgId: 'northline' });
    expect((await issue(request('/api/v1/agent-delegations', input))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('routes revocation through the current customer and validates the grant identifier', async () => {
    mocks.rpc.mockResolvedValue({ id: grantId, revoked: true });
    const input = { idempotencyKey: 'revoke-grant-test-001' };
    expect((await revoke(request('/api/v1/agent-delegations/' + grantId + '/revoke', input), { params: Promise.resolve({ id: grantId }) })).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_revoke_agent_delegation', { p_org: 'northline', p_actor: 'maya', p_id: grantId, p_key: input.idempotencyKey });
    mocks.rpc.mockClear();
    expect((await revoke(request('/api/v1/agent-delegations/bad/revoke', input), { params: Promise.resolve({ id: 'bad' }) })).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
