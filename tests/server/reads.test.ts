import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  getDb: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: mocks.isDbConfigured,
  getDb: mocks.getDb,
  ORG_ID: 'northline',
  rpc: mocks.rpc,
}));

import { getDashboardMetrics, getRun } from '../../src/server/repositories/reads';
import { seededMetrics } from '../../src/fixtures/demo-data';

describe('dashboard read adapter', () => {
  beforeEach(() => vi.resetAllMocks());

  it('uses seeded metrics only when no database is configured', async () => {
    mocks.isDbConfigured.mockReturnValue(false);
    await expect(getDashboardMetrics()).resolves.toBe(seededMetrics);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('uses one tenant-scoped aggregate RPC so PostgREST row caps cannot truncate counts', async () => {
    const metrics = {
      totalRequests: 2401,
      completedOutcomes: 1812,
      orders: 905,
      escalations: 127,
      operatorMinutes: 412,
      automatedPlaybookReuses: 83,
      a2aRequests: 119,
      topFailureCodes: [{ code: 'STORE_FULFILLMENT_RULE_MISSING', count: 120 }],
      dataMode: 'live_demo' as const,
    };
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.rpc.mockResolvedValue(metrics);

    await expect(getDashboardMetrics()).resolves.toEqual(metrics);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_dashboard_metrics', { p_org: 'northline' });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});


describe('persisted event mapping', () => {
  it('preserves the dedicated checkout closure event rather than relabeling it as a tool call', async () => {
    mocks.isDbConfigured.mockReturnValue(true);
    const event = { id: 'closure-event', run_id: null, event_type: 'checkout_request_closed', actor_type: 'customer',
      created_at: '2026-10-29T19:00:00Z', summary: 'Saved checkout closed.',
      redacted_data: { closureId: 'closure-id', customerId: 'maya', productId: 'saved-product' } };
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'run-id', customer_id: 'maya', state: 'requested', task: 'Inspect' }, error: null }) };
    query.order.mockReturnValueOnce(query).mockResolvedValueOnce({ data: [event], error: null });
    mocks.getDb.mockReturnValue({ from: vi.fn().mockReturnValue(query) });
    const result = await getRun('run-id');
    expect(result?.events).toEqual([{ id: 'closure-event', runId: '', type: 'checkout_request_closed', actor: 'customer',
      timestamp: event.created_at, summary: event.summary, metadata: event.redacted_data }]);
  });
});
