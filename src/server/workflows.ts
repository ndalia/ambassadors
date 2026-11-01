import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { LocalTelegramReceipt, TelegramContactPurpose, WorkflowDefinition, WorkflowId, WorkflowProposal, WorkflowProposalDecision, WorkflowWorkspace, WorkflowRunResult } from '../contracts';
import type { Principal } from './auth';
import { ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { resolveTelegramContact } from './notifications/telegram-contacts';
import { idempotencyKey } from './validation';
import { getWorkflowProposalActivations } from './workflow-proposal-activations';

type WorkflowRun = { id: string; workflowId: WorkflowId; orderId: string; status: 'sending' | 'accepted' | 'failed' | 'unknown' | 'skipped';
  reason?: string; result?: LocalTelegramReceipt; newlyReserved: boolean; customerName: string; productName: string; productId: string; quantity: number; totalCents: number;
  contactId?: string; contactRevision?: number; contactPurpose?: TelegramContactPurpose; chatHash?: string };
export type WorkflowOutcome = { status: 'accepted' | 'skipped' | 'failed'; reason?: string; receiptId?: string };
type ExpectedContact = { contactId: string; contactRevision: number; contactPurpose?: TelegramContactPurpose };

const proposalWorkflowId = z.enum(['purchase_confirmation', 'personalized_followup']);
const revision = z.number().int().positive().max(2_147_483_647);
const timestamp = z.string().datetime({ offset: true });
const count = z.number().int().nonnegative().safe();
export const workflowProposalDecisionInput = z.object({ expectedRevision: revision, idempotencyKey }).strict();
const proposalDecision = z.object({ id: z.uuid(), proposalId: z.string().min(1).max(120), workflowId: proposalWorkflowId,
  expectedRevision: revision, decision: z.literal('kept_paused'), actorId: z.literal('manager_demo'), scope: z.literal('organization'), createdAt: timestamp,
  evidence: z.object({ asOf: timestamp, periodHours: z.literal(24), completedPurchases: count, permittingCustomers: count }).strict(),
}).strict().refine(value => value.proposalId === `${value.workflowId}-enable-r${value.expectedRevision}`);
const proposalDecisions = z.object({ asOf: timestamp, matching: z.array(proposalDecision).max(2), history: z.array(proposalDecision).max(20) }).strict();
const workflowRevisions = z.array(z.object({ id: proposalWorkflowId, revision }).strict()).max(2)
  .refine(value => new Set(value.map(entry => entry.id)).size === value.length);

export function proposeWorkflowChanges(workflows: WorkflowDefinition[], signals: WorkflowWorkspace['signals']): WorkflowProposal[] {
  const proposals: WorkflowProposal[] = [];
  for (const workflow of workflows) {
    if (!workflow.enabled && signals.completedPurchases > 0 && (workflow.id === 'purchase_confirmation'
      ? signals.proactiveCustomers + signals.transactionalCustomers > 0 : signals.proactiveCustomers > 0)) {
      proposals.push({ id: `${workflow.id}-enable-r${workflow.revision}`, workflowId: workflow.id, title: `Enable ${workflow.name.toLowerCase()}`,
        rationale: 'Canonical purchases were completed in the last 24 hours. Separately, currently consented customers permit this message category through their messaging preferences.', expectedRevision: workflow.revision, enabled: true,
        evidence: [{ label: 'Canonical purchases completed in the last 24 hours', count: signals.completedPurchases },
          { label: 'Currently consented customers permitting this message category', count: workflow.id === 'purchase_confirmation' ? signals.proactiveCustomers + signals.transactionalCustomers : signals.proactiveCustomers }] });
    }
  }
  return proposals;
}

export async function getWorkflowWorkspace(): Promise<WorkflowWorkspace> {
  const [workflows, signals] = await Promise.all([
    rpc<WorkflowDefinition[]>('ambassadors_local_workflow_list', { p_org: ORG_ID }),
    rpc<WorkflowWorkspace['signals']>('ambassadors_local_workflow_signals', { p_org: ORG_ID }),
  ]);
  const revisions = workflowRevisions.safeParse(Array.isArray(workflows) ? workflows.map(workflow => ({ id: workflow.id, revision: workflow.revision })) : null);
  if (!revisions.success) throw new AppError('INTERNAL_ERROR', 'The workflow revisions could not be verified.');
  const [decisionData, activations] = await Promise.all([
    rpc('ambassadors_local_workflow_proposal_decisions', { p_org: ORG_ID, p_revisions: revisions.data }),
    getWorkflowProposalActivations(revisions.data),
  ]);
  const parsed = proposalDecisions.safeParse(decisionData);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR', 'The workflow proposal decisions could not be verified.');
  const decisions = parsed.data;
  for (const entries of [decisions.matching, decisions.history]) {
    if (new Set(entries.map(entry => entry.id)).size !== entries.length || new Set(entries.map(entry => entry.proposalId)).size !== entries.length) {
      throw new AppError('INTERNAL_ERROR', 'The workflow proposal decision identities could not be verified.');
    }
  }
  if (decisions.matching.some(entry => !revisions.data.some(rule => rule.id === entry.workflowId && rule.revision === entry.expectedRevision))
    || decisions.matching.some(entry => decisions.history.some(historical => (historical.id === entry.id || historical.proposalId === entry.proposalId) && JSON.stringify(historical) !== JSON.stringify(entry)))) {
    throw new AppError('INTERNAL_ERROR', 'The workflow proposal decision scope could not be verified.');
  }
  const decided = new Set([...decisions.matching, ...decisions.history, ...activations.matching, ...activations.history].map(entry => entry.proposalId));
  return { workflows, signals, proposals: proposeWorkflowChanges(workflows, signals).filter(proposal => !decided.has(proposal.id)), proposalDecisions: decisions, proposalActivations: activations };
}

export async function updateWorkflow(principal: Principal, id: WorkflowId, input: { expectedRevision: number; enabled: boolean; idempotencyKey: string }) {
  if (principal.role !== 'manager' || principal.actorId !== 'manager_demo' || principal.orgId !== ORG_ID) throw new AppError('UNAUTHORIZED', 'A manager must approve workflow changes.');
  return rpc<WorkflowDefinition>('ambassadors_local_workflow_update', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id,
    p_expected_revision: input.expectedRevision, p_enabled: input.enabled, p_key: input.idempotencyKey });
}

