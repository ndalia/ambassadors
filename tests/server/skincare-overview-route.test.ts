import { AppError } from '../../src/server/errors';
import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ role: 'operator', overview: vi.fn() }));
vi.mock('../../src/server/auth', () => ({ isSupabaseAuthMode: () => false, assertSameOrigin: vi.fn(), resolvePrincipal: async () => ({ role: state.role, actorId: 'staff', orgId: 'northline' }), requireRole: (principal: { role: string }) => { if (!['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access required.'); } }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true }));
vi.mock('../../src/server/skincare-demo', () => ({ getSkincareOverview: state.overview }));
import { GET } from '../../src/app/api/v1/demo/skincare/overview/route';
beforeEach(() => { state.role = 'operator'; state.overview.mockReset().mockResolvedValue({ customers: [] }); });
it('passes bounded comparison selections and count-only options to the authorized service', async () => {
 expect((await GET(new Request('http://localhost/api/v1/demo/skincare/overview?customerId=maya&customerId=jordan&includePreviews=false'))).status).toBe(200);
 expect(state.overview).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'operator' }), { customerIds: ['maya', 'jordan'], includePreviews: false });
});
it('rejects unknown parameters and ambiguous flags without reading data', async () => {
 for (const query of ['limit=10000', 'includePreviews=1', 'includePreviews=true&includePreviews=false']) expect((await GET(new Request('http://localhost/api/v1/demo/skincare/overview?' + query))).status).toBe(400);
 expect(state.overview).not.toHaveBeenCalled();
});
it('rejects customer access before reading the overview', async () => {
 state.role = 'customer'; expect((await GET(new Request('http://localhost/api/v1/demo/skincare/overview'))).status).toBe(403);
 expect(state.overview).not.toHaveBeenCalled();
});
