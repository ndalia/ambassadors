import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ from: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ getDb: () => ({ from: state.from }), isDbConfigured: () => state.configured, ORG_ID: 'northline', rpc: vi.fn() }));
import { getCustomerDirectory } from '../../src/server/repositories/reads';

beforeEach(() => { state.configured = true; state.from.mockReset(); });
it('bounds a directory query independently of a 10,000-row source and requests one lookahead row', async () => {
  const rows = Array.from({length: 10_000}, (_, index) => ({ id: 'c-' + index, name: 'Customer ' + String(index).padStart(5, '0'), size: 'M', segment: 'new', budget_cents: 1000, consented: true }));
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn(async (limit: number) => ({ data: rows.slice(0, limit), error: null })) };
  state.from.mockReturnValue(query);
  const result = await getCustomerDirectory('');
  expect(result.customers).toHaveLength(50); expect(result.hasMore).toBe(true);
  expect(query.eq).toHaveBeenCalledWith('org_id', 'northline'); expect(query.limit).toHaveBeenCalledWith(51);
  expect(query.order.mock.calls).toEqual([['name'], ['id']]);
});
it('escapes search wildcard characters and propagates database failure', async () => {
  const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), ilike: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [], error: null }) };
  state.from.mockReturnValue(query);
  expect(await getCustomerDirectory('A_%')).toEqual({ customers: [], hasMore: false });
  expect(query.ilike).toHaveBeenCalledWith('name', 'A\\_\\%%');
  query.limit.mockResolvedValue({ data: null, error: { message: 'private failure' } } as never);
  await expect(getCustomerDirectory('A')).rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'Could not search customers.' });
});