export async function decideWorkflowProposal(principal: Principal, id: WorkflowId, input: z.infer<typeof workflowProposalDecisionInput>): Promise<WorkflowProposalDecision> {
  if (!principal || principal.role !== 'manager' || principal.actorId !== 'manager_demo' || principal.orgId !== ORG_ID) throw new AppError('UNAUTHORIZED', 'A Manager must record workflow proposal decisions.');
  const workflow = proposalWorkflowId.parse(id);
  const parsed = workflowProposalDecisionInput.parse(input);
  const result = proposalDecision.safeParse(await rpc('ambassadors_local_workflow_proposal_decide', { p_org: ORG_ID, p_actor: principal.actorId,
    p_id: workflow, p_expected_revision: parsed.expectedRevision, p_key: parsed.idempotencyKey }));
  if (!result.success || result.data.workflowId !== workflow || result.data.expectedRevision !== parsed.expectedRevision) {
    throw new AppError('INTERNAL_ERROR', 'The workflow proposal decision receipt could not be verified.');
  }
  return result.data;
}

export async function reservePurchaseWorkflow(principal: Principal, receiptId: string, workflowId: WorkflowId, expectedContact?: ExpectedContact): Promise<WorkflowRun> {
  if (principal.role !== 'customer' || !principal.customerId || principal.actorId !== principal.customerId || principal.orgId !== ORG_ID) throw new AppError('UNAUTHORIZED', 'A customer-owned purchase is required.');
  const purpose = workflowId === 'personalized_followup' ? 'proactive' : 'transactional';
  const contact = await resolveWorkflowContact(principal.customerId, purpose, expectedContact);
  return rpc<WorkflowRun>('ambassadors_local_workflow_reserve', { p_org: ORG_ID, p_customer: principal.customerId, p_workflow: workflowId,
    p_receipt: receiptId, p_chat_hash: contact ? createHash('sha256').update(contact.chatId).digest('hex') : null,
    p_contact_id: contact?.id ?? null, p_contact_revision: contact?.revision ?? null, p_contact_purpose: contact?.purpose ?? null });
}

async function resolveWorkflowContact(customer: string, intent: 'transactional' | 'proactive', expected?: ExpectedContact) {
  try {
    const contact = await resolveTelegramContact(customer, intent, expected ? { contactId: expected.contactId, revision: expected.contactRevision } : undefined);
    return contact && (!expected?.contactPurpose || contact.purpose === expected.contactPurpose) ? contact : null;
  } catch (error) {
    if (error instanceof AppError && error.code === 'NOT_CONFIGURED') return null;
    throw error;
  }
}

export async function settlePurchaseWorkflow(principal: Principal, run: WorkflowRun, status: 'accepted' | 'failed' | 'unknown' | 'skipped',
  options: { result?: LocalTelegramReceipt; messageId?: string; reason?: string } = {}) {
  await rpc('ambassadors_local_workflow_settle', { p_org: ORG_ID, p_customer: principal.customerId, p_id: run.id, p_status: status,
    p_result: options.result ?? null, p_message_id: options.messageId ?? null, p_reason: options.reason ?? null });
}

export async function workflowEnabled(id: WorkflowId): Promise<boolean> {
  return (await rpc<WorkflowDefinition[]>('ambassadors_local_workflow_list', { p_org: ORG_ID })).find(rule => rule.id === id)?.enabled === true;
}

