import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../src/contracts';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../src/server/db', () => ({
  ORG_ID: 'northline',
  isDbConfigured: mocks.isDbConfigured,
  rpc: mocks.rpc,
}));

import { parseCaseTriagePage, getCaseTriagePage } from '../../src/server/case-triage';
import { getCustomerPage, parsePage } from '../../src/server/repositories/pages';
import { getSkincareAudience } from '../../src/server/repositories/reads';

const product: Product = {
  id: 'dew-lip-drop',
  name: 'Dew Lip Drop',
  category: 'lip',
  color: 'rose',
  tags: ['skincare'],
  priceCents: 2400,
  isSale: false,
  imageHint: 'rose lip',
  beauty: {
    routineStep: 'lip',
    benefits: ['hydrating'],
    features: ['simulated'],
    launch: {
      campaignId: 'dew-drop',
      earlyAccessAt: '2026-11-01T00:00:00.000Z',
      publicReleaseAt: '2026-11-02T00:00:00.000Z',
    },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.isDbConfigured.mockReturnValue(true);
});

describe('audited stable read RPC callers', () => {
  it('opts only customer page, case triage, and audience count RPCs into SDK GET mode', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ items: [], total: 0, nextCursor: null, limit: 20 })
      .mockResolvedValueOnce({ items: [], total: 0, nextCursor: null, limit: 20 })
      .mockResolvedValueOnce({ total: 0, vip: 0, new: 0, returning: 0, eligible: 0 });

    await getCustomerPage(parsePage(new Request('http://127.0.0.1/api/v1/customers/page?limit=20'), 'customers'));
    await getCaseTriagePage(
      { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Number.MAX_SAFE_INTEGER },
      parseCaseTriagePage(new Request('http://127.0.0.1/api/v1/cases/triage/page?limit=20')),
    );
    await getSkincareAudience(product, '2026-11-03T00:00:00.000Z');

    expect(mocks.rpc).toHaveBeenNthCalledWith(1, 'ambassadors_local_customer_page', {
      p_org: 'northline', p_limit: 20,
    }, { get: true });
    expect(mocks.rpc).toHaveBeenNthCalledWith(2, 'ambassadors_case_triage_page', {
      p_org: 'northline', p_actor: 'operator_demo', p_limit: 20,
    }, { get: true });
    expect(mocks.rpc).toHaveBeenNthCalledWith(3, 'ambassadors_skincare_audience_counts', {
      p_org: 'northline', p_as_of: '2026-11-03T00:00:00.000Z',
      p_early_access_at: '2026-11-01T00:00:00.000Z',
      p_public_release_at: '2026-11-02T00:00:00.000Z',
    }, { get: true });
  });

  it('preserves a literal null search term while omitting absent optional arguments', async () => {
    mocks.rpc.mockResolvedValue({ items: [], total: 0, nextCursor: null, limit: 20 });

    await getCustomerPage(parsePage(new Request('http://127.0.0.1/api/v1/customers/page?q=null&limit=20'), 'customers'));

    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_customer_page', {
      p_org: 'northline', p_q: 'null', p_limit: 20,
    }, { get: true });
  });

  it('keeps null launch timestamps on the legacy POST RPC path', async () => {
    mocks.rpc.mockResolvedValue({ total: 0, vip: 0, new: 0, returning: 0, eligible: 0 });
    const noLaunch = { ...product, beauty: { ...product.beauty!, launch: undefined } };

    await getSkincareAudience(noLaunch, '2026-11-03T00:00:00.000Z');

    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_skincare_audience_counts', {
      p_org: 'northline', p_as_of: '2026-11-03T00:00:00.000Z', p_early_access_at: null, p_public_release_at: null,
    });
  });
});
