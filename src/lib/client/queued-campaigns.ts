import type { CustomerExperience, QueuedCampaignList, QueuedCampaignReceipt, QueuedCampaignSnapshot } from '../../contracts';
import { customerExperienceBlocksNew } from './customer-experience';

export const QUEUED_CAMPAIGN_JOURNAL_KEY = 'ambassadors.queuedCampaign.northline.v1';
export type CampaignBody = { name: string; customerIds: string[]; idempotencyKey: string };
export type CampaignJournal = { version: 1; org: 'northline'; actorId: 'operator_demo' | 'manager_demo'; body: CampaignBody };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const timestamp = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
const customerId = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 120 && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const validName = (value: unknown): value is string => typeof value === 'string' && value === value.trim() && value.length >= 1 && value.length <= 120 && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const invalid = () => new Error('Saved campaign evidence is incomplete or does not match the original request.');
export function normalizeCampaignBody(name: string, ids: string[], idempotencyKey: string): CampaignBody {
  const body = { name: name.trim(), customerIds: sortCustomerIds(ids), idempotencyKey };
  if (!validName(body.name) || !ids.length || ids.length > 10 || !ids.every(customerId) || new Set(ids).size !== ids.length || idempotencyKey.length < 8 || idempotencyKey.length > 160 || idempotencyKey !== idempotencyKey.trim()) throw new Error('Enter a name of 1–120 characters without control characters and select 1–10 customers.');
  return body;
}
function sortCustomerIds(ids: string[]): string[] {
  return [...ids].sort((a, b) => {
    const left = new TextEncoder().encode(a); const right = new TextEncoder().encode(b);
    for (let index = 0; index < Math.min(left.length, right.length); index++) if (left[index] !== right[index]) return left[index] - right[index];
    return left.length - right.length;
  });
}
export function readCampaignJournal(storage: Storage): CampaignJournal | null {
  const raw = storage.getItem(QUEUED_CAMPAIGN_JOURNAL_KEY);
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('The saved campaign request is unreadable. New campaigns are blocked.'); }
  if (!object(value) || Object.keys(value).sort().join() !== 'actorId,body,org,version' || value.version !== 1 || value.org !== 'northline' || !['operator_demo', 'manager_demo'].includes(value.actorId as string) || !object(value.body) || Object.keys(value.body).sort().join() !== 'customerIds,idempotencyKey,name') throw invalid();
  const body = value.body;
  if (typeof body.name !== 'string' || !Array.isArray(body.customerIds) || typeof body.idempotencyKey !== 'string') throw invalid();
  const normalized = normalizeCampaignBody(body.name, body.customerIds, body.idempotencyKey);
  if (JSON.stringify(normalized) !== JSON.stringify({ name: body.name, customerIds: body.customerIds, idempotencyKey: body.idempotencyKey })) throw invalid();
  return { version: 1, org: 'northline', actorId: value.actorId as CampaignJournal['actorId'], body: normalized };
}
export function sameCampaignJournal(left: CampaignJournal | null, right: CampaignJournal): boolean { return left !== null && JSON.stringify(left) === JSON.stringify(right); }
export function validateCampaignReceipt(value: unknown, body?: CampaignBody): QueuedCampaignReceipt {
  if (!object(value) || !uuid(value.id) || !validName(value.name) || !timestamp(value.createdAt) || !Array.isArray(value.recipients) || value.recipients.length < 1 || value.recipients.length > 10) throw invalid();
  const ids: string[] = []; const commands: string[] = [];
  for (const recipient of value.recipients) {
    if (!object(recipient) || !customerId(recipient.customerId) || !uuid(recipient.commandId)) throw invalid();
    ids.push(recipient.customerId); commands.push(recipient.commandId);
  }
  if (new Set(ids).size !== ids.length || new Set(commands).size !== commands.length || body && (body.name !== value.name || JSON.stringify(sortCustomerIds(ids)) !== JSON.stringify(body.customerIds))) throw invalid();
  return value as QueuedCampaignReceipt;
}
const states = ['queued', 'running', 'accepted', 'skipped', 'failed', 'needs_attention', 'cancelled'];
const steps = ['queued', 'preparing', 'reasoning', 'delivery', 'done'];
const reasons = ['CONSENT_REQUIRED', 'PROMOTIONS_DISABLED', 'CONTACT_UNAVAILABLE', 'CONTACT_CHANGED', 'STALE_RECOMMENDATION', 'TRANSPORT_DISABLED', 'REQUEST_EXPIRED', 'PROVIDER_OUTCOME_UNKNOWN', 'REASONING_FAILED', 'DELIVERY_FAILED', 'NO_RECOMMENDATIONS', 'INTERNAL_ERROR'];
export function validateCampaignSnapshot(value: unknown, original?: QueuedCampaignReceipt): QueuedCampaignSnapshot {
  if (!object(value)) throw invalid();
  const receipt = validateCampaignReceipt(value.receipt);
  if (original && (receipt.id !== original.id || receipt.name !== original.name || receipt.createdAt !== original.createdAt || JSON.stringify([...receipt.recipients].sort((a,b) => a.customerId.localeCompare(b.customerId))) !== JSON.stringify([...original.recipients].sort((a,b) => a.customerId.localeCompare(b.customerId))))) throw invalid();
  if (!Array.isArray(value.members) || value.members.length !== receipt.recipients.length) throw invalid();
  const seen = new Set<string>();
  for (const member of value.members) {
    if (!object(member) || !uuid(member.id) || seen.has(member.id) || !receipt.recipients.some((r) => r.commandId === member.id && r.customerId === member.customerId) || typeof member.customerName !== 'string' || !member.customerName.trim() || !states.includes(member.state as string) || !steps.includes(member.step as string) || !Number.isInteger(member.version) || (member.version as number) < 1 || !Number.isInteger(member.attempt) || (member.attempt as number) < 0 || ![null, 'accepted', 'failed'].includes(member.effectiveOutcome as string | null) || !(member.reasonCode === null || reasons.includes(member.reasonCode as string)) || !timestamp(member.createdAt) || !timestamp(member.updatedAt) || !timestamp(member.expiresAt)) throw invalid();
    for (const key of ['taskId', 'reasoningReceiptId', 'deliveryReceiptId']) if (!(member[key] === null || uuid(member[key]))) throw invalid();
    if (!(member.taskVersion === null || Number.isInteger(member.taskVersion) && (member.taskVersion as number) >= 1)) throw invalid();
    seen.add(member.id);
  }
  return value as QueuedCampaignSnapshot;
}
export function validateCampaignList(value: unknown): QueuedCampaignList {
  if (!object(value) || !timestamp(value.asOf) || value.limit !== 20 || !Number.isInteger(value.total) || (value.total as number) < 0 || !Array.isArray(value.campaigns) || value.campaigns.length !== Math.min(value.total as number, 20)) throw invalid();
  const campaigns = value.campaigns.map((item) => validateCampaignSnapshot(item));
  if (new Set(campaigns.map((c) => c.receipt.id)).size !== campaigns.length) throw invalid();
  return value as QueuedCampaignList;
}
export function campaignCounts(members: CustomerExperience[]) {
  const counts = { accepted: 0, failed: 0, queued: 0, running: 0, attention: 0, skipped: 0, cancelled: 0 };
  for (const member of members) {
    if (member.effectiveOutcome === 'accepted') counts.accepted++;
    else if (member.effectiveOutcome === 'failed') counts.failed++;
    else if (member.state === 'queued') counts.queued++;
    else if (member.state === 'running') counts.running++;
    else if (customerExperienceBlocksNew(member)) counts.attention++;
    else if (member.state === 'failed') counts.failed++;
    else if (member.state === 'cancelled') counts.cancelled++;
    else counts.skipped++;
  }
  return counts;
}
