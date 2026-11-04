import { beforeEach, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';

const mocks = vi.hoisted(() => ({
  principal: { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline', expiresAt: Date.now() + 60_000 },
  parseSummary: vi.fn(), getSummary: vi.fn(), parsePage: vi.fn(), getPage: vi.fn(), resolvePrincipal: vi.fn(),
}));

vi.mock('../../src/server/auth', () => ({
  isSupabaseAuthMode: () => false,
  assertSameOrigin: vi.fn(),
  resolvePrincipal: mocks.resolvePrincipal,
  requireRole: vi.fn(),
}));
vi.mock('../../src/server/db', () => ({ isDbConfigured: () => true }));
vi.mock('../../src/server/repositories/run-history', () => ({
  parseRunSummaryRequest: mocks.parseSummary,
  getRunSummary: mocks.getSummary,
  parseRunEventPage: mocks.parsePage,
  getRunEventPage: mocks.getPage,
}));

import { GET as getSummary } from '../../src/app/api/v1/runs/[id]/summary/route';
import { GET as getEvents } from '../../src/app/api/v1/runs/[id]/events/page/route';

const runId = '11111111-1111-4111-8111-111111111111';
const summary = { id: runId, customerId: 'maya', state: 'completed' as const, task: 'Fulfill the order.' };
const page = { items: [{ id: '22222222-2222-4222-8222-222222222222', runId, type: 'tool_called' as const, actor: 'brand_agent' as const, summary: 'Staff evidence', timestamp: '2026-11-03T00:00:00.123456+00:00', metadata: { reviewEvidence: { private: true } } }], total: 1, nextCursor: null, limit: 20 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolvePrincipal.mockResolvedValue(mocks.principal);
  mocks.parseSummary.mockImplementation(() => undefined);
  mocks.parsePage.mockReturnValue({ limit: 20, after: null, scope: 'scope' });
  mocks.getSummary.mockResolvedValue(summary);
  mocks.getPage.mockResolvedValue(page);
});

it('returns additive summary and event-page envelopes without invoking the frozen run route', async () => {
  const summaryRequest = new Request(`http://localhost/api/v1/runs/${runId}/summary`);
  const summaryResponse = await getSummary(summaryRequest, { params: Promise.resolve({ id: runId }) });
  expect(summaryResponse.status).toBe(200);
  expect(await summaryResponse.json()).toEqual({ ok: true, data: summary });
  expect(mocks.parseSummary).toHaveBeenCalledWith(summaryRequest);
  expect(mocks.getSummary).toHaveBeenCalledWith(mocks.principal, runId);

  const eventsRequest = new Request(`http://localhost/api/v1/runs/${runId}/events/page?limit=20`);
  const eventsResponse = await getEvents(eventsRequest, { params: Promise.resolve({ id: runId }) });
  expect(eventsResponse.status).toBe(200);
  const eventBody = await eventsResponse.json();
  expect(eventBody).toEqual({ ok: true, data: page });
  expect(eventBody.data.items[0].metadata.reviewEvidence).toEqual({ private: true });
  expect(mocks.parsePage).toHaveBeenCalledWith(eventsRequest, runId);
  expect(mocks.getPage).toHaveBeenCalledWith(mocks.principal, runId, { limit: 20, after: null, scope: 'scope' });
});

it('maps an unknown run to 404 and rejects an unauthorized principal before repository reads', async () => {
  mocks.getSummary.mockResolvedValueOnce(null);
  const missing = await getSummary(new Request(`http://localhost/api/v1/runs/${runId}/summary`), { params: Promise.resolve({ id: runId }) });
  expect(missing.status).toBe(404);

  mocks.resolvePrincipal.mockRejectedValueOnce(new AppError('UNAUTHORIZED', 'No active session.'));
  const denied = await getEvents(new Request(`http://localhost/api/v1/runs/${runId}/events/page`), { params: Promise.resolve({ id: runId }) });
  expect(denied.status).toBe(403);
  expect(mocks.parsePage).toHaveBeenCalledTimes(0);
  expect(mocks.getPage).toHaveBeenCalledTimes(0);
});
