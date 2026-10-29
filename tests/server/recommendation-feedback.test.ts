import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn(() => true) }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc, isDbConfigured: mocks.configured }));
import { getRecommendationFeedback, setRecommendationFeedback } from '../../src/server/agents/recommendation-feedback';

const customer = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const input = { customerId: 'maya', productId: 'denim-wide-01', value: 'more_like_this' as const, expectedFeedbackRevision: 0, idempotencyKey: 'feedback-command-001' };
const workspace = { customerId: 'maya', revision: 1, feedback: [{ productId: 'denim-wide-01', productName: 'Denim', value: 'more_like_this', updatedAt: '2026-10-29T00:00:00Z' }] };
const priorMode = process.env.AMBASSADORS_AUTH_MODE;
const priorDemo = process.env.AMBASSADORS_LOCAL_DEMO;
afterEach(() => { process.env.AMBASSADORS_AUTH_MODE = priorMode; process.env.AMBASSADORS_LOCAL_DEMO = priorDemo; vi.clearAllMocks(); });
describe('recommendation feedback access', () => {
  it('binds writes to the customer and forwards revision and idempotency', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true'; mocks.rpc.mockResolvedValue(workspace);
    expect(await setRecommendationFeedback(customer, input)).toEqual(workspace);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_recommendation_feedback_set', expect.objectContaining({ p_actor: 'maya', p_product: input.productId, p_expected_revision: 0, p_key: input.idempotencyKey }));
    await expect(setRecommendationFeedback(customer, { ...input, customerId: 'other' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(setRecommendationFeedback({ ...customer, role: 'operator' }, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('fails closed when the feedback RPC is unavailable or returns an invalid snapshot', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true';
    mocks.rpc.mockRejectedValueOnce(new Error('missing RPC'));
    await expect(getRecommendationFeedback(customer, 'maya')).rejects.toThrow('missing RPC');
    mocks.rpc.mockResolvedValueOnce({ ...workspace, feedback: [...workspace.feedback, ...workspace.feedback] });
    await expect(getRecommendationFeedback(customer, 'maya')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('distinguishes a read ownership mismatch from an unverified mutation result', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true';
    mocks.rpc.mockResolvedValue({ ...workspace, customerId: 'other' });
    await expect(getRecommendationFeedback(customer, 'maya')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(setRecommendationFeedback(customer, input)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
