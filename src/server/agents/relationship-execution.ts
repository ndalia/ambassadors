import type { RelationshipExecutionWorkspace, RelationshipObjectiveWorkspace } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, rpc } from '../db';
import { AppError } from '../errors';
import { getRecoveryCase } from './recovery-offers';

export function relationshipExecutionEnabled(): boolean {
  return process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'
    && process.env.AMBASSADORS_RELATIONSHIP_EXECUTION_ENABLED === 'true'
    && process.env.AMBASSADORS_RECOVERY_OFFERS_ENABLED === 'true' && isDbConfigured();
}
export async function getRelationshipExecution(principal: Principal, workspace: RelationshipObjectiveWorkspace): Promise<RelationshipExecutionWorkspace> {
  if (!workspace.objective) return { enabled: relationshipExecutionEnabled(), preview: null, unavailableReason: 'Start a relationship objective to prepare a governed recovery action.', latest: null, history: [], historyLimit: 20 };
  let productId: string | null = null;
  let recommendationReason: string | undefined;
  if (workspace.proposal?.state === 'pending' && workspace.proposal.kind === 'delivery_recovery_review'
    && process.env.AMBASSADORS_RECOVERY_OFFERS_ENABLED === 'true') {
    const detail = await getRecoveryCase(principal, workspace.proposal.source.id);
    if (detail.recoveryCase.customerId !== workspace.customerId) throw new AppError('INTERNAL_ERROR', 'The recovery case is outside this relationship.');
    productId = detail.matches[0]?.product.id ?? null;
    recommendationReason = detail.matches[0]?.reason;
  }
  const result = await rpc<RelationshipExecutionWorkspace>('ambassadors_relationship_execution_get', {
    p_org: principal.orgId, p_actor: principal.actorId, p_customer: workspace.customerId, p_product: productId,
  });
  if (!result || !Array.isArray(result.history) || result.latest === undefined) throw new AppError('INTERNAL_ERROR', 'The execution workspace could not be verified.');
  const records = [result.latest, ...result.history].filter(item => item !== null);
  if (!Array.isArray(result.history) || result.history.length > 20 || records.some(item => !item?.grant || item.grant.customerId !== workspace.customerId
    || item.grant.objectiveId !== workspace.objective?.id || (item.receipt && (item.receipt.grantId !== item.grant.id || item.receipt.actor !== 'brand_agent')))
    || (result.preview && (result.preview.customerId !== workspace.customerId || result.preview.objectiveId !== workspace.objective?.id || result.preview.proposalId !== workspace.proposal?.id))) {
    throw new AppError('INTERNAL_ERROR', 'The execution workspace could not be verified.');
  }
  return { ...result, enabled: relationshipExecutionEnabled(),
    preview: result.preview && result.preview.product.id === productId && recommendationReason
      ? { ...result.preview, reason: recommendationReason } : result.preview };
}
export async function processNextRelationshipExecution(): Promise<{ processed: boolean; objectiveId?: string; state?: string }> {
  if (!relationshipExecutionEnabled()) return { processed: false };
  return rpc('ambassadors_relationship_execution_tick', { p_org: 'northline' });
}
