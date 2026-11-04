import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';
const state = vi.hoisted(() => ({ role: 'operator', read: vi.fn(), parse: vi.fn() }));
vi.mock('../../src/server/auth', () => ({ isSupabaseAuthMode: () => false, assertSameOrigin: vi.fn(), resolvePrincipal: async () => ({ role: state.role, actorId: 'test', orgId: 'northline' }), requireRole: (principal: { role: string }) => { if (!['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'Staff access required.'); } }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true }));
vi.mock('../../src/server/repositories/pages', () => ({ parsePage: state.parse, getCustomerPage: state.read, getCasePage: state.read, getPlaybookPage: state.read }));
import { GET as customers } from '../../src/app/api/v1/customers/page/route';
import { GET as cases } from '../../src/app/api/v1/cases/page/route';
import { GET as playbooks } from '../../src/app/api/v1/playbooks/page/route';

beforeEach(() => { state.role = 'operator'; state.parse.mockReset().mockReturnValue({ limit: 20 }); state.read.mockReset().mockResolvedValue({ items: [], total: 0, nextCursor: null, limit: 20 }); });
it.each([['customers', customers], ['cases', cases], ['playbooks', playbooks]] as const)('exposes no-store staff-only %s pages', async (collection, handler) => {
  const request = new Request('http://localhost/api/v1/' + collection + '/page');
  const response = await handler(request);
  expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
  expect(state.parse).toHaveBeenCalledWith(request, collection);
  expect(await response.json()).toEqual({ ok: true, data: { items: [], total: 0, nextCursor: null, limit: 20 } });
  state.role = 'customer'; state.read.mockClear(); state.parse.mockClear();
  expect((await handler(request)).status).toBe(403); expect(state.read).not.toHaveBeenCalled(); expect(state.parse).not.toHaveBeenCalled();
});
