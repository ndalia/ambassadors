import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isDbConfigured: vi.fn(),
  getDb: vi.fn(),
  from: vi.fn(),
  eq: vi.fn(),
  campaign: { data: { status: 'sent' } as { status: string } | null, error: null as unknown },
  recommendationSet: {
    data: {
      campaign_id: 'fall-edit',
      customer_id: 'maya',
      generated_at: '2026-10-26T18:45:12.123Z',
      ranked_products: [] as unknown[],
    } as Record<string, unknown> | null,
    error: null as unknown,
  },
}));

vi.mock('../../src/server/db', () => ({
  isDbConfigured: mocks.isDbConfigured,
  getDb: mocks.getDb,
  ORG_ID: 'northline',
}));

import type { Principal } from '../../src/server/auth';
import { issueSession } from '../../src/server/auth';
import { getPersistedRecommendationSet } from '../../src/server/domain/persisted-recommendations';
import { customers, products } from '../../src/fixtures/demo-data';
import { rankRecommendations } from '../../src/server/domain/recommendation-ranking';
import { GET as getCampaignRecommendations } from '../../src/app/api/v1/campaigns/[id]/recommendations/route';

const maya: Principal = { actorId: 'maya', role: 'customer', customerId: 'maya', orgId: 'northline', expiresAt: Date.now() + 10000 };
const jordan: Principal = { actorId: 'jordan', role: 'customer', customerId: 'jordan', orgId: 'northline', expiresAt: Date.now() + 10000 };
const operator: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 10000 };

function configureDb() {
  const db = {
    from: vi.fn((table: string) => {
      const result = table === 'campaigns' ? mocks.campaign : mocks.recommendationSet;
      const query = {
        select: vi.fn(),
        eq: vi.fn(),
        maybeSingle: vi.fn().mockResolvedValue(result),
      };
      query.select.mockReturnValue(query);
      query.eq.mockImplementation((column: string, value: string) => {
        mocks.eq(table, column, value);
        return query;
      });
      return query;
    }),
  };
  mocks.getDb.mockReturnValue(db);
  mocks.from = db.from;
  return db;
}

function recommendationRow(rankedProducts: unknown[], generatedAt = '2026-10-26T18:45:12.123Z') {
  return {
    data: {
      campaign_id: 'fall-edit',
      customer_id: 'maya',
      generated_at: generatedAt,
      ranked_products: rankedProducts,
    },
    error: null,
  };
}

function routeRequest(path: string, persona = 'maya', campaignId = 'fall-edit') {
  const session = issueSession(persona);
  const cookie = session.cookie.split(';', 1)[0];
  return getCampaignRecommendations(
    new Request(`http://localhost/api/v1/campaigns/${campaignId}/recommendations${path}`, {
      headers: { host: 'localhost', cookie },
    }),
    { params: Promise.resolve({ id: campaignId }) },
  );
}

afterEach(() => vi.unstubAllEnvs());

