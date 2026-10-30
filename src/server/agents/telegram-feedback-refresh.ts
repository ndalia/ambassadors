import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../auth';
import { ORG_ID, rpc } from '../db';
import { AppError } from '../errors';
import * as agents from './customer-agent';
import { generateTaskReasoning, getOptionalTaskReasoning } from './task-reasoning';
import { createLocalOutreachTelegramService } from '../notifications/local-outreach-telegram';
import { resolveTelegramContact } from '../notifications/telegram-contacts';

const claimSchema = z.object({ command: z.object({ id: z.uuid(), customerId: z.string().min(1), state: z.enum(['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled']) }).passthrough(), owner: z.uuid(), fence: z.number().int().positive().safe(), leaseExpiresAt: z.string().nullable(),
  contactId: z.uuid(), contactRevision: z.number().int().positive(), contactPurpose: z.literal('transactional_and_proactive'), botDigest: z.string().regex(/^[a-f0-9]{64}$/),
  taskKey: z.string().min(1), reasoningKey: z.string().min(1), deliveryKey: z.string().min(1),
  checkpoint: z.object({ taskId: z.uuid().optional(), taskVersion: z.number().int().nonnegative().optional(), reasoningReceiptId: z.uuid().optional(), deliveryReceiptId: z.uuid().optional(),
    requiredProductIds: z.array(z.string().min(1)).max(3).optional(), modelStarted: z.boolean().optional(), deliveryStarted: z.boolean().optional() }).strict() });
type Claim = z.infer<typeof claimSchema>;
class Stopped extends Error {}
function claimView(value: unknown): Claim { const result = claimSchema.safeParse(value); if (!result.success) throw new AppError('INTERNAL_ERROR', 'The refresh claim could not be verified.'); return result.data; }

