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

import { getDashboardMetrics } from '../../src/server/repositories/reads';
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
