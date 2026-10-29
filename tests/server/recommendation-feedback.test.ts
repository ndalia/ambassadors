import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn(() => true) }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: mocks.rpc, isDbConfigured: mocks.configured }));
import { getExternalAgentRecommendationFeedback, getRecommendationFeedback, setRecommendationFeedback } from '../../src/server/agents/recommendation-feedback';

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

const external = { actorId: 'personal_agent_demo' as const, customerId: 'maya', orgId: 'northline' as const, allowPurchases: false };
describe('external recommendation feedback internal read', () => {
  it('uses only verified external customer and organization without fabricating an actor', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true'; mocks.configured.mockReturnValue(true); mocks.rpc.mockResolvedValue(workspace);
    expect(await getExternalAgentRecommendationFeedback(external)).toEqual(workspace);
    expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_local_a2a_feedback_get', { p_org: 'northline', p_customer: 'maya' });
  });
  it('rejects foreign organization, invalid identity, missing configuration and foreign or malformed workspace', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'local'; process.env.AMBASSADORS_LOCAL_DEMO = 'true'; mocks.configured.mockReturnValue(true);
    await expect(getExternalAgentRecommendationFeedback({ ...external, orgId: 'other' as 'northline' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getExternalAgentRecommendationFeedback({ ...external, actorId: 'maya' as 'personal_agent_demo' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    mocks.configured.mockReturnValueOnce(false);
    await expect(getExternalAgentRecommendationFeedback(external)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    mocks.rpc.mockResolvedValueOnce({ ...workspace, customerId: 'other' });
    await expect(getExternalAgentRecommendationFeedback(external)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    mocks.rpc.mockResolvedValueOnce({ ...workspace, feedback: [...workspace.feedback, ...workspace.feedback] });
    await expect(getExternalAgentRecommendationFeedback(external)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    mocks.rpc.mockRejectedValueOnce(new Error('missing RPC'));
    await expect(getExternalAgentRecommendationFeedback(external)).rejects.toThrow('missing RPC');
  });
  it('never reads the local RPC outside configured local demo mode', async () => {
    process.env.AMBASSADORS_AUTH_MODE = 'supabase'; process.env.AMBASSADORS_LOCAL_DEMO = 'true';
    await expect(getExternalAgentRecommendationFeedback(external)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