export async function processNextTelegramFeedbackRefresh(): Promise<{ processed: boolean; state?: string }> {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED !== 'true') throw new AppError('NOT_CONFIGURED', 'The local workflow worker is disabled.');
  const origin = process.env.AMBASSADORS_APP_ORIGIN!;
  const url = new URL(origin);
  const request = new Request(`${origin}/api/v1/workflow-jobs`, { method: 'POST', headers: { host: url.host, origin } });
  const status = createLocalOutreachTelegramService().getStatus(request);
  if (!status.enabled || !status.configured || !process.env.TELEGRAM_BOT_TOKEN?.trim()) throw new AppError('NOT_CONFIGURED', 'Telegram transport is disabled or not configured.');
  const owner = randomUUID();
  const raw = await rpc<unknown>('ambassadors_local_telegram_feedback_refresh_claim', { p_owner: owner, p_lease_seconds: 120 });
  if (!raw) return { processed: false };
  let claim = claimView(raw);
  if (claim.owner !== owner) throw new AppError('INTERNAL_ERROR', 'The refresh lease owner could not be verified.');
  const binding = { p_id: claim.command.id, p_owner: owner, p_fence: claim.fence };
  const initial = claim;
  const acceptClaim = (value: unknown) => {
    const next = claimView(value);
    if (next.owner !== owner || next.fence !== binding.p_fence || next.command.id !== binding.p_id || next.command.customerId !== initial.command.customerId
      || next.contactId !== initial.contactId || next.contactRevision !== initial.contactRevision || next.contactPurpose !== initial.contactPurpose || next.botDigest !== initial.botDigest
      || next.taskKey !== initial.taskKey || next.reasoningKey !== initial.reasoningKey || next.deliveryKey !== initial.deliveryKey) throw new AppError('INTERNAL_ERROR', 'The refresh lease binding changed.');
    claim = next;
    if (claim.command.state !== 'running') throw new Stopped();
  };
  const guard = async () => acceptClaim(await rpc('ambassadors_local_telegram_feedback_refresh_guard', binding));
  const checkpoint = async (data: Record<string, unknown>) => acceptClaim(await rpc('ambassadors_local_telegram_feedback_refresh_checkpoint', { ...binding, p_checkpoint: data }));
  const finish = async (state: 'accepted' | 'needs_attention' | 'failed' | 'skipped', reason: string | null) => rpc<{ state: string }>('ambassadors_local_telegram_feedback_refresh_finish', { ...binding, p_state: state, p_reason: reason });
  const transportGuard = async () => {
    await guard();
    const contact = await resolveTelegramContact(claim.command.customerId, 'proactive', { contactId: claim.contactId, revision: claim.contactRevision });
    const currentStatus = createLocalOutreachTelegramService().getStatus(request);
    const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!currentStatus.enabled || !currentStatus.configured || !token || createHash('sha256').update(token).digest('hex') !== claim.botDigest) throw new AppError('CONFLICT', 'The Telegram transport changed.');
    if (!contact || contact.id !== claim.contactId || contact.revision !== claim.contactRevision || contact.purpose !== claim.contactPurpose || contact.botDigest !== claim.botDigest) throw new AppError('CONSENT_REQUIRED', 'The Telegram contact changed.');
  };
  try {
    await guard();
    const principal: Principal = { actorId: claim.command.customerId, customerId: claim.command.customerId, role: 'customer', orgId: ORG_ID, expiresAt: Date.now() + 3600000 };
    let task = claim.checkpoint.taskId ? await agents.getTask(principal, claim.checkpoint.taskId)
      : await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: claim.taskKey });
    for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) {
      await guard();
      task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${claim.taskKey}-advance-${task.version}` });
    }
    if (task.customerId !== claim.command.customerId || task.kind !== 'prepare_recommendations' || task.state !== 'input_required' || task.stale || task.checkpoint?.step !== 'proposals_ready') throw new AppError('CONFLICT', 'A current proposals checkpoint is required.');
    if (claim.checkpoint.taskId && (claim.checkpoint.taskId !== task.id || claim.checkpoint.taskVersion !== task.version)) throw new AppError('CONFLICT', 'The saved task changed.');
    await checkpoint({ taskId: task.id, taskVersion: task.version });
    if (claim.checkpoint.taskId !== task.id || claim.checkpoint.taskVersion !== task.version) throw new AppError('CONFLICT', 'The saved task changed.');
    let reasoning = await getOptionalTaskReasoning(principal, task.id);
    const proposals = task.checkpoint?.proposals;
    if (reasoning === null && proposals?.requiresCustomerApproval === true && proposals.simulated === true
      && Array.isArray(proposals.proposals) && proposals.proposals.length === 0) {
      await guard();
      if (claim.checkpoint.taskId !== task.id || claim.checkpoint.taskVersion !== task.version) throw new AppError('CONFLICT', 'The saved task changed.');
      if (!claim.checkpoint.modelStarted && !claim.checkpoint.deliveryStarted && claim.checkpoint.reasoningReceiptId === undefined
        && claim.checkpoint.deliveryReceiptId === undefined && claim.checkpoint.requiredProductIds === undefined
        && claim.command.reasoningReceiptId == null && claim.command.deliveryReceiptId == null) {
        return { processed: true, state: (await finish('skipped', 'NO_RECOMMENDATIONS')).state };
      }
    }
    if (!reasoning && claim.checkpoint.modelStarted) return { processed: true, state: (await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN')).state };
    if (!reasoning) {
      if (!process.env.OPENAI_API_KEY?.trim()) throw new AppError('NOT_CONFIGURED', 'OpenAI configuration is required.');
      await transportGuard();
      await checkpoint({ modelStarted: true });
      await transportGuard();
      reasoning = await generateTaskReasoning(principal, task.id, { expectedVersion: task.version, idempotencyKey: claim.reasoningKey }, { beforeEffect: transportGuard, afterEffect: guard });
    }
    if (reasoning.status !== 'ready' || reasoning.taskVersion !== task.version || !reasoning.result || (claim.checkpoint.reasoningReceiptId && claim.checkpoint.reasoningReceiptId !== reasoning.id)) return { processed: true, state: (await finish('needs_attention', 'REASONING_FAILED')).state };
    await checkpoint({ reasoningReceiptId: reasoning.id });
    if (claim.checkpoint.deliveryStarted) {
      try { return { processed: true, state: (await finish('accepted', null)).state }; }
      catch (error) { if (!(error instanceof AppError) || error.code !== 'CONFLICT') throw error; return { processed: true, state: (await finish('needs_attention', 'PROVIDER_OUTCOME_UNKNOWN')).state }; }
    }
    const expected = { contactId: claim.contactId, revision: claim.contactRevision };
    const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal,
      resolveContact: async (customer, purpose) => resolveTelegramContact(customer, purpose, expected), beforeEffect: guard, afterEffect: guard });
    if (!telegram.getStatus(request).configured) throw new AppError('NOT_CONFIGURED', 'Telegram configuration is required.');
    const preview = await telegram.getPreview(request, task.id);
    const products = preview.productCards?.map(card => card.productId) ?? [];
    if (!products.length || products.length > 3) throw new AppError('CONFLICT', 'Required product cards are unavailable.');
    await checkpoint({ deliveryStarted: true, requiredProductIds: products });
    await guard();
    const sent = await telegram.send(request, task.id, { expectedVersion: task.version, idempotencyKey: claim.deliveryKey });
    if (sent.status === 'accepted') {
      try { await checkpoint({ deliveryReceiptId: sent.id }); } catch (error) { if (!(error instanceof Stopped)) throw error; }
      return { processed: true, state: (await finish('accepted', null)).state };
    }
    await checkpoint({ deliveryReceiptId: sent.id });
    return { processed: true, state: (await finish('needs_attention', 'DELIVERY_FAILED')).state };
  } catch (error) {
    if (error instanceof Stopped) return { processed: true, state: claim.command.state };
    try { await guard(); return { processed: true, state: (await finish(claim.checkpoint.modelStarted || claim.checkpoint.deliveryStarted ? 'needs_attention' : 'failed', 'INTERNAL_ERROR')).state }; }
    catch { return { processed: true, state: claim.command.state }; }
  }
}
