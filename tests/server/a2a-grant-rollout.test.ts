import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), resolvePrincipal: vi.fn(), getCustomer: vi.fn(), getServer: vi.fn() }));
vi.mock('../../src/server/policies/external-agent', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/server/policies/external-agent')>(), resolveExternalAgent: mocks.resolvePrincipal,
}));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: mocks.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.getCustomer }));
vi.mock('../../src/server/protocols/a2a/server', () => ({ getA2AServer: mocks.getServer }));
import { POST } from '../../src/app/api/a2a/route';
import { getA2ADelegationId } from '../../src/server/policies/external-agent';
const grantId = '11111111-1111-4111-8111-111111111111';
const principal = { actorId: 'personal_agent_demo' as const, customerId: 'maya', orgId: 'northline' as const, allowPurchases: false, delegationId: grantId };
function request() {
  return new Request('https://ambassadors.example/api/a2a', { method: 'POST', headers: {
    'content-type': 'application/json',
    'AMBASSADORS_A2A_GRANT_BINDING_ENABLED': 'true',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: {} }) });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolvePrincipal.mockResolvedValue(principal);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
  vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'https://ambassadors.example');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', undefined);
});
afterEach(() => vi.unstubAllEnvs());
describe('server-side grant-bound A2A rollout', () => {
  it.each([undefined, 'false', 'TRUE', '1'])('stays disabled for %s before any lookup, SDK work or telemetry', async value => {
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', value);
    expect(() => getA2ADelegationId(principal)).toThrowError(expect.objectContaining({ code: 'NOT_CONFIGURED' }));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'External agent service is not configured.' });
    expect(mocks.resolvePrincipal).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.getServer).not.toHaveBeenCalled();
  });
  it.each(['local', undefined])('denies production %s auth mode before resolver, RPC, customer or SDK work', async authMode => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', authMode);
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', 'true');
    expect(() => getA2ADelegationId(principal)).toThrowError(expect.objectContaining({ code: 'NOT_CONFIGURED' }));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'External agent service is not configured.' });
    expect(mocks.resolvePrincipal).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.getServer).not.toHaveBeenCalled();
  });
  it('fails closed on an absent migration after explicit opt-in, before any task/event/telemetry writer', async () => {
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', 'true');
    mocks.rpc.mockRejectedValueOnce(new AppError('INTERNAL_ERROR', 'Missing RPC details must stay private'));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'External agent service is not configured.' });
    expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual(['ambassadors_assert_a2a_delegation']);
    expect(mocks.rpc.mock.calls[0][1]).toEqual({ p_org: 'northline', p_customer: 'maya', p_principal: 'personal_agent_demo', p_delegation_id: grantId });
    expect(mocks.getCustomer).not.toHaveBeenCalled();
    expect(mocks.getServer).not.toHaveBeenCalled();
  });
  it('keeps nonproduction local A2A unchanged without a hosted readiness RPC', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local');
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', undefined);
    mocks.getCustomer.mockResolvedValue({ consented: true });
    const handle = vi.fn().mockResolvedValue({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Mock transport boundary' } });
    mocks.getServer.mockReturnValue({ transport: { handle } });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.resolvePrincipal).toHaveBeenCalledOnce();
    expect(mocks.getCustomer).toHaveBeenCalledWith('maya');
    expect(mocks.getServer).toHaveBeenCalledOnce();
    expect(handle).toHaveBeenCalledOnce();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('keeps principal authentication failures at 401 without a migration lookup', async () => {
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', 'true');
    mocks.resolvePrincipal.mockRejectedValueOnce(new AppError('UNAUTHORIZED', 'No current principal'));
    expect((await POST(request())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.getServer).not.toHaveBeenCalled();
  });
  it('keeps an expired or revoked authority refusal unauthorized without fallback', async () => {
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', 'true');
    mocks.rpc.mockRejectedValueOnce(new AppError('UNAUTHORIZED', 'Expired'));
    expect((await POST(request())).status).toBe(401);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.getServer).not.toHaveBeenCalled();
  });
  it('allows the explicitly enabled path in production only after the read-only authority check', async () => {
    vi.stubEnv('AMBASSADORS_A2A_GRANT_BINDING_ENABLED', 'true');
    mocks.rpc.mockResolvedValueOnce('2026-10-28T01:00:00Z');
    mocks.getCustomer.mockResolvedValue({ consented: true });
    const handle = vi.fn().mockResolvedValue({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Mock transport boundary' } });
    mocks.getServer.mockReturnValue({ transport: { handle } });
    expect((await POST(request())).status).toBe(200);
    expect(handle).toHaveBeenCalledOnce();
    expect(mocks.resolvePrincipal.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]);
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.getServer.mock.invocationCallOrder[0]);
  });
});
