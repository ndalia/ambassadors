import { z } from 'zod';
import type { RelationshipOutcomes } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { AppError } from '../errors';

const count = z.number().int().nonnegative().safe();
const timestamp = z.string().datetime({ offset: true });
const reason = z.enum(['CONTACT_CHANGED','CONSENT_WITHDRAWN','MESSAGING_DISABLED','TRANSPORT_DISABLED','SOURCE_UNAVAILABLE',
  'PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN','LEASE_EXPIRED_BEFORE_SEND','LEASE_EXPIRED_AFTER_RESERVATION']);
const attention = z.object({ kind:z.enum(['incoming_reply','operator_response','recovery_offer','fulfillment_case']),id:z.uuid(),customerId:z.string().min(1).max(120),
  customerName:z.string().min(1).max(80),referenceId:z.uuid(),replyStatus:z.enum(['open','reviewed','resolved']).nullable(),
  status:z.enum(['open','reviewed','needs_attention','proposed','pending','in_progress']),reasonCode:reason.nullable(),createdAt:timestamp });
const outcomes = z.object({ asOf:timestamp,windowStart:timestamp,periodHours:z.literal(24),
  sales:z.object({completedOrders:count}),marketing:z.object({promotionsAccepted:count,followupsAccepted:count}),
  support:z.object({repliesReceived:count,repliesResolved:count,operatorRepliesAccepted:count,recoveryPurchasesCompleted:count}),
  backlog:z.object({fulfillmentCases:count,unresolvedReplies:count,pendingResponses:count,responseAttention:count,acknowledgedResponseUncertainty:count,pendingRecoveryApprovals:count}),
  attention:z.array(attention).max(5) }).refine(value=>Date.parse(value.asOf)-Date.parse(value.windowStart)===24*60*60*1000);

export async function getRelationshipOutcomes(principal: Principal): Promise<RelationshipOutcomes> {
  if (!principal || principal.orgId!==ORG_ID || !['operator','manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED','A staff session is required to view relationship outcomes.');
  if (process.env.AMBASSADORS_AUTH_MODE!=='local' || process.env.AMBASSADORS_LOCAL_DEMO!=='true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED','Relationship outcomes require the configured local database.');
  const result = outcomes.safeParse(await rpc('ambassadors_local_relationship_outcomes',{p_org:ORG_ID,p_actor:principal.actorId}));
  if (!result.success) throw new AppError('INTERNAL_ERROR','The persisted relationship outcomes could not be verified.');
  return result.data;
}
