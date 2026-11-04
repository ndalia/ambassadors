import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ configured: true, rows: [] as Record<string, unknown>[], calls: [] as { table: string; head: boolean; limit?: number; filters: [string, unknown][]; after?: string; order?: string; or?: string; prefix?: string }[], error: false, rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({
  ORG_ID: 'northline', isDbConfigured: () => state.configured,
  rpc: (...args: unknown[]) => state.rpc(...args),
  getDb: () => ({ from: (table: string) => {
    const call: (typeof state.calls)[number] = { table, head: false, filters: [] };
    state.calls.push(call);
    const builder = {
      select: (_columns: string, options?: { head?: boolean }) => { call.head = options?.head ?? false; return builder; },
      eq: (key: string, value: unknown) => { call.filters.push([key, value]); return builder; },
      gt: (_key: string, value: string) => { call.after = value; return builder; },
      order: (key: string) => { call.order = key; return builder; },
      ilike: (_key: string, value: string) => { call.prefix = value; return builder; },
      or: (value: string) => { call.or = value; return builder; },
      limit: (value: number) => { call.limit = value; return builder; },
      then: (resolve: (value: unknown) => unknown) => {
        const matching = state.rows.filter(row => call.filters.every(([key, value]) => row[key] === value));
        const rows = matching.filter(row => !call.after || String(row.id) > call.after).sort((a, b) => String(a.id) < String(b.id) ? -1 : 1);
        return Promise.resolve({ data: call.head ? null : rows.slice(0, call.limit), count: call.head ? matching.length : null, error: state.error ? { message: 'private failure' } : null }).then(resolve);
      },
    };
    return builder;
  } }),
}));
import { getCasePage, getCustomerPage, getPlaybookPage, parsePage } from '../../src/server/repositories/pages';

beforeEach(() => {
  state.configured = true; state.rows = []; state.calls = []; state.error = false;
  state.rpc.mockClear();
  state.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name !== 'ambassadors_local_customer_page') throw new Error('unexpected RPC');
    if (state.error) throw { code: 'INTERNAL_ERROR', message: 'Could not load this page.' };
    const query = typeof args.p_q === 'string' ? args.p_q.toLowerCase() : '';
    const limit = Number(args.p_limit);
    const after = typeof args.p_after === 'string' ? args.p_after : null;
    const matching = state.rows
      .filter(row => row.org_id === 'northline' && (!query || String(row.name).toLowerCase().startsWith(query)))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const bounded = matching.filter(row => after === null || String(row.id) > after).slice(0, limit + 1);
    const items = bounded.slice(0, limit);
    return { items, total: matching.length, nextCursor: bounded.length > limit ? String(items[items.length - 1].id) : null, limit };
  });
});
const request = (query = '') => new Request('http://localhost/api/v1/customers/page?' + query);
const customer = (id: string, org = 'northline') => ({ id, org_id: org, name: 'Same Name', segment: 'new', size: 'M', budget_cents: 1000, consented: true, created_at: '2026-11-03T00:00:00Z' });

it('reads at most one page plus lookahead from 10,000 matching rows with a full tenant-filtered count', async () => {
  state.rows = Array.from({ length: 10_000 }, (_, i) => customer('customer-' + String(i).padStart(5, '0')));
  state.rows.push(customer('foreign', 'other-business'));
  const result = await getCustomerPage(parsePage(request('limit=20'), 'customers'));
  expect(result.items).toHaveLength(20); expect(result.total).toBe(10_000); expect(result.nextCursor).toBeTruthy();
  expect(state.calls).toEqual([]);
  expect(state.rpc).toHaveBeenCalledTimes(1);
  expect(state.rpc.mock.calls[0]).toEqual(['ambassadors_local_customer_page', { p_org: 'northline', p_q: null, p_limit: 20, p_after: null }]);
});

it('uses unique ID ordering through identical name/timestamp ties, deleted anchors and concurrent inserts', async () => {
  state.rows = ['a', 'b', 'c', 'd', 'e'].map(id => customer(id));
  const first = await getCustomerPage(parsePage(request('limit=2'), 'customers'));
  expect(first.items.map(item => item.id)).toEqual(['a', 'b']);
  state.rows = state.rows.filter(row => row.id !== 'b');
  state.rows.push(customer('aa'), customer('bb'));
  const next = await getCustomerPage(parsePage(request('limit=2&cursor=' + first.nextCursor), 'customers'));
  expect(next.items.map(item => item.id)).toEqual(['bb', 'c']);
  expect(next.total).toBe(6);
  const last = await getCustomerPage(parsePage(request('limit=50&cursor=' + next.nextCursor), 'customers'));
  expect(last.items.map(item => item.id)).toEqual(['d', 'e']); expect(last.nextCursor).toBeNull();
});