describe('getPersistedRecommendationSet', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.isDbConfigured.mockReturnValue(true);
    mocks.campaign = { data: { status: 'sent' }, error: null };
    mocks.recommendationSet = recommendationRow([]);
    configureDb();
  });

  it('requires configured persistence before reading principal scope', async () => {
    mocks.isDbConfigured.mockReturnValue(false);
    await expect(getPersistedRecommendationSet('fall-edit', 'maya', null as unknown as Principal))
      .rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it('returns the saved order, scores, original reasons, and timestamp without querying current catalog', async () => {
    mocks.recommendationSet = recommendationRow([
      { productId: 'shirt-navy-01', score: 67, reason: 'Stored reason B.', styleMatches: ['classic'] },
      { productId: 'denim-wide-01', score: 61, reason: 'Stored reason A.', styleMatches: ['wide-leg'] },
    ], '2026-10-26T11:45:12.123-07:00');
    const db = configureDb();

    await expect(getPersistedRecommendationSet('fall-edit', 'maya', maya)).resolves.toEqual({
      campaignId: 'fall-edit',
      customerId: 'maya',
      generatedAt: '2026-10-26T18:45:12.123Z',
      recommendations: [
        { productId: 'shirt-navy-01', score: 67, reason: 'Stored reason B.' },
        { productId: 'denim-wide-01', score: 61, reason: 'Stored reason A.' },
      ],
    });
    expect(db.from.mock.calls.map(([table]) => table)).toEqual(['campaigns', 'recommendation_sets']);
    expect(db.from).toHaveBeenCalledWith('recommendation_sets');
    expect(mocks.eq).toHaveBeenCalledWith('campaigns', 'org_id', 'northline');
    expect(mocks.eq).toHaveBeenCalledWith('recommendation_sets', 'org_id', 'northline');
    expect(mocks.eq).toHaveBeenCalledWith('recommendation_sets', 'campaign_id', 'fall-edit');
    expect(mocks.eq).toHaveBeenCalledWith('recommendation_sets', 'customer_id', 'maya');
  });

  it('allows staff to read a saved preview while its campaign is still a draft', async () => {
    mocks.campaign = { data: { status: 'draft' }, error: null };
    mocks.recommendationSet = recommendationRow([{ productId: 'tee-black-01', score: 50, reason: 'Saved explanation.' }]);

    await expect(getPersistedRecommendationSet('fall-edit', 'maya', operator)).resolves.toMatchObject({
      recommendations: [{ productId: 'tee-black-01', score: 50, reason: 'Saved explanation.' }],
    });
  });

  it.each([
    ['2026-10-26T18:45:12.123+00:00', '2026-10-26T18:45:12.123Z'],
    ['2026-10-26T11:45:12.123-07:00', '2026-10-26T18:45:12.123Z'],
    ['2026-10-26T18:45:12.123456+00:00', '2026-10-26T18:45:12.123Z'],
    ['2026-10-26T11:45:12.123456-07:00', '2026-10-26T18:45:12.123Z'],
    ['2026-10-26T18:45:12.123000+00:00', '2026-10-26T18:45:12.123Z'],
  ])('canonicalizes PostgreSQL timestamp %s to millisecond UTC form %s', async (storedTimestamp, expectedTimestamp) => {
    mocks.recommendationSet = recommendationRow([{ productId: 'tee-black-01', score: 50, reason: 'Saved explanation.' }]);
    mocks.recommendationSet.data!.generated_at = storedTimestamp;
    expect((await getPersistedRecommendationSet('fall-edit', 'maya', maya)).generatedAt)
      .toBe(expectedTimestamp);
  });

  it('hides another customer’s set from a customer principal', async () => {
    await expect(getPersistedRecommendationSet('fall-edit', 'maya', jordan))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('hides an organization mismatch and a draft campaign from customers', async () => {
    const wrongOrg = { ...maya, orgId: 'other-org' } as unknown as Principal;
    await expect(getPersistedRecommendationSet('fall-edit', 'maya', wrongOrg))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.from).not.toHaveBeenCalled();

    mocks.campaign = { data: { status: 'draft' }, error: null };
    await expect(getPersistedRecommendationSet('fall-edit', 'maya', maya))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith('campaigns');
  });

  it('uses only saved legacy factors and reports when an old explanation was not captured', async () => {
    mocks.recommendationSet = recommendationRow([
      { productId: 'denim-wide-01', score: 61, styleMatches: ['classic', 'wide-leg'], colorMatch: true, withinBudget: true, sale: true, onlineQty: 0, storeQty: 3 },
      { productId: 'tee-black-01', score: 40 },
    ]);

    await expect(getPersistedRecommendationSet('fall-edit', 'maya', maya)).resolves.toMatchObject({
      recommendations: [
        {
          productId: 'denim-wide-01',
          score: 61,
          reason: 'Recommended because it matched the saved classic and wide-leg style preferences, matched a saved preferred color, was within the saved budget, was on sale, was available at SF-STORE (3 in stock).',
        },
        { productId: 'tee-black-01', score: 40, reason: 'Original explanation was not captured.' },
      ],
    });
  });

  it('returns the same not-found result for missing rows and campaigns', async () => {
    mocks.recommendationSet = { data: null, error: null };
    await expect(getPersistedRecommendationSet('fall-edit', 'maya', maya))
      .rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Recommendation set not found.' });

    mocks.campaign = { data: null, error: null };
    await expect(getPersistedRecommendationSet('unknown-campaign', 'maya', maya))
      .rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Recommendation set not found.' });
  });

  it('returns an intentionally empty saved snapshot without fresh ranking or catalog reads', async () => {
    mocks.recommendationSet = recommendationRow([]);
    const db = configureDb();
    await expect(getPersistedRecommendationSet('fall-edit', 'maya', maya)).resolves.toMatchObject({ recommendations: [] });
    expect(db.from.mock.calls.map(([table]) => table)).toEqual(['campaigns', 'recommendation_sets']);
  });

  it('rejects malformed persisted rankings as an internal data error', async () => {
    for (const rankedProducts of [null, {}, [{ productId: '', score: 20 }], [{ productId: 'tee-black-01', score: Number.NaN }]]) {
      mocks.recommendationSet = recommendationRow(rankedProducts as unknown[]);
      await expect(getPersistedRecommendationSet('fall-edit', 'maya', maya))
        .rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    }
  });

  it('stores the original ranking explanation in internal provenance without changing recommendation DTOs', () => {
    const ranked = rankRecommendations(customers[0], products.map(product => ({
      product,
      onlineQty: product.id === 'denim-wide-01' ? 0 : 12,
      storeQty: product.id === 'denim-wide-01' ? 3 : 5,
    })));
    expect(ranked.provenance[0].reason).toBe(ranked.recommendations[0].reason);
  });

  it('serves the authenticated persisted route and maps authorization, input, and missing errors', async () => {
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
    vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'x'.repeat(32));

    mocks.recommendationSet = recommendationRow([{ productId: 'tee-black-01', score: 50, reason: 'Stored explanation.' }]);
    const success = await routeRequest('?customerId=maya');
    expect(success.status).toBe(200);
    expect(await success.json()).toMatchObject({ ok: true, data: { campaignId: 'fall-edit', customerId: 'maya' } });

    const malformed = await routeRequest('?customerId=');
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });

    const wrongCustomer = await routeRequest('?customerId=maya', 'jordan');
    expect(wrongCustomer.status).toBe(403);
    expect(await wrongCustomer.json()).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });

    mocks.campaign = { data: { status: 'draft' }, error: null };
    const unsent = await routeRequest('?customerId=maya');
    expect(unsent.status).toBe(403);
    expect(await unsent.json()).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });

    mocks.campaign = { data: { status: 'sent' }, error: null };
    mocks.recommendationSet = { data: null, error: null };
    const missing = await routeRequest('?customerId=maya');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('returns NOT_CONFIGURED without requiring a principal or falling back to fixtures', async () => {
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    mocks.isDbConfigured.mockReturnValue(false);
    const response = await getCampaignRecommendations(
      new Request('http://localhost/api/v1/campaigns/fall-edit/recommendations?customerId=maya', { headers: { host: 'localhost' } }),
      { params: Promise.resolve({ id: 'fall-edit' }) },
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'NOT_CONFIGURED' } });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
});
