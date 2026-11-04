import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';

const state = vi.hoisted(() => ({ role: 'operator', overview: vi.fn() }));
vi.mock('../../src/server/auth', () => ({
  isSupabaseAuthMode: () => false,
  assertSameOrigin: vi.fn(),
  resolvePrincipal: async () => ({ role: state.role, actorId: 'operator_demo', orgId: 'northline' }),
  requireRole: (principal: { role: string }) => { if (!['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access required.'); },
}));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true }));
vi.mock('../../src/server/skincare-demo', () => ({ getSkincarePromotionOverview: state.overview }));

import { GET } from '../../src/app/api/v1/demo/skincare/promotion-overview/route';

beforeEach(() => { state.role = 'operator'; state.overview.mockReset().mockResolvedValue({ customers: [] }); });

it('passes the frozen preparation options to the staff service', async () => {
  expect((await GET(new Request('http://localhost/api/v1/demo/skincare/promotion-overview?customerId=maya&customerId=jordan&includePreviews=false'))).status).toBe(200);
  expect(state.overview).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'operator' }), { customerIds: ['maya', 'jordan'], includePreviews: false });
});

it('rejects unknown parameters and ambiguous flags before reading preparation data', async () => {
  for (const query of ['limit=10000', 'includePreviews=1', 'includePreviews=true&includePreviews=false']) {
    expect((await GET(new Request('http://localhost/api/v1/demo/skincare/promotion-overview?' + query))).status).toBe(400);
  }
  expect(state.overview).not.toHaveBeenCalled();
});

it('rejects customer sessions at the route staff gate', async () => {
  state.role = 'customer';
  expect((await GET(new Request('http://localhost/api/v1/demo/skincare/promotion-overview'))).status).toBe(403);
  expect(state.overview).not.toHaveBeenCalled();
});
