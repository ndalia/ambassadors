import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { RelationshipObjectiveCommand, RelationshipObjectiveMutation, RelationshipObjectiveReceipt, RelationshipObjectiveWorkspace } from '../../contracts';
import type { Principal } from '../auth';
import { isDbConfigured, rpc } from '../db';
import { AppError } from '../errors';
import { readBodyText } from '../http';
import { id, idempotencyKey } from '../validation';
import { processNextRelationshipPlanningAttempt, relationshipPlannerEnabled } from './relationship-planning';

const actor = z.enum(['operator_demo', 'manager_demo']);
const base = { expectedActorId: actor, idempotencyKey };
const versioned = { ...base, objectiveId: z.uuid(), expectedVersion: z.number().int().positive() };
export const relationshipStartInput = z.object(base).strict();
export const relationshipCheckInput = z.object(versioned).strict();
export const relationshipControlInput = z.object({ ...versioned, action: z.enum(['pause', 'resume', 'stop']) }).strict();
export const relationshipPlannerInput = z.object({ ...versioned, mode: z.enum(['deterministic', 'model_assisted']) }).strict();
export const relationshipDecisionInput = z.object({ ...versioned, decision: z.enum(['reviewed', 'dismissed']) }).strict();
const commandInput = z.discriminatedUnion('action', [
  relationshipStartInput.extend({ action: z.literal('start') }),
  relationshipPlannerInput.extend({ action: z.literal('planner_mode') }),
  relationshipCheckInput.extend({ action: z.enum(['check', 'pause', 'resume', 'stop']) }),
  relationshipCheckInput.extend({ action: z.enum(['reviewed', 'dismissed']), proposalId: z.uuid() }),
]);
const receiptInput = z.object({
  id: z.uuid(), action: z.enum(['start', 'check', 'pause', 'resume', 'stop', 'reviewed', 'dismissed', 'planner_mode']),
  objectiveId: z.uuid(), customerId: id, actorId: actor, idempotencyKey, version: z.number().int().positive(), createdAt: z.iso.datetime({ offset: true }), mode: z.enum(['deterministic', 'model_assisted']).optional(),
}).strict();

function access(principal: Principal): void {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true') {
    throw new AppError('NOT_CONFIGURED', 'Relationship observation is available only in the local workspace.');
  }
  if (!principal || principal.orgId !== 'northline' || !['operator', 'manager'].includes(principal.role)
    || principal.actorId !== (principal.role === 'manager' ? 'manager_demo' : 'operator_demo')) {
    throw new AppError('UNAUTHORIZED', 'Staff access is required for relationship observation.');
  }
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Relationship observation requires the local database.');
}

export async function getRelationshipObjective(principal: Principal, customerId: string): Promise<RelationshipObjectiveWorkspace> {
  access(principal);
  id.parse(customerId);
  const workspace = await rpc<RelationshipObjectiveWorkspace>('ambassadors_relationship_workspace', {
    p_org: principal.orgId, p_actor: principal.actorId, p_customer: customerId,
  });
  if (!workspace || workspace.customerId !== customerId || workspace.brain?.customer?.profile?.id !== customerId
    || !workspace.brain.fingerprint || (workspace.objective && workspace.objective.customerId !== customerId)
    || (workspace.proposal && workspace.proposal.customerId !== customerId)
    || !Array.isArray(workspace.history) || workspace.history.some(proposal => proposal.customerId !== customerId)) {
    throw new AppError('INTERNAL_ERROR', 'The relationship workspace could not be verified.');
  }
  const plannerEnabled = relationshipPlannerEnabled();
  return { ...workspace, runtime: { ...workspace.runtime, enabled: process.env.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED === 'true' },
    ...(workspace.planner ? { planner: { ...workspace.planner, enabled: plannerEnabled,
      ...(!plannerEnabled ? { status: 'disabled' as const, reason: 'Model planning is disabled or unconfigured. Deterministic care rules remain available; saved model history is preserved.' } : {}) } } : {}) };

}

