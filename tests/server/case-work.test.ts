import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));

import { issueSession, type Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { claimCaseWork, getCaseWork, handoffCaseWork, noteCaseWork, parseCaseWorkPage, triageCaseWork } from '../../src/server/case-work';
import { GET as getRoute } from '../../src/app/api/v1/cases/[id]/work/route';
import { POST as noteRoute } from '../../src/app/api/v1/cases/[id]/work/note/route';

const origin = 'http://127.0.0.1:3000';
const caseId = '11111111-1111-4111-8111-111111111111';
const auditId = '22222222-2222-4222-8222-222222222222';
const at = '2026-11-03T20:00:00.000Z';
const principal: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };

const workspace = (nextCursor: string | null = null) => ({ asOf: at, caseId, state: 'pending' as const, revision: 0, severity: 'normal' as const, dueAt: null, assignee: null, staff: [{ actorId: 'operator_demo', role: 'operator' as const }, { actorId: 'manager_demo', role: 'manager' as const }], audit: [], auditCount: 0, nextCursor });
const mutation = (action: 'claim' | 'handoff' | 'note' | 'triage', key: string, version: number) => ({ receipt: { id: auditId, action, caseId, actorId: principal.actorId, version, idempotencyKey: key, createdAt: at }, workspace: { ...workspace(), revision: version } });

function request(input: unknown, persona = 'operator_demo', path = `/api/v1/cases/${caseId}/work/note`) {
  return new Request(origin + path, { method: 'POST', headers: { cookie: issueSession(persona).cookie.split(';')[0]!, origin, host: '127.0.0.1:3000', 'content-type': 'application/json' }, body: JSON.stringify(input) });
}

beforeEach(() => {
  vi.resetAllMocks(); m.configured = true;
  for (const [name, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_APP_ORIGIN: origin, AMBASSADORS_SESSION_SECRET: 'case-work-test-secret-at-least-32-characters' })) vi.stubEnv(name, value);
  m.rpc.mockResolvedValue(workspace());
});
afterEach(() => vi.unstubAllEnvs());

describe('case-work server boundary', () => {
  it('derives the actor from the signed principal and protects opaque cursors', async () => {
    m.rpc.mockResolvedValue({ ...workspace(auditId), audit: [{ id: auditId, caseId, revision: 1, action: 'claim', actorId: 'operator_demo', targetActorId: 'operator_demo', severity: null, dueAt: null, note: null, createdAt: at }], auditCount: 1 });
    const result = await getCaseWork(principal, caseId, { limit: 20, cursor: null });
    expect(result.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_case_work_get', expect.objectContaining({ p_actor: 'operator_demo', p_case: caseId, p_cursor: null }));
    const decoded = JSON.parse(Buffer.from(result.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded).toEqual({ v: 1, caseId, auditId });
    const page = parseCaseWorkPage(new Request(origin + '/api/v1/cases/' + caseId + '/work?limit=50&cursor=' + encodeURIComponent(result.nextCursor!)));
    await getCaseWork(principal, caseId, page);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_case_work_get', expect.objectContaining({ p_cursor: auditId, p_limit: 50 }));
  });

  it('rejects forged actor fields before any mutation RPC', async () => {
    await expect(claimCaseWork(principal, caseId, { expectedActorId: 'manager_demo', expectedVersion: 0, idempotencyKey: 'claim-key-001' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
    await expect(noteCaseWork(principal, caseId, { expectedActorId: 'manager_demo', note: 'staff note', expectedVersion: 0, idempotencyKey: 'note-key-001' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('passes explicit actor/version/idempotency payloads and verifies receipts', async () => {
    const key = 'claim-key-002'; m.rpc.mockResolvedValue(mutation('claim', key, 1));
    await expect(claimCaseWork(principal, caseId, { expectedActorId: 'operator_demo', expectedVersion: 0, idempotencyKey: key })).resolves.toMatchObject({ receipt: { actorId: 'operator_demo', version: 1 } });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_case_work_claim', { p_org: 'northline', p_actor: 'operator_demo', p_case: caseId, p_expected_revision: 0, p_key: key });
    const triageKey = 'triage-key-001'; m.rpc.mockResolvedValue(mutation('triage', triageKey, 2));
    await triageCaseWork(principal, caseId, { expectedActorId: 'operator_demo', severity: 'high', dueAt: at, expectedVersion: 1, idempotencyKey: triageKey });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_case_work_triage', expect.objectContaining({ p_due_at: at, p_expected_revision: 1, p_key: triageKey }));
    const handoffKey = 'handoff-key-001'; m.rpc.mockResolvedValue(mutation('handoff', handoffKey, 3));
    await handoffCaseWork(principal, caseId, { expectedActorId: 'operator_demo', targetActorId: 'manager_demo', expectedVersion: 2, idempotencyKey: handoffKey });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_case_work_handoff', expect.objectContaining({ p_target_actor: 'manager_demo', p_expected_revision: 2 }));
  });

  it('maps stale-version database conflicts to HTTP 409 and bad notes to 400', async () => {
    m.rpc.mockRejectedValue(new AppError('CONFLICT', 'The case-work version is stale.'));
    const stale = await noteRoute(request({ expectedActorId: 'operator_demo', note: 'stale note', expectedVersion: 4, idempotencyKey: 'note-key-002' }), { params: Promise.resolve({ id: caseId }) });
    expect(stale.status).toBe(409); expect((await stale.json()).error.code).toBe('CONFLICT');
    const bad = await noteRoute(request({ expectedActorId: 'operator_demo', note: 'x'.repeat(2001), expectedVersion: 0, idempotencyKey: 'note-key-003' }), { params: Promise.resolve({ id: caseId }) });
    expect(bad.status).toBe(400); expect(m.rpc).toHaveBeenCalledTimes(1);
  });

  it('keeps staff routes unavailable to customer personas', async () => {
    const response = await getRoute(new Request(origin + `/api/v1/cases/${caseId}/work`, { headers: { cookie: issueSession('maya').cookie.split(';')[0]!, host: '127.0.0.1:3000' } }), { params: Promise.resolve({ id: caseId }) });
    expect(response.status).toBe(403); expect(m.rpc).not.toHaveBeenCalled();
  });
});
