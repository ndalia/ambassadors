import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '../../src/server/auth';

const mocks = vi.hoisted(() => ({ isDbConfigured: vi.fn(), getDb: vi.fn() }));
vi.mock('../../src/server/db', () => ({ isDbConfigured: mocks.isDbConfigured, getDb: mocks.getDb, ORG_ID: 'northline' }));

import { getRunEventPage, parseRunEventPage, parseRunSummaryRequest } from '../../src/server/repositories/run-history';

const runId = '11111111-1111-4111-8111-111111111111';
const firstId = '22222222-2222-4222-8222-222222222222';
const secondId = '33333333-3333-4333-8333-333333333333';
const thirdId = '44444444-4444-4444-8444-444444444444';
const customer: Principal = { actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const staff: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000 };
const run = { id: runId, customer_id: 'maya', state: 'needs_human', task: 'Fulfill the order.', receipt_id: null };
const events = [
  { id: firstId, run_id: runId, event_type: 'tool_called', actor_type: 'brand_agent', summary: 'First event', created_at: '2026-11-03T00:00:00.123456+00:00', redacted_data: { safe: 'yes', reviewEvidence: { private: true } } },
  { id: secondId, run_id: runId, event_type: 'tool_failed', actor_type: 'brand_agent', summary: 'Second event', created_at: '2026-11-03T00:00:00.123456+00:00', redacted_data: {} },
  { id: thirdId, run_id: runId, event_type: 'completed', actor_type: 'brand_agent', summary: 'Third event', created_at: '2026-11-03T00:00:00.123457+00:00', redacted_data: {} },
];

function query(result: unknown) {
  const builder: Record<string, any> = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    order: vi.fn(() => builder),
    or: vi.fn(() => builder),
    limit: vi.fn(async () => result),
    maybeSingle: vi.fn(async () => result),
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

function dbForPage(pageRows = events, total = events.length) {
  const runQuery = query({ data: run, error: null });
  const eventQuery = query({ data: pageRows, error: null });
  const countQuery = query({ count: total, error: null });
  mocks.getDb.mockReturnValue({ from: vi.fn()
    .mockReturnValueOnce(runQuery)
    .mockReturnValueOnce(eventQuery)
    .mockReturnValueOnce(countQuery) });
  return { runQuery, eventQuery, countQuery };
}

beforeEach(() => { vi.resetAllMocks(); mocks.isDbConfigured.mockReturnValue(true); });

describe('bounded run event history', () => {
  it('returns an exact-count page, preserves microsecond cursor text, and redacts customer review evidence', async () => {
    const db = dbForPage(events.slice(0, 2), 3);
    const page = parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?limit=1`), runId);
    const result = await getRunEventPage(customer, runId, page);
    expect(result).toMatchObject({ total: 3, limit: 1, items: [{ id: firstId, metadata: { safe: 'yes' } }] });
    expect(result?.nextCursor).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain('private');
    const decoded = JSON.parse(Buffer.from(result!.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded.after).toEqual({ createdAt: '2026-11-03T00:00:00.123456+00:00', id: firstId });
    expect(db.eventQuery.or).not.toHaveBeenCalled();

    const next = parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?limit=1&cursor=${encodeURIComponent(result!.nextCursor!)}`), runId);
    expect(next.after?.createdAt).toBe('2026-11-03T00:00:00.123456+00:00');
    dbForPage(events.slice(1), 3);
    const second = await getRunEventPage(staff, runId, next);
    expect(second?.items[0]?.metadata?.reviewEvidence).toBeUndefined();
  });

  it('uses the strict created_at then id predicate and preserves staff evidence', async () => {
    const cursor = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['northline', 'run-events', runId]), after: { createdAt: events[0].created_at, id: firstId } })).toString('base64url');
    const page = parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?limit=2&cursor=${cursor}`), runId);
    const db = dbForPage(events.slice(1), 3);
    const result = await getRunEventPage(staff, runId, page);
    expect(result?.items[0]?.id).toBe(secondId);
    expect(result?.items[0]?.metadata).toBeUndefined();
    expect(db.eventQuery.or).toHaveBeenCalledWith(`created_at.gt.${events[0].created_at},and(created_at.eq.${events[0].created_at},id.gt.${firstId})`);

    const staffFirstPage = parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?limit=1`), runId);
    dbForPage(events.slice(0, 1), 3);
    const staffFirst = await getRunEventPage(staff, runId, staffFirstPage);
    expect(staffFirst?.items[0]?.metadata?.reviewEvidence).toEqual({ private: true });
  });

  it('rejects unknown or duplicate query parameters and malformed/scoped cursors', () => {
    expect(() => parseRunEventPage(new Request('http://localhost/api/v1/runs/not-a-uuid/events/page'), 'not-a-uuid')).toThrow(/run ID must be a UUID/);
    expect(() => parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?limit=1&limit=2`), runId)).toThrow(/valid run event page cursor/);
    expect(() => parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?unexpected=x`), runId)).toThrow(/valid run event page cursor/);
    const wrongScope = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['northline', 'run-events', 'other']), after: { createdAt: events[0].created_at, id: firstId } })).toString('base64url');
    expect(() => parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?cursor=${wrongScope}`), runId)).toThrow(/valid run event page cursor/);
    const extraKey = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['northline', 'run-events', runId]), after: { createdAt: events[0].created_at, id: firstId, extra: true } })).toString('base64url');
    expect(() => parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?cursor=${extraKey}`), runId)).toThrow(/valid run event page cursor/);
    const invalidTimestamp = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['northline', 'run-events', runId]), after: { createdAt: '2026-13-03T00:00:00.123456+00:00', id: firstId } })).toString('base64url');
    expect(() => parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?cursor=${invalidTimestamp}`), runId)).toThrow(/valid run event page cursor/);
    const invalidEventId = Buffer.from(JSON.stringify({ v: 1, scope: JSON.stringify(['northline', 'run-events', runId]), after: { createdAt: events[0].created_at, id: 'not-a-uuid' } })).toString('base64url');
    expect(() => parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page?cursor=${invalidEventId}`), runId)).toThrow(/valid run event page cursor/);
    expect(() => parseRunSummaryRequest(new Request(`http://localhost/api/v1/runs/${runId}/summary?unexpected=x`))).toThrow(/no query parameters/);
    expect(() => parseRunSummaryRequest(new Request(`http://localhost/api/v1/runs/${runId}/summary?x=1&x=2`))).toThrow(/no query parameters/);
    expect(() => parseRunSummaryRequest(new Request(`http://localhost/api/v1/runs/${runId}/summary`))).not.toThrow();
  });

  it('checks tenant and customer ownership before querying events', async () => {
    const db = dbForPage();
    const page = parseRunEventPage(new Request(`http://localhost/api/v1/runs/${runId}/events/page`), runId);
    await expect(getRunEventPage({ ...customer, actorId: 'jordan', customerId: 'jordan' }, runId, page)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(db.runQuery.maybeSingle).toHaveBeenCalledOnce();
    expect(db.eventQuery.select).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.isDbConfigured.mockReturnValue(true);
    await expect(getRunEventPage({ ...customer, customerId: undefined }, runId, page)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
