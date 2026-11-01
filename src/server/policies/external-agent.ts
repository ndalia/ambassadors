import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError } from '../errors';
import { rpc } from '../db';
import { getHostedAppOrigin } from '../hosted-auth';
import { isSupabaseAuthMode } from '../auth';
import { enforceHostedRateLimit } from '../hosted-rate-limit';
import { hostedPilotSelected } from '../runtime';

export type ExternalAgentPrincipal = {
  actorId: 'personal_agent_demo';
  customerId: string;
  orgId: 'northline';
  allowPurchases: boolean;
  delegationId?: string;
};

export async function resolveExternalAgent(request: Request): Promise<ExternalAgentPrincipal> {
  if (!isSupabaseAuthMode()) return requireExternalAgent(request);
  if (hostedPilotSelected()) throw new AppError('NOT_CONFIGURED', 'External-agent transports are disabled in this invited hosted pilot.');
  await enforceHostedRateLimit('agent');
  const origin = request.headers.get('origin');
  if (origin && origin !== getHostedAppOrigin()) throw new AppError('UNAUTHORIZED', 'Cross-origin agent requests are not allowed.');
  const token = request.headers.get('authorization')?.match(/^Bearer (amb_[a-f0-9]{64})$/)?.[1];
  if (!token) throw new AppError('UNAUTHORIZED', 'A valid customer delegation is required.');
  const rows = await rpc<{ id: string; customer_id: string; org_id: string; allow_purchases: boolean }[]>(
    'ambassadors_resolve_agent_delegation', { p_token_hash: createHash('sha256').update(token).digest('hex') },
  );
  const row = rows?.length === 1 ? rows[0] : undefined;
  if (!row || row.org_id !== 'northline' || !['maya', 'jordan', 'priya'].includes(row.customer_id)
    || typeof row.allow_purchases !== 'boolean' || !row.id) {
    throw new AppError('UNAUTHORIZED', 'A valid customer delegation is required.');
  }
  return { actorId: 'personal_agent_demo', customerId: row.customer_id, orgId: 'northline', allowPurchases: row.allow_purchases, delegationId: row.id };
}

export function requireExternalAgent(request: Request): ExternalAgentPrincipal {
  const token = process.env.AMBASSADORS_AGENT_TOKEN;
  const customerId = process.env.AMBASSADORS_AGENT_CUSTOMER_ID;
  const expiresAt = Date.parse(process.env.AMBASSADORS_AGENT_EXPIRES_AT || '');
  if (!token || token.length < 32 || !customerId || !Number.isFinite(expiresAt)) {
    throw new AppError('NOT_CONFIGURED', 'External demo delegation is not configured.');
  }
  const supplied = request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/)?.[1];
  if (!supplied || expiresAt <= Date.now()) throw new AppError('UNAUTHORIZED', 'A valid unexpired demo delegation is required.');
  const hash = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(hash(supplied), hash(token))) throw new AppError('UNAUTHORIZED', 'A valid unexpired demo delegation is required.');
  const origin = request.headers.get('origin');
  const url = new URL(request.url);
  const expectedOrigin = `${url.protocol}//${request.headers.get('host') || url.host}`;
  if (origin && origin !== expectedOrigin) throw new AppError('UNAUTHORIZED', 'Cross-origin agent requests are not allowed.');
  return { actorId: 'personal_agent_demo', customerId, orgId: 'northline', allowPurchases: process.env.AMBASSADORS_AGENT_ALLOW_PURCHASES === 'true' };
}

// Server configuration only: request metadata and NODE_ENV never enable this cutover.
export function assertA2AGrantBindingEnabled(): void {
  const hosted = isSupabaseAuthMode();
  if ((process.env.NODE_ENV === 'production' && !hosted)
    || (hosted && process.env.AMBASSADORS_A2A_GRANT_BINDING_ENABLED !== 'true')) {
    throw new AppError('NOT_CONFIGURED', 'Grant-bound A2A is disabled pending migration and cutover verification.');
  }
}

// This candidate-only helper reads authority under locks; it creates no task or event.
export async function assertA2AGrantBindingReady(principal: ExternalAgentPrincipal): Promise<void> {
  const delegationId = getA2ADelegationId(principal);
  if (!delegationId) return;
  try {
    await rpc('ambassadors_assert_a2a_delegation', {
      p_org: principal.orgId, p_customer: principal.customerId,
      p_principal: principal.actorId, p_delegation_id: delegationId,
    });
  } catch (error) {
    if (error instanceof AppError && error.code === 'UNAUTHORIZED') throw error;
    throw new AppError('NOT_CONFIGURED', 'Grant-bound A2A migration or database is unavailable.');
  }
}

// The deployment mode, never request metadata or a missing ID, selects local compatibility.
export function getA2ADelegationId(principal: ExternalAgentPrincipal): string | undefined {
  assertA2AGrantBindingEnabled();
  if (!isSupabaseAuthMode()) return undefined;
  if (!principal.delegationId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(principal.delegationId)) {
    throw new AppError('UNAUTHORIZED', 'A valid customer delegation is required.');
  }
  return principal.delegationId;
}
