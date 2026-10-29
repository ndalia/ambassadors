import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, RecommendationFeedbackValue } from '../../src/contracts';
import type { Principal } from '../../src/server/auth';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true, exists: vi.fn(), customer: vi.fn(), inventory: vi.fn(), save: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/repositories/reads', () => ({ campaignExists: m.exists, getCustomer: m.customer, getCatalogWithStock: m.inventory, saveRecommendationSet: m.save }));
import { issueSession } from '../../src/server/auth';
import { previewCampaign } from '../../src/server/domain/recommendations';
import { POST } from '../../src/app/api/v1/campaigns/preview/route';
import { AppError } from '../../src/server/errors';

const principal: Principal = { actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60000 };
const customer = { id: 'maya', name: 'Maya', segment: 'new', preferredStyles: ['technical'], preferredColors: ['navy'], size: 'M', budgetCents: 10000, consented: true };
const product = (id: string, color = 'navy', priceCents = 6000, category = 'shirt', tags = ['technical']): Product => ({ id, name: id, color, priceCents, category, tags, isSale: false, imageHint: '' });
const products = [product('anchor'), product('second-anchor'), product('similar'), product('over-budget', 'red', 20000, 'dress', ['bold']), product('sold-out')];
let votes: { productId: string; productName: string; value: RecommendationFeedbackValue; updatedAt: string }[];
function vote(productId: string, value: RecommendationFeedbackValue) { return { productId, productName: productId, value, updatedAt: '2026-10-29T00:00:00Z' }; }
function request(persona = 'manager_demo', extra: Record<string, unknown> = {}) {
  return new Request('http://127.0.0.1:3000/api/v1/campaigns/preview', { method: 'POST', headers: { origin: 'http://127.0.0.1:3000',
    'content-type': 'application/json', cookie: issueSession(persona).cookie.split(';')[0]! }, body: JSON.stringify({ campaignId: 'fall-edit', customerId: 'maya', ...extra }) });
}
beforeEach(() => {
  vi.resetAllMocks(); m.configured = true; votes = [];
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'campaign-feedback-test-session-secret-at-least-32-characters');
  m.exists.mockResolvedValue(true); m.customer.mockResolvedValue(customer);
  m.inventory.mockResolvedValue(products.map(product => ({ product, onlineQty: product.id === 'sold-out' ? 0 : 3, storeQty: 0 })));
  m.save.mockResolvedValue('2026-10-29T20:00:00.000Z');
  m.rpc.mockImplementation(async (name: string) => {
    if (name === 'ambassadors_local_recommendation_feedback_get') return { customerId: 'maya', revision: 2, feedback: votes };
    throw new Error(`Unexpected RPC ${name}`);
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('fresh campaign previews with persisted explicit feedback', () => {
  it('excludes exact disliked products from returned and saved provenance while retaining similar and baseline candidates', async () => {
    votes = [vote('anchor', 'not_for_me')];
    const result = await previewCampaign('fall-edit', 'maya', principal);
    expect(result.recommendations.map(item => item.productId)).not.toContain('anchor');
    expect(result.recommendations.map(item => item.productId)).toEqual(expect.arrayContaining(['similar', 'over-budget', 'sold-out']));
    expect(m.save.mock.calls[0]![1].map((item: { productId: string }) => item.productId)).not.toContain('anchor');
    expect(m.save.mock.calls[0]![0].recommendations).toEqual(result.recommendations);
    expect(m.save.mock.calls[0]![2]).toBe('operator_demo');
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_recommendation_feedback_get', { p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya' });
  });

  it('adds bounded like scores and explanations then restores the baseline after choices clear', async () => {
    const before = await previewCampaign('fall-edit', 'maya', principal);
    votes = [vote('anchor', 'more_like_this'), vote('second-anchor', 'more_like_this')];
    const liked = await previewCampaign('fall-edit', 'maya', principal);
    const score = (set: typeof before, id: string) => set.recommendations.find(item => item.productId === id)!.score;
    expect(score(liked, 'similar') - score(before, 'similar')).toBe(12);
    expect(liked.recommendations.find(item => item.productId === 'similar')!.reason).toContain('Your feedback on anchor adds 12 points');
    expect(m.save.mock.calls[1]![1].find((item: { productId: string }) => item.productId === 'similar').scoreComponents.feedback).toBe(12);
    votes = [];
    expect((await previewCampaign('fall-edit', 'maya', principal)).recommendations).toEqual(before.recommendations);
  });

  it('saves a valid empty preview when every current product is disliked', async () => {
    votes = products.map(product => vote(product.id, 'not_for_me'));
    const result = await previewCampaign('fall-edit', 'maya', principal);
    expect(result.recommendations).toEqual([]);
    expect(m.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recommendations: [] }), [], 'operator_demo');
  });

  it('passes the real authenticated staff principal through the preview route', async () => {
    votes = [vote('anchor', 'not_for_me')];
    const response = await POST(request()); expect(response.status).toBe(200);
    expect((await response.json()).data.recommendations.map((item: { productId: string }) => item.productId)).not.toContain('anchor');
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_recommendation_feedback_get', { p_org: 'northline', p_actor: 'manager_demo', p_customer: 'maya' });
    expect(m.save.mock.calls[0]![2]).toBe('manager_demo');
  });

  it('denies customer and foreign-organization service callers before reads or persistence', async () => {
    for (const changed of [{ role: 'customer', customerId: 'maya', actorId: 'maya' }, { orgId: 'other' }]) {
      await expect(previewCampaign('fall-edit', 'maya', { ...principal, ...changed } as Principal)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    expect((await POST(request('maya'))).status).toBe(403);
    expect(m.exists).not.toHaveBeenCalled(); expect(m.customer).not.toHaveBeenCalled(); expect(m.inventory).not.toHaveBeenCalled(); expect(m.save).not.toHaveBeenCalled();
  });

  it('rejects malformed and foreign feedback snapshots instead of saving a baseline fallback', async () => {
    for (const snapshot of [{ customerId: 'jordan', revision: 2, feedback: [] }, { customerId: 'maya', revision: -1, feedback: [] },
      { customerId: 'maya', revision: 2, feedback: [vote('anchor', 'not_for_me'), vote('anchor', 'not_for_me')] },
      { customerId: 'maya', revision: 2, feedback: [{ ...vote('anchor', 'not_for_me'), value: 'unknown' }] }]) {
      m.rpc.mockResolvedValueOnce(snapshot);
      await expect(previewCampaign('fall-edit', 'maya', principal)).rejects.toMatchObject({ code: snapshot.customerId === 'jordan' ? 'UNAUTHORIZED' : 'INTERNAL_ERROR' });
    }
    expect(m.save).not.toHaveBeenCalled();
  });

  it('fails closed on local feedback RPC errors and missing local configuration', async () => {
    m.rpc.mockRejectedValueOnce(new AppError('INTERNAL_ERROR', 'Feedback storage unavailable.'));
    await expect(previewCampaign('fall-edit', 'maya', principal)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    m.configured = false;
    await expect(previewCampaign('fall-edit', 'maya', principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    m.configured = true; vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    await expect(previewCampaign('fall-edit', 'maya', principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_AUTH_MODE', '');
    await expect(previewCampaign('fall-edit', 'maya', principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.save).not.toHaveBeenCalled();
  });

  it('keeps hosted ranking on its existing baseline without reading the local-only feedback schema', async () => {
    const baseline = await previewCampaign('fall-edit', 'maya', principal);
    m.rpc.mockClear(); votes = products.map(product => vote(product.id, 'not_for_me'));
    vi.stubEnv('AMBASSADORS_AUTH_MODE', ' SUPABASE '); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'false');
    const hosted = await previewCampaign('fall-edit', 'maya', principal);
    expect(hosted.recommendations).toEqual(baseline.recommendations);
    expect(m.rpc).not.toHaveBeenCalled(); expect(m.save).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'operator_demo');
  });
});