it('binds cursors to their collection and all filters', async () => {
  state.rows = ['a', 'b'].map(id => customer(id));
  const first = await getCustomerPage(parsePage(request('limit=1'), 'customers'));
  expect(() => parsePage(request('q=Different&cursor=' + first.nextCursor), 'customers')).toThrow();
  expect(() => parsePage(request('cursor=' + first.nextCursor), 'cases')).toThrow();
});

it.each(['limit=0', 'limit=51', 'limit=10000', 'limit=2.5', 'limit=01', 'limit=2&limit=3', 'cursor=', 'cursor=not-json', 'cursor=!!!', 'offset=20', 'q=' + 'x'.repeat(81), 'q=%00', 'q=*', 'status=unknown', 'customerId=wrong%20id', 'id=not-a-uuid'])('rejects malformed page input %s', query => {
  const collection = query.startsWith('status') || query.startsWith('customerId') || query.startsWith('id=') ? 'cases' : 'customers';
  expect(() => parsePage(request(query), collection)).toThrow();
});

it('applies literal prefix escaping to both count and rows', async () => {
  await getCustomerPage(parsePage(request('q=A_%25'), 'customers'));
  expect(state.rpc).toHaveBeenCalledWith('ambassadors_local_customer_page', { p_org: 'northline', p_q: 'A_%', p_limit: 20, p_after: null });
});

it('fails closed when the bounded customer RPC returns an invalid page', async () => {
  state.rpc.mockResolvedValueOnce({ items: [{ id: 'b' }, { id: 'a' }], total: 2, nextCursor: null, limit: 20 });
  await expect(getCustomerPage(parsePage(request(), 'customers'))).rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'Could not load this page.' });
});

it('applies case status/customer/id/search and playbook source filters before pagination and counts', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  await getCasePage(parsePage(request('status=pending&customerId=maya&id=' + id + '&q=' + encodeURIComponent('a",org_id.eq.other')), 'cases'));
  for (const call of state.calls) {
    expect(call.table).toBe('human_cases');
    expect(call.filters).toEqual([['org_id', 'northline'], ['state', 'pending'], ['customer_id', 'maya'], ['id', id]]);
    expect(call.or).toBe('summary.ilike."%a\\",org\\\\_id.eq.other%",failure_code.ilike."%a\\",org\\\\_id.eq.other%"');
  }
  state.calls = [];
  await getPlaybookPage(parsePage(request('status=approved&sourceCaseId=' + id), 'playbooks'));
  for (const call of state.calls) expect(call.filters).toEqual([['org_id', 'northline'], ['status', 'approved'], ['source_case_id', id]]);
});

it('returns seeded pages through the same bounded contract and surfaces database errors safely', async () => {
  state.configured = false;
  const seeded = await getCustomerPage(parsePage(request('q=Maya&limit=1'), 'customers'));
  expect(seeded.total).toBe(1); expect(seeded.items[0].name).toContain('Maya'); expect(seeded.nextCursor).toBeNull(); expect(state.calls).toHaveLength(0);
  state.configured = true; state.error = true;
  await expect(getCustomerPage(parsePage(request(), 'customers'))).rejects.toMatchObject({ code: 'INTERNAL_ERROR', message: 'Could not load this page.' });
});

it('returns complete fixture DTOs unchanged when no database is configured', async () => {
  state.configured = false;
  const fixtures = await import('../../src/fixtures/demo-data');
  const pages = await Promise.all([
    getCustomerPage(parsePage(request('limit=50'), 'customers')),
    getCasePage(parsePage(request('limit=50'), 'cases')),
    getPlaybookPage(parsePage(request('limit=50'), 'playbooks')),
  ]);
  const sources = [fixtures.customers, fixtures.sampleCases, fixtures.samplePlaybooks];
  pages.forEach((page, index) => {
    expect(page.items).toEqual([...sources[index]].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    expect(page.total).toBe(sources[index].length);
    expect(JSON.stringify(page.items)).not.toContain('undefined');
  });
  expect(state.calls).toHaveLength(0);
});
