import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CustomerExperience, CustomerExperienceList, CustomerExperienceReason } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { id, idempotencyKey } from './validation';
import * as agents from './agents/customer-agent';
import { generateTaskReasoning, getOptionalTaskReasoning } from './agents/task-reasoning';
import { createLocalOutreachTelegramService } from './notifications/local-outreach-telegram';
import { resolveTelegramContact } from './notifications/telegram-contacts';
import { hostedPilotEnabled } from './runtime';
import { enqueueHostedTelegramExperience, getHostedTelegramExperience, listHostedTelegramExperiences } from './notifications/hosted-telegram';

export const customerExperienceInput = z.object({ customerId: id, idempotencyKey, expectedActorId: z.enum(['operator_demo', 'manager_demo']) }).strict();
const timestamp = z.string().datetime({ offset: true });
const state = z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']);
const reason = z.enum(['CONSENT_REQUIRED', 'PROMOTIONS_DISABLED', 'CONTACT_UNAVAILABLE', 'CONTACT_CHANGED', 'STALE_RECOMMENDATION',
  'TRANSPORT_DISABLED', 'REQUEST_EXPIRED', 'PROVIDER_OUTCOME_UNKNOWN', 'REASONING_FAILED', 'DELIVERY_FAILED', 'NO_RECOMMENDATIONS', 'INTERNAL_ERROR']);
const commandSchema = z.object({ id: z.uuid(), customerId: id, customerName: z.string().min(1).max(160), state,
  step: z.enum(['queued', 'preparing', 'reasoning', 'delivery', 'done']), version: z.number().int().nonnegative().safe(), attempt: z.number().int().nonnegative().safe(),
  reasonCode: reason.nullable(), effectiveOutcome: z.enum(['accepted', 'failed']).nullable(), taskId: z.uuid().nullable(), taskVersion: z.number().int().nonnegative().nullable(),
  reasoningReceiptId: z.uuid().nullable(), deliveryReceiptId: z.uuid().nullable(), createdAt: timestamp, updatedAt: timestamp, expiresAt: timestamp });
export { commandSchema as customerExperienceSchema };
const listSchema = z.object({ customerId: id.nullable(), commands: z.array(commandSchema).max(50), total: z.number().int().nonnegative().safe(), limit: z.literal(50) });
const claimSchema = z.object({ command: commandSchema, owner: z.uuid(), fence: z.number().int().positive().safe(), leaseExpiresAt: timestamp.nullable(),
  contactId: z.uuid(), contactRevision: z.number().int().positive(), contactPurpose: z.literal('transactional_and_proactive'), botDigest: z.string().regex(/^[a-f0-9]{64}$/),
  taskKey: z.string().min(1), reasoningKey: z.string().min(1), deliveryKey: z.string().min(1),
  checkpoint: z.object({ taskId: z.uuid().optional(), taskVersion: z.number().int().nonnegative().optional(), reasoningReceiptId: z.uuid().optional(), deliveryReceiptId: z.uuid().optional(),
    requiredProductIds: z.array(id).min(1).max(3).optional(), modelStarted: z.boolean().optional(), deliveryStarted: z.boolean().optional() }).strict() });
