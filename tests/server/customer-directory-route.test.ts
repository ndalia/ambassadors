import { AppError } from '../../src/server/errors';
import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ role: 'operator', search: vi.fn() }));
vi.mock('../../src/server/auth', () => ({
  isSupabaseAuthMode: () => false, assertSameOrigin: vi.fn(),
  resolvePrincipal: async () => ({ role: state.role, actorId: 'test', orgId: 'northline' }),
  requireRole: (principal: { role: string }) => { if (!['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access required.'); },
}));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomerDirectory: state.search }));
import { GET } from '../../src/app/api/v1/customer-directory/route';
beforeEach(() => { state.role = 'operator'; state.search.mockReset().mockResolvedValue({ customers: [], hasMore: false }); });
it('accepts a trimmed prefix for staff and rejects malformed or unbounded input', async () => {
  expect((await GET(new Request('http://localhost/api/v1/customer-directory?q=%20Maya%20'))).status).toBe(200);
  expect(state.search).toHaveBeenLastCalledWith('Maya');
  for (const query of ['q=a&q=b', 'limit=10000', 'q=' + 'a'.repeat(81)]) {
    expect((await GET(new Request('http://localhost/api/v1/customer-directory?' + query))).status).toBe(400);
  }
  expect(state.search).toHaveBeenCalledTimes(1);
});
it('does not query data for a customer principal', async () => {
  state.role = 'customer';
  expect((await GET(new Request('http://localhost/api/v1/customer-directory'))).status).toBe(403);
  expect(state.search).not.toHaveBeenCalled();
});
