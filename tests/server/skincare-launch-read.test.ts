import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  isDbConfigured: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  ORG_ID: 'northline',
  getDb: mocks.getDb,
  isDbConfigured: mocks.isDbConfigured,
  rpc: vi.fn(),
}));

import { getCurrentSkincareLaunchProduct } from '../../src/server/repositories/reads';

function row(id: string, name = 'Dew Drop', launch: Record<string, string> | null = { campaignId: 'dew-drop', earlyAccessAt: '2026-11-01T00:00:00.000Z', publicReleaseAt: '2026-11-05T00:00:00.000Z' }) {
  return { id, name, category: 'skincare', color: 'rose', tags: ['ritual'], price_cents: 2400, is_sale: false,
    beauty: { routineStep: 'lip', benefits: ['hydrating'], features: ['soft'], launch } };
}

describe('bounded skincare launch read', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.isDbConfigured.mockReturnValue(true);
  });

  it('uses one tenant-scoped deterministic row with a server-side limit', async () => {
    const query = { select: vi.fn(), eq: vi.fn(), not: vi.fn(), order: vi.fn(), limit: vi.fn(), maybeSingle: vi.fn() };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.not.mockReturnValue(query);
    query.order.mockReturnValue(query); query.limit.mockReturnValue(query);
    const nullLaunch = row('a-null-launch', 'A Null Launch', null);
    const validLaunch = row('dew-drop', 'Dew Drop');
    query.maybeSingle.mockImplementation(async () => ({ data: query.not.mock.calls[0]?.[0] === 'beauty->>launch' ? validLaunch : nullLaunch, error: null }));
    const from = vi.fn().mockReturnValue(query);
    mocks.getDb.mockReturnValue({ from });

    await expect(getCurrentSkincareLaunchProduct()).resolves.toMatchObject({ id: 'dew-drop', name: 'Dew Drop' });
    expect(from).toHaveBeenCalledExactlyOnceWith('products');
    expect(query.select).toHaveBeenCalledExactlyOnceWith('*');
    expect(query.eq).toHaveBeenCalledExactlyOnceWith('org_id', 'northline');
    expect(query.not).toHaveBeenCalledExactlyOnceWith('beauty->>launch', 'is', null);
    expect(query.order.mock.calls).toEqual([['name'], ['id']]);
    expect(query.limit).toHaveBeenCalledExactlyOnceWith(1);
    expect(query.maybeSingle).toHaveBeenCalledExactlyOnceWith();
  });

  it('returns null when the tenant has no current launch', async () => {
    const query = { select: vi.fn(), eq: vi.fn(), not: vi.fn(), order: vi.fn(), limit: vi.fn(), maybeSingle: vi.fn() };
    query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.not.mockReturnValue(query);
    query.order.mockReturnValue(query); query.limit.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.getDb.mockReturnValue({ from: vi.fn().mockReturnValue(query) });

    await expect(getCurrentSkincareLaunchProduct()).resolves.toBeNull();
  });

  it('keeps the fixture fallback when the database is not configured', async () => {
    mocks.isDbConfigured.mockReturnValue(false);

    await expect(getCurrentSkincareLaunchProduct()).resolves.toBeNull();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