type Claim = z.infer<typeof claimSchema>;
class Stopped extends Error {}
class EffectBlocked extends Error { constructor(readonly reason: CustomerExperienceReason) { super(reason); } }
function verify<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The customer experience could not be verified.');
  return parsed.data;
}
function access(principal: Principal) {
  if (!hostedPilotEnabled() && (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured())) throw new AppError('NOT_CONFIGURED', 'Customer experiences require the configured workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A staff session is required.');
}
export async function enqueueCustomerExperience(request: Request, principal: Principal, input: z.infer<typeof customerExperienceInput>): Promise<CustomerExperience> {
  access(principal); const parsed = customerExperienceInput.parse(input);
  if (parsed.expectedActorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'The signed-in role changed. Switch away and back to the original role, then recover this experience.', { reason: 'WORKSPACE_ACTOR_CHANGED' });
  if (hostedPilotEnabled()) return verify(commandSchema, await enqueueHostedTelegramExperience(principal, parsed));
  const status = createLocalOutreachTelegramService().getStatus(request); const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  let raw: unknown;
  try {
    raw = await rpc('ambassadors_local_customer_experience_enqueue', { p_org: ORG_ID, p_actor: principal.actorId,
      p_customer: parsed.customerId, p_key: parsed.idempotencyKey,
      p_transport_enabled: process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true' && status.enabled && status.configured && Boolean(token),
      p_bot_digest: token ? createHash('sha256').update(token).digest('hex') : null });
  } catch (error) {
    if (error instanceof AppError && error.code === 'CONFLICT') {
      let details: unknown; try { details = JSON.parse(error.message); } catch { /* Other conflicts keep their original meaning. */ }
      const active = z.object({ reason: z.literal('CUSTOMER_EXPERIENCE_ACTIVE'), commandId: z.uuid() }).safeParse(details);
      if (active.success) throw new AppError('CONFLICT', 'This customer already has an active or unresolved experience.', active.data);
    }
    throw error;
  }
  const result = verify(commandSchema, raw);
  if (result.customerId !== parsed.customerId) throw new AppError('INTERNAL_ERROR', 'The customer experience owner could not be verified.');
  return result;
}
export async function listCustomerExperiences(principal: Principal, customerId?: string): Promise<CustomerExperienceList> {
  access(principal); const customer = customerId === undefined ? null : id.parse(customerId);
  if (hostedPilotEnabled()) return verify(listSchema, await listHostedTelegramExperiences(principal, customer ?? undefined));
  const result = verify(listSchema, await rpc('ambassadors_local_customer_experience_list', { p_org: ORG_ID, p_actor: principal.actorId, p_customer: customer }));
  if (result.customerId !== customer || result.commands.length > result.total || new Set(result.commands.map(row => row.id)).size !== result.commands.length
    || result.commands.some(row => customer !== null && row.customerId !== customer)) throw new AppError('INTERNAL_ERROR', 'The customer experience list could not be verified.');
  return result;
}
export async function getCustomerExperience(principal: Principal, commandId: string): Promise<CustomerExperience> {
  access(principal); const command = z.uuid().parse(commandId);
  if (hostedPilotEnabled()) return verify(commandSchema, await getHostedTelegramExperience(principal, command));
  const result = verify(commandSchema, await rpc('ambassadors_local_customer_experience_get', { p_org: ORG_ID, p_actor: principal.actorId, p_id: command }));
  if (result.id !== command) throw new AppError('INTERNAL_ERROR', 'The customer experience identity could not be verified.');
  return result;
}

