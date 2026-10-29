import { z } from 'zod';
import type { RecommendationFeedbackWorkspace } from '../../contracts';
import type { Principal } from '../auth';
import type { ExternalAgentPrincipal } from '../policies/external-agent';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import { id, idempotencyKey } from '../validation';
import type { ProductStock } from '../repositories/reads';
import type { RecommendationFeedbackSignal } from '../domain/recommendation-ranking';

const workspace = z.object({ customerId: id, revision: z.number().int().nonnegative().safe(), feedback: z.array(z.object({
  productId: id, productName: z.string().min(1).max(300), value: z.enum(['more_like_this', 'not_for_me']), updatedAt: z.string().datetime({ offset: true }),
})) });
export const recommendationFeedbackInput = z.object({ customerId: id, productId: id, value: z.enum(['more_like_this', 'not_for_me', 'clear']),
  expectedFeedbackRevision: z.number().int().nonnegative().max(2_147_483_647), idempotencyKey }).strict();

function access(principal: Principal, customer: string, mutation = false) {
  if (!principal || principal.orgId !== ORG_ID || (principal.role === 'customer'
    ? principal.customerId !== customer || principal.actorId !== customer
    : mutation || !['operator', 'manager'].includes(principal.role))) throw new AppError('UNAUTHORIZED', 'This recommendation feedback is outside your session.');
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'Recommendation feedback requires the configured local database.');
  }
}
function view(value: unknown, customer: string, mutation = false): RecommendationFeedbackWorkspace {
  const parsed = workspace.safeParse(value);
  if (!parsed.success || new Set(parsed.data.feedback.map(item => item.productId)).size !== parsed.data.feedback.length) {
    throw new AppError('INTERNAL_ERROR', 'The persisted recommendation feedback could not be verified.');
  }
  if (parsed.data.customerId !== customer) throw new AppError(mutation ? 'INTERNAL_ERROR' : 'UNAUTHORIZED', 'The recommendation feedback belongs to another customer.');
  return parsed.data;
}
export async function getRecommendationFeedback(principal: Principal, customerId: string): Promise<RecommendationFeedbackWorkspace> {
  access(principal, id.parse(customerId));
  return view(await rpc('ambassadors_local_recommendation_feedback_get', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customerId }), customerId);
}
// Internal personalization read; checkpoint authority remains with the A2A executor.
export async function getExternalAgentRecommendationFeedback(principal: ExternalAgentPrincipal): Promise<RecommendationFeedbackWorkspace> {
  if (!principal || principal.orgId !== ORG_ID || principal.actorId !== 'personal_agent_demo' || !id.safeParse(principal.customerId).success) {
    throw new AppError('UNAUTHORIZED', 'This recommendation feedback is outside the delegated customer scope.');
  }
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) {
    throw new AppError('NOT_CONFIGURED', 'Recommendation feedback requires the configured local database.');
  }
  return view(await rpc('ambassadors_local_a2a_feedback_get', { p_org: principal.orgId, p_customer: principal.customerId }), principal.customerId);
}
export async function setRecommendationFeedback(principal: Principal, input: z.infer<typeof recommendationFeedbackInput>): Promise<RecommendationFeedbackWorkspace> {
  access(principal, input.customerId, true);
  const parsed = recommendationFeedbackInput.parse(input);
  return view(await rpc('ambassadors_local_recommendation_feedback_set', { p_org: ORG_ID, p_actor: principal.actorId, p_product: parsed.productId,
    p_value: parsed.value, p_expected_revision: parsed.expectedFeedbackRevision, p_key: parsed.idempotencyKey }), parsed.customerId, true);
}
export function recommendationFeedbackSignals(feedback: RecommendationFeedbackWorkspace, inventory: ProductStock[]): RecommendationFeedbackSignal[] {
  return feedback.feedback.flatMap(item => {
    const product = inventory.find(row => row.product.id === item.productId)?.product;
    return product ? [{ product, value: item.value }] : [];
  });
}
