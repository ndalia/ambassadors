import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { QueuedCampaignDetail, QueuedCampaignList, QueuedCampaignReceipt, QueuedCampaignSnapshot } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { id, idempotencyKey } from './validation';
import { customerExperienceSchema } from './customer-experiences';
import { createLocalOutreachTelegramService } from './notifications/local-outreach-telegram';

const name = z.string().regex(/^[^\u0000-\u001f\u007f-\u009f]*$/).trim().min(1).max(120);
const customerId = id.refine(value => value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(value));
const sortIds = (values: string[]) => [...values].sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
export const queuedCampaignInput = z.object({ name, customerIds: z.array(customerId).min(1).max(10).refine(values => new Set(values).size === values.length),
  idempotencyKey: idempotencyKey.refine(value => value === value.trim()), expectedActorId: z.enum(['operator_demo', 'manager_demo']) }).strict();
const timestamp = z.string().datetime({ offset: true });
const receiptSchema = z.object({ id: z.uuid(), name, createdAt: timestamp, recipients: z.array(z.object({ customerId, commandId: z.uuid() })).min(1).max(10) });
const snapshotSchema = z.object({ receipt: receiptSchema, members: z.array(customerExperienceSchema).min(1).max(10) });
const detailSchema = snapshotSchema.extend({ asOf: timestamp });
const listSchema = z.object({ asOf: timestamp, campaigns: z.array(snapshotSchema).max(20), total: z.number().int().nonnegative().safe(), limit: z.literal(20) });
function access(principal: Principal): void {
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || !isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Queued campaigns require the configured local workspace.');
  if (!principal || principal.orgId !== ORG_ID || !['operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A staff session is required.');
}
function verify<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The queued campaign could not be verified.');
  return parsed.data;
}
function verifyReceipt(receipt: QueuedCampaignReceipt): void {
  const ids = receipt.recipients.map(row => row.customerId);
  if (new Set(ids).size !== ids.length || new Set(receipt.recipients.map(row => row.commandId)).size !== ids.length
    || JSON.stringify(ids) !== JSON.stringify(sortIds(ids))) throw new AppError('INTERNAL_ERROR', 'The campaign membership could not be verified.');
}
function verifySnapshot(snapshot: QueuedCampaignSnapshot): void {
  verifyReceipt(snapshot.receipt);
  if (snapshot.members.length !== snapshot.receipt.recipients.length || snapshot.members.some((member, index) =>
    member.id !== snapshot.receipt.recipients[index]!.commandId || member.customerId !== snapshot.receipt.recipients[index]!.customerId)) throw new AppError('INTERNAL_ERROR', 'The campaign membership could not be verified.');
}
export async function enqueueQueuedCampaign(request: Request, principal: Principal, raw: unknown): Promise<QueuedCampaignReceipt> {
  access(principal); const input = queuedCampaignInput.parse(raw);
  if (input.expectedActorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'The signed-in role changed. Switch away and back to the original role, then recover this campaign.', { reason: 'WORKSPACE_ACTOR_CHANGED' });
  const status = createLocalOutreachTelegramService().getStatus(request); const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  let rawReceipt: unknown;
  try {
    rawReceipt = await rpc('ambassadors_local_queued_campaign_enqueue', { p_org: ORG_ID, p_actor: principal.actorId,
      p_name: input.name, p_customers: sortIds(input.customerIds), p_key: input.idempotencyKey,
      p_transport_enabled: process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true' && status.enabled && status.configured && Boolean(token),
      p_bot_digest: token ? createHash('sha256').update(token).digest('hex') : null });
  } catch (error) {
    if (error instanceof AppError && error.code === 'CONFLICT') {
      let details: unknown; try { details = JSON.parse(error.message); } catch { /* Other conflicts retain their original meaning. */ }
      const active = z.object({ reason: z.literal('CUSTOMER_EXPERIENCE_ACTIVE'), commandId: z.uuid() }).safeParse(details);
      if (active.success) throw new AppError('CONFLICT', 'This audience includes an active or unresolved customer experience. Review that work before recovering this campaign.', active.data);
    }
    throw error;
  }
  const result = verify(receiptSchema, rawReceipt);
  verifyReceipt(result);
  if (result.name !== input.name || JSON.stringify(result.recipients.map(row => row.customerId)) !== JSON.stringify(sortIds(input.customerIds))) throw new AppError('INTERNAL_ERROR', 'The campaign receipt scope could not be verified.');
  return result;
}
export async function listQueuedCampaigns(principal: Principal): Promise<QueuedCampaignList> {
  access(principal);
  const result = verify(listSchema, await rpc('ambassadors_local_queued_campaign_list', { p_org: ORG_ID, p_actor: principal.actorId }));
  result.campaigns.forEach(verifySnapshot);
  const commandIds = result.campaigns.flatMap(row => row.receipt.recipients.map(member => member.commandId));
  if (result.campaigns.length !== Math.min(result.total, result.limit) || new Set(result.campaigns.map(row => row.receipt.id)).size !== result.campaigns.length
    || new Set(commandIds).size !== commandIds.length) throw new AppError('INTERNAL_ERROR', 'The queued campaign list could not be verified.');
  return result;
}
export async function getQueuedCampaign(principal: Principal, campaignId: string): Promise<QueuedCampaignDetail> {
  access(principal); const campaign = z.uuid().parse(campaignId);
  const result = verify(detailSchema, await rpc('ambassadors_local_queued_campaign_get', { p_org: ORG_ID, p_actor: principal.actorId, p_id: campaign }));
  verifySnapshot(result);
  if (result.receipt.id !== campaign) throw new AppError('INTERNAL_ERROR', 'The campaign identity could not be verified.');
  return result;
}
