import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ maybeSingle: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, getDb: () => {
  const query = { select: () => query, eq: () => query, maybeSingle: mocks.maybeSingle };
  return { from: () => query };
} }));
import { issueLocalCustomerSession, resolvePrincipal } from '../../src/server/auth';
const id = 'customer-78bbe25e-aa02-4bea-bd45-c898de232d45';
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'dynamic-customer-test-secret-of-at-least-32-characters');
  mocks.maybeSingle.mockResolvedValue({ data: { id, consented: true }, error: null });
});
afterEach(() => vi.unstubAllEnvs());
describe('record-backed dynamic local customer sessions', () => {
  it('issues only customer scope after verifying the saved profile', async () => {
    const session = await issueLocalCustomerSession(id);
    expect(session.principal).toMatchObject({ actorId: id, customerId: id, role: 'customer', orgId: 'northline' });
    expect(mocks.maybeSingle).toHaveBeenCalledOnce();
    const principal = await resolvePrincipal(new Request('http://127.0.0.1:3000/api/v1/customer-agent/brain', { headers: { cookie: session.cookie.split(';')[0] } }));
    expect(principal.customerId).toBe(id);
    expect(mocks.maybeSingle).toHaveBeenCalledTimes(2);
  });
  it('denies nonexistent or withdrawn profiles both at issue and on every request', async () => {
    const session = await issueLocalCustomerSession(id);
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(issueLocalCustomerSession(id)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(resolvePrincipal(new Request('http://127.0.0.1:3000/api/v1/customer-agent/brain', { headers: { cookie: session.cookie.split(';')[0] } }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});
