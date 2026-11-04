import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ configured: true, role: 'operator' as 'operator' | 'manager' | 'customer', rpc: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => state.configured, rpc: state.rpc }));
vi.mock('../../src/server/auth', () => ({
  isSupabaseAuthMode: () => false,
  assertSameOrigin: vi.fn(),
  resolvePrincipal: async () => ({ role: state.role, actorId: state.role === 'manager' ? 'manager_demo' : 'operator_demo', orgId: 'northline', expiresAt: Date.now() + 60_000 }),
  requireRole: vi.fn(),
}));

import type { Principal } from '../../src/server/auth';
import { GET } from '../../src/app/api/v1/cases/triage/page/route';
import { getCaseTriagePage, parseCaseTriagePage } from '../../src/server/case-triage';

const origin = 'http://localhost:3000';
const principal: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const caseId = '11111111-1111-4111-8111-111111111111';
const at = '2026-11-03T20:00:00.000Z';
const item = { case: { id: caseId, runId: '22222222-2222-4222-8222-222222222222', customerId: 'maya', failureCode: 'FIXTURE', state: 'pending' as const, productId: 'compat-original', summary: 'Literal search fixture' }, revision: 3, severity: 'high' as const, dueAt: at, assignee: { actorId: 'operator_demo', role: 'operator' as const } };

const request = (query = '') => new Request(`${origin}/api/v1/cases/triage/page${query ? '?' + query : ''}`);

beforeEach(() => {
  state.configured = true;
  state.role = 'operator';
  state.rpc.mockReset().mockResolvedValue({ items: [item], total: 1, nextCursor: null, limit: 20 });
});
afterEach(() => vi.unstubAllEnvs());

describe('case triage page boundary', () => {
  it('uses bounded defaults and binds an opaque cursor to every filter, including literal q', () => {
    const parsed = parseCaseTriagePage(request('q=' + encodeURIComponent('a",org_id.eq.other') + '&ownerId=unassigned&due=none'));
    expect(parsed).toMatchObject({ limit: 20, q: 'a",org_id.eq.other', ownerId: 'unassigned', due: 'none', after: null });
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: parsed.scope, after: caseId }), 'utf8').toString('base64url');
    expect(parseCaseTriagePage(request('q=' + encodeURIComponent('a",org_id.eq.other') + '&ownerId=unassigned&due=none&cursor=' + cursor)).after).toBe(caseId);
    const databaseId = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    const databaseCursor = Buffer.from(JSON.stringify({ v: 1, scope: parsed.scope, after: databaseId }), 'utf8').toString('base64url');
    expect(parseCaseTriagePage(request('q=' + encodeURIComponent('a",org_id.eq.other') + '&ownerId=unassigned&due=none&cursor=' + databaseCursor)).after).toBe(databaseId);
    expect(() => parseCaseTriagePage(request('q=different&cursor=' + cursor))).toThrowError(/filters/);
  });

  it.each(['limit=0', 'limit=51', 'limit=2&limit=3', 'status=bad', 'ownerId=maya', 'severity=critical', 'due=tomorrow', 'q=' + encodeURIComponent('*'), 'offset=1'])('rejects malformed triage filters: %s', query => {
    expect(() => parseCaseTriagePage(request(query))).toThrow();
  });

  it('calls one hosted RPC with server-derived staff actor and maps exact filtered totals', async () => {
    const page = parseCaseTriagePage(request('q=' + encodeURIComponent('a",org_id.eq.other') + '&status=open&customerId=maya&ownerId=operator_demo&severity=high&due=scheduled&limit=20'));
    const result = await getCaseTriagePage(principal, page);
    expect(result).toEqual({ items: [item], total: 1, nextCursor: null, limit: 20 });
    expect(JSON.stringify(result)).not.toMatch(/audit|note|PRIVATE/);
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith('ambassadors_case_triage_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_q: 'a",org_id.eq.other', p_status: 'open', p_customer_id: 'maya',
      p_owner_id: 'operator_demo', p_severity: 'high', p_due: 'scheduled', p_limit: 20, p_after: null,
    });
  });

  it('returns fixture cases with the persisted-work defaults when storage is unavailable', async () => {
    state.configured = false;
    const result = await getCaseTriagePage(principal, parseCaseTriagePage(request('severity=normal&due=none')));
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ revision: 0, severity: 'normal', dueAt: null, assignee: null });
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it('normalizes nullable optional database fields to the HumanCase contract', async () => {
    state.rpc.mockResolvedValue({ items: [{ ...item, case: { ...item.case, locationSuggestion: null, operatorMinutes: null, resolution: null, evidence: null } }], total: 1, nextCursor: null, limit: 20 });
    const result = await getCaseTriagePage(principal, parseCaseTriagePage(request()));
    expect(result.items[0].case.locationSuggestion).toBeUndefined();
    expect(result.items[0].case.operatorMinutes).toBeUndefined();
    expect(result.items[0].case.resolution).toBeUndefined();
    expect(result.items[0].case.evidence).toBeUndefined();
  });

  it('keeps the route staff-only and does not query for a customer principal', async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    state.role = 'customer';
    state.rpc.mockClear();
    expect((await GET(request())).status).toBe(403);
    expect(state.rpc).not.toHaveBeenCalled();
  });
});