export async function commandRelationshipObjective(principal: Principal, customerId: string, input: RelationshipObjectiveCommand): Promise<RelationshipObjectiveMutation> {
  access(principal);
  id.parse(customerId);
  const command = commandInput.parse(input);
  if (command.expectedActorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'The active staff identity changed. Refresh before submitting this action.');
  if (command.action === 'planner_mode') {
    if (principal.role !== 'manager') throw new AppError('UNAUTHORIZED', 'Only a Manager can change model planning mode.');
  }
  const raw = command.action === 'planner_mode'
    ? await rpc<RelationshipObjectiveReceipt>('ambassadors_relationship_planner_mode', { p_org: principal.orgId, p_actor: principal.actorId,
      p_customer: customerId, p_objective: command.objectiveId, p_expected_version: command.expectedVersion, p_mode: command.mode, p_key: command.idempotencyKey, p_runtime_enabled: relationshipPlannerEnabled() })
    : await rpc<RelationshipObjectiveReceipt>('ambassadors_relationship_command', {
      p_org: principal.orgId, p_actor: principal.actorId, p_customer: customerId, p_action: command.action,
      p_objective: 'objectiveId' in command ? command.objectiveId : null,
      p_expected_version: 'expectedVersion' in command ? command.expectedVersion : null,
      p_proposal: 'proposalId' in command ? command.proposalId : null, p_key: command.idempotencyKey,
    });
  const parsed = receiptInput.safeParse(raw);
  if (!parsed.success || parsed.data.customerId !== customerId || parsed.data.actorId !== principal.actorId
    || parsed.data.action !== command.action || parsed.data.idempotencyKey !== command.idempotencyKey
    || ('objectiveId' in command && parsed.data.objectiveId !== command.objectiveId)
    || parsed.data.version !== ('expectedVersion' in command ? command.expectedVersion + 1 : 1)
    || (command.action === 'planner_mode' && parsed.data.mode !== command.mode)) {
    throw new AppError('INTERNAL_ERROR', 'The relationship command receipt could not be verified.');
  }
  // Replay returns the immutable original receipt, then reads the current workspace.
  return { receipt: parsed.data, workspace: await getRelationshipObjective(principal, customerId) };
}

export async function runRelationshipObjectiveTick(request: Request): Promise<{ processed: boolean; objectiveId?: string; state?: string }> {
  const origin = process.env.AMBASSADORS_APP_ORIGIN;
  let expected: URL;
  try { expected = new URL(origin || ''); } catch { throw new AppError('UNAUTHORIZED', 'The relationship worker origin is unavailable.'); }
  const url = new URL(request.url);
  const host = request.headers.get('host') || url.host;
  const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);
  const forwardedFor = request.headers.get('x-forwarded-for');
  const expectedToken = process.env.AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN;
  const authorization = request.headers.get('authorization');
  const supplied = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
  const tokenMatches = Boolean(expectedToken && expectedToken.length >= 32 && supplied && Buffer.byteLength(expectedToken) === Buffer.byteLength(supplied)
    && timingSafeEqual(Buffer.from(expectedToken), Buffer.from(supplied)));
  if (request.method !== 'POST' || process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true'
    || process.env.AMBASSADORS_RELATIONSHIP_AGENT_ENABLED !== 'true' || !tokenMatches
    || expected.protocol !== 'http:' || expected.username || expected.password || expected.pathname !== '/' || expected.search || expected.hash
    || !loopback.has(expected.hostname) || !loopback.has(url.hostname) || `${url.protocol}//${host}` !== origin
    || (request.headers.has('x-forwarded-host') && request.headers.get('x-forwarded-host') !== host)
    || (forwardedFor !== null && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(forwardedFor))
    || (request.headers.has('origin') && request.headers.get('origin') !== origin)) {
    throw new AppError('UNAUTHORIZED', 'The private loopback relationship worker credential is required.');
  }
  if (url.search) throw new AppError('INVALID_INPUT', 'The relationship worker does not accept a body or query.');
  // Next may represent an empty POST as a non-null stream. Permit zero bytes only.
  if (request.body !== null) await readBodyText(request, 0);
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Relationship observation requires the local database.');
  const pending = await processNextRelationshipPlanningAttempt();
  if (pending.processed) return pending;
  const observed = await rpc<{ processed: boolean; objectiveId?: string; state?: string }>('ambassadors_relationship_due_tick', { p_org: 'northline' });
  const planned = await processNextRelationshipPlanningAttempt();
  return planned.processed ? planned : observed;
}
