import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RelationshipPlanningAttempt } from '../../contracts';
import { rpc } from '../db';
import { AppError } from '../errors';
import { countRelationshipPlanningInput, generateRelationshipPlan, prepareRelationshipPlanningRequest, validateRelationshipPlanningChoice,
  type RelationshipPlanningInput, type RelationshipPlanningEnvelope } from './relationship-planning-model';

const claimSchema = z.object({ id: z.uuid(), owner: z.uuid(), fence: z.number().int().positive(), objectiveId: z.uuid(), customerId: z.string().min(1),
  input: z.unknown(), status: z.enum(['reserved', 'counting', 'generating', 'unknown']), countStarted: z.boolean(), generationStarted: z.boolean(),
  inputTokensCounted: z.number().int().nonnegative().nullable(), envelope: z.unknown().nullable() }).strict();
const envelopeSchema = z.object({ providerResponseId: z.string().nullable(), model: z.string().nullable(), inputTokensKnown: z.number().int().nonnegative().nullable(),
  outputTokensKnown: z.number().int().nonnegative().nullable(), rawDecision: z.unknown().nullable(), errorCode: z.string().nullable() }).strict();

export function relationshipPlannerEnabled(): boolean {
  return process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'
    && process.env.AMBASSADORS_RELATIONSHIP_PLANNER_ENABLED === 'true' && Boolean(process.env.OPENAI_API_KEY?.trim());
}

/** One reserved turn, with each provider request authorized by a persisted phase. */
export async function processNextRelationshipPlanningAttempt(): Promise<{ processed: boolean; objectiveId?: string; state?: string }> {
  if (!relationshipPlannerEnabled()) return { processed: false };
  const owner = randomUUID();
  const raw = await rpc<unknown>('ambassadors_relationship_planning_claim', { p_owner: owner });
  if (raw === null) return { processed: false };
  let claim = claimSchema.parse(raw);
  if (claim.owner !== owner) throw new AppError('INTERNAL_ERROR', 'The planning worker reservation could not be verified.');
  const original = claim; const immutableInput = JSON.stringify(claim.input);
  const binding = { p_id: claim.id, p_owner: owner, p_fence: claim.fence };
  async function step(name: 'counting' | 'counted' | 'generating', count: number | null = null): Promise<boolean> {
    if (!relationshipPlannerEnabled()) return false;
    const next = await rpc<unknown>('ambassadors_relationship_planning_step', { ...binding, p_step: name, p_count: count });
    if (next === null) return false;
    claim = claimSchema.parse(next);
    if (claim.id !== original.id || claim.owner !== owner || claim.fence !== original.fence || claim.customerId !== original.customerId
      || claim.objectiveId !== original.objectiveId || JSON.stringify(claim.input) !== immutableInput) {
      throw new AppError('INTERNAL_ERROR', 'The planning worker reservation binding changed.');
    }
    return true;
  }
  async function finish(status: 'apply' | 'unknown' | 'failed' | 'invalid', error: string | null, decision: unknown = null) {
    const result = await rpc<RelationshipPlanningAttempt>('ambassadors_relationship_planning_finish', { ...binding, p_status: status, p_decision: decision, p_error: error });
    if (result.id !== original.id || result.objectiveId !== original.objectiveId || result.customerId !== original.customerId) {
      throw new AppError('INTERNAL_ERROR', 'The planning result binding could not be verified.');
    }
    return { processed: true, objectiveId: original.objectiveId, state: result.status };
  }
  try {
    const input = claim.input as RelationshipPlanningInput;
    const prepared = prepareRelationshipPlanningRequest(input);
    let envelope: RelationshipPlanningEnvelope;
    if (claim.envelope !== null) {
      // A saved provider response is proof to reconcile, never a reason to call again.
      envelope = envelopeSchema.parse(claim.envelope);
    } else {
      if (!claim.countStarted) {
        if (!await step('counting')) return { processed: true, objectiveId: original.objectiveId, state: 'stale' };
        const counted = await countRelationshipPlanningInput(prepared);
        if (!await step('counted', counted)) return { processed: true, objectiveId: original.objectiveId, state: counted > 6000 ? 'failed' : 'stale' };
      }
      if (claim.inputTokensCounted === null || claim.generationStarted) return await finish('unknown', 'PROVIDER_OUTCOME_UNKNOWN');
      if (!await step('generating')) return { processed: true, objectiveId: original.objectiveId, state: 'stale' };
      envelope = await generateRelationshipPlan(prepared);
      // Keep billing evidence before parsing or applying the choice, even if authority changed.
      await rpc('ambassadors_relationship_planning_record', { ...binding, p_envelope: envelope });
    }
    if (envelope.errorCode === 'PROVIDER_REJECTED') return await finish('failed', envelope.errorCode);
    if (envelope.inputTokensKnown === null || envelope.outputTokensKnown === null) return await finish('unknown', envelope.errorCode ?? 'PROVIDER_METADATA_UNKNOWN');
    if (envelope.inputTokensKnown > 6000 || envelope.outputTokensKnown > 600) return await finish('invalid', 'PROVIDER_TOKEN_LIMIT');
    if (envelope.errorCode) return await finish('invalid', envelope.errorCode);
    let choice;
    try { choice = validateRelationshipPlanningChoice(input, envelope.rawDecision); }
    catch { return await finish('invalid', 'INVALID_MODEL_CHOICE'); }
    return await finish('apply', null, choice);
  } catch (error) {
    // Once a request marker is committed, absence of a result cannot authorize another call.
    const knownBeforeGeneration = !claim.generationStarted && error instanceof AppError && ['INVALID_INPUT', 'NOT_CONFIGURED'].includes(error.code);
    return await finish(knownBeforeGeneration ? 'failed' : 'unknown', knownBeforeGeneration ? 'PLANNING_INPUT_INVALID' : 'PROVIDER_OUTCOME_UNKNOWN');
  }
}