export function authorizePurchaseWorkflow(principal: Principal, run: WorkflowRun): Promise<boolean> {
  return rpc<boolean>('ambassadors_local_workflow_authorize', { p_org: ORG_ID, p_customer: principal.customerId, p_id: run.id });
}

export async function sendPurchaseConfirmation(principal: Principal, receiptId: string, fetchImpl: typeof fetch = fetch,
  effects: { beforeEffect?: () => Promise<void>; afterEffect?: () => Promise<void>; expectedContact?: ExpectedContact } = {}): Promise<WorkflowOutcome> {
  const run = await reservePurchaseWorkflow(principal, receiptId, 'purchase_confirmation', effects.expectedContact);
  if (run.status === 'skipped') return { status: 'skipped', reason: run.reason, receiptId: run.id };
  if (!run.newlyReserved) return { status: run.status === 'accepted' ? 'accepted' : 'failed', receiptId: run.id,
    ...(run.status === 'accepted' ? {} : { reason: run.reason ?? 'The previous confirmation attempt is unresolved; it will not be sent again.' }) };
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const contact = await resolveWorkflowContact(principal.customerId!, 'transactional', effects.expectedContact);
  if (process.env.AMBASSADORS_AUTH_MODE !== 'local' || process.env.AMBASSADORS_LOCAL_DEMO !== 'true'
    || process.env.AMBASSADORS_LOCAL_TELEGRAM_ENABLED !== 'true' || !token || !contact) {
    await settlePurchaseWorkflow(principal, run, 'skipped', { reason: 'No current Telegram contact is configured for this customer.' });
    return { status: 'skipped', reason: 'No current Telegram contact is configured for this customer.', receiptId: run.id };
  }
  const total = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(run.totalCents / 100);
  const brand = process.env.AMBASSADORS_DEMO_SCENARIO === 'skincare' ? 'Dew Edit' : 'Northline';
  const message = `Hi ${run.customerName.split(' ')[0]}, your ${brand} order is recorded: ${run.quantity} × ${run.productName}, ${total} total. Order ${run.orderId}. Your Ambassador will keep you updated.`;
  if (!(await authorizePurchaseWorkflow(principal, run))) return { status: 'skipped', reason: 'The current workflow or contact preference prevents this message.', receiptId: run.id };
  const currentContact = await resolveWorkflowContact(principal.customerId!, 'transactional', { contactId: contact.id, contactRevision: contact.revision });
  if (!currentContact || currentContact.id !== contact.id || currentContact.revision !== contact.revision) {
    await settlePurchaseWorkflow(principal, run, 'skipped', { reason: 'The Telegram contact changed before delivery.' });
    return { status: 'skipped', reason: 'The Telegram contact changed before delivery.', receiptId: run.id };
  }
  await effects.beforeEffect?.();
  const sendContact = await resolveWorkflowContact(principal.customerId!, 'transactional', { contactId: currentContact.id, contactRevision: currentContact.revision });
  if (!sendContact || sendContact.id !== currentContact.id || sendContact.revision !== currentContact.revision) {
    await settlePurchaseWorkflow(principal, run, 'skipped', { reason: 'The Telegram contact changed before provider I/O.' });
    return { status: 'skipped', reason: 'The Telegram contact changed before provider I/O.', receiptId: run.id };
  }
  let state: 'accepted' | 'failed' | 'unknown' = 'unknown';
  let messageId: string | undefined;
  try {
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: sendContact.chatId, text: message }), signal: AbortSignal.timeout(10000) });
    const payload = await response.json() as { ok?: boolean; result?: { message_id?: number; chat?: { id?: number | string } } };
    if (response.ok && payload.ok === true && Number.isSafeInteger(payload.result?.message_id) && (payload.result?.message_id ?? 0) > 0 && String(payload.result?.chat?.id) === sendContact.chatId) {
      state = 'accepted'; messageId = String(payload.result!.message_id);
    } else if (response.status >= 400 && response.status < 500 && response.status !== 408) state = 'failed';
  } catch { /* An uncertain provider result is persisted and never retried automatically. */ }
  await settlePurchaseWorkflow(principal, run, state, { messageId, ...(state === 'accepted' ? {} : { reason: 'The confirmation was not accepted or its provider outcome is unresolved.' }) });
  await effects.afterEffect?.();
  return { status: state === 'accepted' ? 'accepted' : 'failed', receiptId: run.id,
    ...(state === 'accepted' ? {} : { reason: 'The confirmation was not accepted or its provider outcome is unresolved.' }) };
}

export async function runPromotionWorkflow(_request: Request, _staff: Principal, _input: { customerId: string; idempotencyKey: string }): Promise<WorkflowRunResult> {
  throw new AppError('NOT_CONFIGURED', 'Manual promotion runs have moved to /api/v1/customer-experiences.');
}