export async function processNextCustomerExperience(): Promise<{ processed: boolean; state?: string }> {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED !== 'true') throw new AppError('NOT_CONFIGURED', 'The local workflow worker is disabled.');
  const origin = process.env.AMBASSADORS_APP_ORIGIN!; const url = new URL(origin);
  const request = new Request(`${origin}/api/v1/customer-experiences`, { method: 'POST', headers: { host: url.host, origin } });
  const owner = randomUUID();
  // Claim also reconciles historical proof, even when transport is now disabled.
  const raw = await rpc<unknown>('ambassadors_local_customer_experience_claim', { p_owner: owner, p_lease_seconds: 120 });
  if (!raw) return { processed: false };
  let claim: Claim = verify(claimSchema, raw);
  if (claim.owner !== owner) throw new AppError('INTERNAL_ERROR', 'The customer experience lease owner could not be verified.');
  const binding = { p_id: claim.command.id, p_owner: owner, p_fence: claim.fence }; const initial = claim;
  const acceptClaim = (value: unknown) => {
    const next = verify(claimSchema, value);
    if (next.owner !== owner || next.fence !== binding.p_fence || next.command.id !== binding.p_id || next.command.customerId !== initial.command.customerId
      || next.command.expiresAt !== initial.command.expiresAt || next.command.createdAt !== initial.command.createdAt
      || next.contactId !== initial.contactId || next.contactRevision !== initial.contactRevision || next.contactPurpose !== initial.contactPurpose || next.botDigest !== initial.botDigest
      || next.taskKey !== initial.taskKey || next.reasoningKey !== initial.reasoningKey || next.deliveryKey !== initial.deliveryKey) throw new AppError('INTERNAL_ERROR', 'The customer experience lease binding changed.');
    claim = next;
    if (claim.command.state !== 'running') throw new Stopped();
  };
  const guard = async () => acceptClaim(await rpc('ambassadors_local_customer_experience_guard', binding));
  const checkpoint = async (data: Record<string, unknown>) => acceptClaim(await rpc('ambassadors_local_customer_experience_checkpoint', { ...binding, p_checkpoint: data }));
  const finish = async (nextState: 'accepted' | 'skipped' | 'needs_attention' | 'failed', nextReason: CustomerExperienceReason | null) => {
    const result = verify(commandSchema, await rpc('ambassadors_local_customer_experience_finish', { ...binding, p_state: nextState, p_reason: nextReason }));
    if (result.id !== binding.p_id || result.customerId !== initial.command.customerId) throw new AppError('INTERNAL_ERROR', 'The customer experience outcome could not be verified.');
    return { processed: true, state: result.state };
  };
  const transportGuard = async () => {
    await guard();
    const contact = await resolveTelegramContact(claim.command.customerId, 'proactive', { contactId: claim.contactId, revision: claim.contactRevision });
    const current = createLocalOutreachTelegramService().getStatus(request); const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!current.enabled || !current.configured || !token || createHash('sha256').update(token).digest('hex') !== claim.botDigest) throw new EffectBlocked('TRANSPORT_DISABLED');
    if (!contact || contact.id !== claim.contactId || contact.revision !== claim.contactRevision || contact.purpose !== claim.contactPurpose || contact.botDigest !== claim.botDigest) throw new EffectBlocked('CONTACT_CHANGED');
  };
  try {
    await guard();
    if (claim.checkpoint.deliveryStarted) {
      try { return await finish('accepted', null); }
      catch (error) { if (!(error instanceof AppError) || error.code !== 'CONFLICT') throw error; return await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN'); }
    }
    const principal: Principal = { actorId: claim.command.customerId, customerId: claim.command.customerId, role: 'customer', orgId: ORG_ID, expiresAt: Date.now() + 3600000 };
    let task = claim.checkpoint.taskId ? await agents.getTask(principal, claim.checkpoint.taskId)
      : await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: claim.taskKey });
    // Create replay returns its original receipt; recover the task's current checkpoint.
    if (!claim.checkpoint.taskId) task = await agents.getTask(principal, task.id);
    for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) {
      await guard();
      task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${claim.taskKey}-advance-${task.version}` });
    }
    if (task.state !== 'input_required' || task.stale || task.checkpoint?.step !== 'proposals_ready'
      || (claim.checkpoint.taskId && (claim.checkpoint.taskId !== task.id || claim.checkpoint.taskVersion !== task.version))) throw new EffectBlocked('STALE_RECOMMENDATION');
    await checkpoint({ taskId: task.id, taskVersion: task.version });
    let reasoning = await getOptionalTaskReasoning(principal, task.id);
    if (!reasoning && claim.checkpoint.modelStarted) return await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN');
    if (!reasoning) {
      if (!process.env.OPENAI_API_KEY?.trim()) throw new EffectBlocked('REASONING_FAILED');
      await transportGuard(); await checkpoint({ modelStarted: true }); await transportGuard();
      reasoning = await generateTaskReasoning(principal, task.id, { expectedVersion: task.version, idempotencyKey: claim.reasoningKey }, { beforeEffect: transportGuard, afterEffect: guard });
    }
    if (reasoning.status !== 'ready' || reasoning.taskVersion !== task.version || !reasoning.result
      || (claim.checkpoint.reasoningReceiptId && claim.checkpoint.reasoningReceiptId !== reasoning.id)) return await finish('needs_attention', reasoning.status === 'generating' || reasoning.status === 'unknown' ? 'PROVIDER_OUTCOME_UNKNOWN' : 'REASONING_FAILED');
    await checkpoint({ reasoningReceiptId: reasoning.id });
    await transportGuard();
    const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal,
      resolveContact: async (customer, purpose) => resolveTelegramContact(customer, purpose, { contactId: claim.contactId, revision: claim.contactRevision }),
      beforeEffect: transportGuard, afterEffect: guard });
    const preview = await telegram.getPreview(request, task.id); const products = preview.productCards?.map(card => card.productId) ?? [];
    if (!products.length || products.length > 3) throw new EffectBlocked('NO_RECOMMENDATIONS');
    await checkpoint({ deliveryStarted: true, requiredProductIds: products }); await transportGuard();
    const sent = await telegram.send(request, task.id, { expectedVersion: task.version, idempotencyKey: claim.deliveryKey });
    await checkpoint({ deliveryReceiptId: sent.id });
    return await finish(sent.status === 'accepted' ? 'accepted' : 'needs_attention', sent.status === 'accepted' ? null : 'DELIVERY_FAILED');
  } catch (error) {
    if (error instanceof Stopped) return { processed: true, state: claim.command.state };
    try {
      await guard();
      return await finish(claim.checkpoint.modelStarted || claim.checkpoint.deliveryStarted ? 'needs_attention' : error instanceof EffectBlocked ? 'skipped' : 'failed',
        error instanceof EffectBlocked ? error.reason : claim.checkpoint.modelStarted || claim.checkpoint.deliveryStarted ? 'PROVIDER_OUTCOME_UNKNOWN' : 'INTERNAL_ERROR');
    } catch { return { processed: true, state: claim.command.state }; }
  }
}
