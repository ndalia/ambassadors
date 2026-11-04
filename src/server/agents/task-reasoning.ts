import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CustomerTaskReasoning, OpenAIReasoningResult } from '../../contracts';
import type { Principal } from '../auth';
import { rpc, ORG_ID } from '../db';
import { AppError } from '../errors';
import { getCatalogWithStockByIds, getCustomer } from '../repositories/reads';
import { getBrain, getTask } from './customer-agent';
import { effectiveRecommendationPreferences } from './recommendation-personalization';
import { generateOpenAIReasoning, type OpenAIReasoningInput } from './openai-reasoning';

const resultSchema = z.object({
  summary: z.string().min(1).max(2000), topProductId: z.string().min(1), message: z.string().min(1).max(4096),
  candidateRationales: z.array(z.object({ productId: z.string().min(1), priceCents: z.number().int().positive(), rationale: z.string().min(1).max(1000) }).strict()).min(1).max(5),
  metadata: z.object({ model: z.string().min(1).max(100), responseId: z.string().min(1).max(200), inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).strict(),
}).strict();
const receiptSchema = z.object({ id: z.uuid(), taskId: z.uuid(), customerId: z.string(), taskVersion: z.number().int().nonnegative(),
  status: z.enum(['generating', 'ready', 'failed', 'unknown']), result: resultSchema.optional(), errorCode: z.string().optional(),
  createdAt: z.string(), updatedAt: z.string(), newlyReserved: z.boolean().optional() }).strict();
const outputErrorCodes: Record<string, string> = {
  invalid_json_output: 'OPENAI_INVALID_JSON_OUTPUT',
  invalid_output_schema: 'OPENAI_INVALID_OUTPUT_SCHEMA',
  candidate_count_mismatch: 'OPENAI_CANDIDATE_COUNT_MISMATCH',
  candidate_reference_mismatch: 'OPENAI_CANDIDATE_REFERENCE_MISMATCH',
  unsafe_generated_prose: 'OPENAI_UNSAFE_GENERATED_PROSE',
  incomplete_provider_response: 'OPENAI_INCOMPLETE_RESPONSE',
  incomplete_provider_metadata: 'OPENAI_INCOMPLETE_METADATA',
  message_too_long: 'OPENAI_MESSAGE_TOO_LONG',
};

function outputErrorCode(error: unknown): string | undefined {
  if (!(error instanceof AppError) || error.code !== 'INVALID_INPUT' || !error.details || typeof error.details !== 'object') return undefined;
  const reason = 'reason' in error.details ? error.details.reason : undefined;
  return typeof reason === 'string' ? outputErrorCodes[reason] : undefined;
}

function view(value: unknown): CustomerTaskReasoning {
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The persisted model analysis is invalid.');
  const { newlyReserved: _, ...receipt } = parsed.data;
  return receipt;
}

async function context(principal: Principal, taskId: string) {
  const [task, brain] = await Promise.all([getTask(principal, taskId), getBrain(principal)]);
  if (task.stale || task.state !== 'input_required' || task.checkpoint?.step !== 'proposals_ready'
    || task.brainRevision !== brain.agent.brainRevision || task.memoryConsentId !== brain.memoryConsentId) {
    throw new AppError('CONFLICT', 'Prepare current recommendations before requesting model analysis.');
  }
  return { task, brain };
}

async function reasoningInput(principal: Principal, taskId: string) {
  const { task, brain } = await context(principal, taskId);
  const proposals = task.checkpoint!.proposals!.proposals.slice(0, 5);
  const [customer, inventory, savedContext] = await Promise.all([getCustomer(task.customerId), getCatalogWithStockByIds(proposals.map(proposal => proposal.productId)),
    rpc<{ notes: string }>('ambassadors_local_context_get', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: task.customerId })]);
  if (!customer?.consented) throw new AppError('UNAUTHORIZED', 'The customer profile is unavailable.');
  if (!proposals.length) throw new AppError('NOT_FOUND', 'No eligible recommendation is available.');
  const candidates = proposals.map(proposal => {
    const item = inventory.find(row => row.product.id === proposal.productId);
    if (!item || item.product.priceCents !== proposal.priceCents || item.product.priceCents > customer.budgetCents || item.onlineQty + item.storeQty <= 0) {
      throw new AppError('CONFLICT', 'An offer changed. Prepare recommendations again before requesting analysis.');
    }
    return { productId: item.product.id, productName: item.product.name, priceCents: item.product.priceCents,
      color: item.product.color, tags: item.product.tags, rationale: proposal.rationale };
  });
  const effective = effectiveRecommendationPreferences(customer, brain.memories).customer;
  const input: OpenAIReasoningInput = { customer: { firstName: customer.name.split(' ')[0], budgetCents: customer.budgetCents,
    contextNotes: savedContext.notes ?? '',
    preferredStyles: effective.preferredStyles,
    preferredColors: effective.preferredColors }, candidates };
  return { task, input, fingerprint: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
}

export async function getTaskReasoning(principal: Principal, taskId: string): Promise<CustomerTaskReasoning> {
  await context(principal, taskId);
  return view(await rpc('ambassadors_local_reasoning_get', { p_org: ORG_ID, p_actor: principal.actorId, p_task: taskId }));
}

export async function getOptionalTaskReasoning(principal: Principal, taskId: string): Promise<CustomerTaskReasoning | null> {
  try { return await getTaskReasoning(principal, taskId); }
  catch (error) { if (error instanceof AppError && error.code === 'NOT_FOUND') return null; throw error; }
}

export async function generateTaskReasoning(principal: Principal, taskId: string, input: { expectedVersion: number; idempotencyKey: string },
  effects: { beforeEffect?: () => Promise<void>; afterEffect?: () => Promise<void> } = {}): Promise<CustomerTaskReasoning> {
  if (!process.env.OPENAI_API_KEY?.trim()) throw new AppError('NOT_CONFIGURED', 'Configure the server OpenAI API key before requesting model analysis.');
  const current = await reasoningInput(principal, taskId);
  if (current.task.version !== input.expectedVersion) throw new AppError('CONFLICT', 'The recommendation task version changed.');
  const scope = { p_org: ORG_ID, p_actor: principal.actorId, p_task: taskId, p_key: input.idempotencyKey, p_fingerprint: current.fingerprint };
  const reserved = receiptSchema.safeParse(await rpc('ambassadors_local_reasoning_reserve', { ...scope, p_task_version: input.expectedVersion }));
  if (!reserved.success) throw new AppError('INTERNAL_ERROR', 'The model analysis reservation is invalid.');
  if (!reserved.data.newlyReserved) return view(reserved.data);
  await effects.beforeEffect?.();
  let outcome: CustomerTaskReasoning;
  try {
    const generated = resultSchema.parse(await generateOpenAIReasoning(current.input));
    if (generated.topProductId !== current.input.candidates[0].productId
      || generated.candidateRationales.length !== current.input.candidates.length
      || generated.candidateRationales.some((candidate, index) => candidate.productId !== current.input.candidates[index].productId
        || candidate.priceCents !== current.input.candidates[index].priceCents)) {
      throw new AppError('INVALID_INPUT', 'Model analysis cannot change the server-selected products or prices.');
    }
    const rechecked = await reasoningInput(principal, taskId);
    if (rechecked.task.version !== input.expectedVersion || rechecked.fingerprint !== current.fingerprint) throw new AppError('CONFLICT', 'The task changed during model analysis.');
    outcome = view(await rpc('ambassadors_local_reasoning_settle', { ...scope, p_status: 'ready', p_result: generated as OpenAIReasoningResult, p_error_code: null }));
  } catch (error) {
    const changed = error instanceof AppError && ['CONFLICT', 'UNAUTHORIZED', 'NOT_FOUND', 'CONSENT_REQUIRED'].includes(error.code);
    const failed = changed || error instanceof z.ZodError || (error instanceof AppError && ['INVALID_INPUT', 'NOT_CONFIGURED'].includes(error.code));
    const validationCode = outputErrorCode(error);
    outcome = view(await rpc('ambassadors_local_reasoning_settle', { ...scope, p_status: failed ? 'failed' : 'unknown', p_result: null,
      p_error_code: changed ? 'TASK_CHANGED' : validationCode ?? (failed ? 'OPENAI_OUTPUT_INVALID' : 'OPENAI_RESULT_UNKNOWN') }));
  }
  // Preserve the known provider result before rejecting an expired/cancelled job owner.
  await effects.afterEffect?.();
  return outcome;
}
