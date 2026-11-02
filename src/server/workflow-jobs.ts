import { randomUUID } from 'node:crypto';
import type { WorkflowJob, WorkflowJobDetail, WorkflowJobList, WorkflowJobState, WorkflowJobStep } from '../contracts';
import type { Principal } from './auth';
import { isDbConfigured, ORG_ID, rpc } from './db';
import { AppError } from './errors';
import { getCustomer } from './repositories/reads';
import * as agents from './agents/customer-agent';
import { generateTaskReasoning, getOptionalTaskReasoning } from './agents/task-reasoning';
import { createLocalOutreachTelegramService } from './notifications/local-outreach-telegram';
import { hostedPilotEnabled } from './runtime';
import { sendRecoveryOfferTelegram } from './notifications/recovery-offer-telegram';
import { sendShipmentDelayTelegram } from './notifications/shipment-delay-telegram';
import { resolveTelegramContact } from './notifications/telegram-contacts';
import { reservePurchaseWorkflow, authorizePurchaseWorkflow, settlePurchaseWorkflow, sendPurchaseConfirmation } from './workflows';

type Checkpoint = { taskId?: string; taskVersion?: number; reasoningReceiptId?: string; reasoningReady?: boolean;
  deliveryReceiptId?: string; requiredCardCount?: number; requiredProductIds?: string[]; workflowReceiptId?: string;
  delay?: { customerFirstName: string; originalProductName: string };
  recovery?: { customerFirstName: string; originalProductName: string; offerProductId: string; offerProductName: string;
    priceCents: number; catalogPriceCents: number; expiresAt: string } };
type JobWithContact = WorkflowJob & { contactId?: string | null; contactRevision?: number | null; contactPurpose?: string | null };
type Claim = { job: JobWithContact; fence: number; leaseOwner: string; data: Checkpoint; modelStarted: boolean; deliveryStarted: boolean; effectInflight: boolean };
class JobStopped extends Error {}

export function durablePurchaseJobsEnabled(): boolean {
  return process.env.AMBASSADORS_DURABLE_WORKFLOWS_ENABLED === 'true' && process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true';
}

export async function getPurchaseDispatch(principal: Principal, receiptId: string): Promise<{ mode: 'durable' | 'legacy' | 'blocked'; enabled: boolean; jobs: WorkflowJob[] }> {
  // Hosted baseline has no local job extension. Local lookup failures never enable inline providers.
  if (process.env.AMBASSADORS_LOCAL_DEMO !== 'true' || process.env.AMBASSADORS_AUTH_MODE !== 'local') return { mode: 'legacy', enabled: false, jobs: [] };
  access(principal);
  return rpc('ambassadors_local_workflow_job_dispatch', { p_org: ORG_ID, p_actor: principal.actorId, p_receipt: receiptId });
}

function access(principal: Principal): void {
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Durable workflow storage is not configured.');
  if (!principal || principal.orgId !== ORG_ID || !['customer', 'operator', 'manager'].includes(principal.role)) throw new AppError('UNAUTHORIZED', 'A current workflow session is required.');
}

export function listWorkflowJobs(principal: Principal, filters: { customerId?: string; orderId?: string; state?: WorkflowJobState; limit?: number } = {}): Promise<WorkflowJobList> {
  access(principal);
  if (principal.role === 'customer' && filters.customerId && filters.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The job list belongs to another customer.');
  if (hostedPilotEnabled()) return rpc<WorkflowJobList>('ambassadors_hosted_telegram_workflow_jobs', { p_org: ORG_ID, p_actor: principal.actorId,
    p_customer: principal.role === 'customer' ? principal.customerId : filters.customerId ?? null, p_order: filters.orderId ?? null })
    .then(result => ({ jobs: result.jobs.filter(job => filters.state === undefined || job.state === filters.state).slice(0, filters.limit ?? 50) }));
  return rpc('ambassadors_local_workflow_jobs_list', { p_org: ORG_ID, p_actor: principal.actorId,
    p_customer: principal.role === 'customer' ? principal.customerId : filters.customerId ?? null,
    p_order: filters.orderId ?? null, p_state: filters.state ?? null, p_limit: filters.limit ?? 50 });
}

export function getWorkflowJob(principal: Principal, id: string): Promise<WorkflowJobDetail> {
  access(principal);
  return rpc('ambassadors_local_workflow_job_detail', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id });
}

export function controlWorkflowJob(principal: Principal, id: string, action: 'retry' | 'cancel', input: { expectedVersion: number; idempotencyKey: string }): Promise<WorkflowJobDetail> {
  access(principal);
  if (principal.role !== 'manager') throw new AppError('UNAUTHORIZED', 'A manager must approve job controls.');
  return rpc('ambassadors_local_workflow_job_control', { p_org: ORG_ID, p_actor: principal.actorId, p_id: id, p_action: action,
    p_expected_version: input.expectedVersion, p_key: input.idempotencyKey });
}

/** One claimed job per invocation; only this module supplies provider hooks and customer identity. */
export async function processNextWorkflowJob(_request: Request, lane?: 'transactional' | 'recommendation'): Promise<{ processed: boolean; jobId?: string; state?: WorkflowJobState }> {
  if (lane !== undefined && lane !== 'transactional' && lane !== 'recommendation') throw new AppError('INVALID_INPUT', 'The workflow lane is invalid.');
  if (!durablePurchaseJobsEnabled()) throw new AppError('NOT_CONFIGURED', 'The durable local worker is disabled.');
  const owner = randomUUID();
  const initial = await rpc<Claim | null>(lane === undefined ? 'ambassadors_local_workflow_jobs_claim' : 'ambassadors_local_workflow_jobs_claim_lane',
    { p_owner: owner, p_lease_seconds: 120, ...(lane === undefined ? {} : { p_lane: lane }) });
  if (!initial) return { processed: false };
  const initialJob = { ...initial.job };
  const classification = ['purchase_confirmation', 'shipment_delay_update'].includes(initialJob.workflowId) ? 'transactional'
    : ['personalized_followup', 'shipment_recovery_offer'].includes(initialJob.workflowId) ? 'recommendation' : null;
  if (lane !== undefined && classification !== lane) throw new AppError('INTERNAL_ERROR', 'The claimed workflow does not match the requested lane.');
  let claim: Claim = initial;
  const id = claim.job.id;
  const fence = claim.fence;
  const binding = { p_id: id, p_owner: owner, p_fence: fence };
  const accept = (next: Claim) => {
    const sourceFields = ['id', 'customerId', 'workflowId', 'orderId', 'sourceReceiptId', 'sourceRunId',
      'sourceOfferId', 'sourceOfferVersion', 'sourceCaseId', 'sourceReportVersion', 'contactId', 'contactRevision', 'contactPurpose'] as const;
    if (sourceFields.some(field => next.job[field] !== initialJob[field])
      || next.job.state === 'running' && (next.fence !== fence || next.leaseOwner !== owner)) {
      throw new AppError('INTERNAL_ERROR', 'The workflow lease binding changed.');
    }
    claim = next;
  };
  const guard = async (effect?: 'policy' | 'model' | 'delivery') => {
    accept(await rpc<Claim>('ambassadors_local_workflow_job_guard', { ...binding, p_effect: effect ?? null }));
    if (claim.job.state !== 'running') throw new JobStopped();
  };
  const checkpoint = async (step: WorkflowJobStep, data: Checkpoint = {}, state?: 'accepted' | 'skipped' | 'failed' | 'needs_attention', reasonCode?: string, reason?: string) => {
    accept(await rpc<Claim>('ambassadors_local_workflow_job_checkpoint', { ...binding, p_step: step, p_data: data,
      p_state: state ?? null, p_reason_code: reasonCode ?? null, p_reason: reason ?? null }));
  };
  try {
    await guard('policy');
    if (classification === null) {
      await checkpoint('done', {}, 'failed', 'UNSUPPORTED_WORKFLOW', 'This worker does not support the queued workflow kind.');
      return { processed: true, jobId: id, state: claim.job.state };
    }
    const customer = await getCustomer(claim.job.customerId);
    if (!customer?.consented) {
      await checkpoint('done', {}, 'skipped', 'CONSENT_WITHDRAWN', 'Customer profile consent is unavailable.');
      return { processed: true, jobId: id, state: claim.job.state };
    }
    const principal: Principal = { actorId: customer.id, customerId: customer.id, role: 'customer', orgId: ORG_ID, expiresAt: Date.now() + 3600000 };
    const contactIntent = ['purchase_confirmation', 'shipment_delay_update'].includes(claim.job.workflowId) ? 'transactional' : 'proactive';
    const contactPurpose: 'transactional' | 'transactional_and_proactive' | null = claim.job.contactPurpose === 'transactional' || claim.job.contactPurpose === 'transactional_and_proactive'
      ? claim.job.contactPurpose : null;
    const expectedContact = claim.job.contactId && claim.job.contactRevision && contactPurpose
      ? { contactId: claim.job.contactId, contactRevision: claim.job.contactRevision, contactPurpose } : null;
    if (!expectedContact) {
      await checkpoint('done', {}, 'skipped', 'CONTACT_UNBOUND', 'This queued workflow has no durable Telegram contact binding.');
      return { processed: true, jobId: id, state: claim.job.state };
    }
    const currentContact = async () => {
      if (!expectedContact) return null;
      const contact = await resolveTelegramContact(principal.customerId!, contactIntent, { contactId: expectedContact.contactId, revision: expectedContact.contactRevision });
      if (!contact || contact.id !== expectedContact.contactId || contact.revision !== expectedContact.contactRevision || contact.purpose !== expectedContact.contactPurpose) {
        throw new AppError('CONSENT_REQUIRED', 'The Telegram contact changed before this workflow effect.');
      }
      return contact;
    };
    if (claim.job.workflowId === 'shipment_delay_update') {
      await checkpoint('preparing');
      await guard('delivery');
      const delay = claim.data.delay;
      if (!delay || !claim.job.sourceCaseId || claim.job.sourceReportVersion !== 1) {
        await checkpoint('done', {}, 'skipped', 'REPORT_SOURCE_UNAVAILABLE', 'The original shipment-delay report is unavailable.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      let outcome;
      try {
        outcome = await sendShipmentDelayTelegram({ ...delay, jobId: id, owner, fence, caseId: claim.job.sourceCaseId,
          reportVersion: 1, customerId: claim.job.customerId, ...expectedContact }, { beforeEffect: () => guard('delivery') });
      } catch (error) {
        if (error instanceof AppError && ['CONSENT_REQUIRED', 'NOT_CONFIGURED'].includes(error.code)) {
          await checkpoint('done', {}, 'skipped', error.code === 'NOT_CONFIGURED' ? 'WORKFLOW_DISABLED' : 'POLICY_BLOCKED',
            'Current transport or customer contact policy prevented the shipment-delay update.');
          return { processed: true, jobId: id, state: claim.job.state };
        }
        throw error;
      }
      await guard();
      if (outcome.status === 'accepted') await checkpoint('done', { deliveryReceiptId: outcome.id }, 'accepted');
      else await checkpoint('done', { deliveryReceiptId: outcome.id }, 'needs_attention',
        outcome.status === 'failed' ? 'DELIVERY_FAILED' : 'DELIVERY_UNVERIFIED',
        'The shipment-delay update has no verified provider acceptance; automatic replay is blocked.');
      return { processed: true, jobId: id, state: claim.job.state };
    }
    const origin = process.env.AMBASSADORS_APP_ORIGIN!;
    const url = new URL(origin);
    const request = new Request(`${origin}/api/v1/workflow-jobs`, { method: 'POST', headers: { host: url.host, origin } });
    const key = `job-${id}`;
    const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal,
      ...(expectedContact ? { resolveContact: async (customer, purpose) => {
        const contact = await resolveTelegramContact(customer, purpose === 'transactional' ? 'transactional' : 'proactive', { contactId: expectedContact.contactId, revision: expectedContact.contactRevision });
        return contact && contact.id === expectedContact.contactId && contact.revision === expectedContact.contactRevision ? contact : null;
      } } : {}),
      beforeEffect: () => guard('delivery'), afterEffect: () => guard() });
    const requireTelegram = () => {
      const status = telegram.getStatus(request);
      if (!status.configured) throw new AppError('NOT_CONFIGURED', 'Telegram configuration is required.');
    };
    if (claim.job.workflowId === 'purchase_confirmation') {
      await checkpoint('preparing');
      requireTelegram();
      await checkpoint('delivery');
      await guard('delivery');
      const outcome = await sendPurchaseConfirmation(principal, claim.job.sourceReceiptId, fetch, {
        beforeEffect: () => guard('delivery'), afterEffect: () => guard(),
        ...(expectedContact ? { expectedContact } : {}),
      });
      if (outcome.status === 'accepted') await checkpoint('done', { workflowReceiptId: outcome.receiptId, deliveryReceiptId: outcome.receiptId }, 'accepted');
      else if (outcome.status === 'skipped') await checkpoint('done', {}, 'skipped', 'POLICY_BLOCKED', 'The current workflow or contact policy prevented confirmation.');
      else await checkpoint('done', {}, 'needs_attention', 'DELIVERY_UNVERIFIED', 'Confirmation has no verified provider acceptance; replay is blocked.');
    } else if (claim.job.workflowId === 'shipment_recovery_offer') {
      if (process.env.AMBASSADORS_RECOVERY_OFFERS_ENABLED !== 'true') {
        await checkpoint('done', {}, 'skipped', 'WORKFLOW_DISABLED', 'Shipment recovery offers are disabled for this local worker.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      await checkpoint('preparing');
      await guard('delivery');
      const recovery = claim.data.recovery;
      if (!recovery || !claim.job.sourceOfferId || !claim.job.sourceOfferVersion || !expectedContact) {
        await checkpoint('done', {}, 'skipped', 'RECOVERY_OFFER_STALE', 'The approved recovery offer binding is unavailable.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      let outcome;
      try {
        outcome = await sendRecoveryOfferTelegram({ ...recovery, jobId: id, owner, fence, offerId: claim.job.sourceOfferId,
          offerVersion: claim.job.sourceOfferVersion, customerId: claim.job.customerId, contactId: expectedContact.contactId,
          contactRevision: expectedContact.contactRevision, contactPurpose: 'transactional_and_proactive' }, { beforeEffect: () => guard('delivery') });
      } catch (error) {
        if (error instanceof AppError && error.code === 'CONSENT_REQUIRED') {
          await checkpoint('done', {}, 'skipped', 'RECOVERY_OFFER_STALE', 'The recovery offer contact changed before delivery.');
          return { processed: true, jobId: id, state: claim.job.state };
        }
        throw error;
      }
      await guard();
      if (outcome.status === 'accepted') await checkpoint('done', { deliveryReceiptId: outcome.id }, 'accepted');
      else if (outcome.status === 'failed') await checkpoint('done', { deliveryReceiptId: outcome.id }, 'needs_attention', 'DELIVERY_FAILED', 'The recovery notification was refused by Telegram; automatic replay is blocked.');
      else await checkpoint('done', { deliveryReceiptId: outcome.id }, 'needs_attention', 'DELIVERY_UNVERIFIED', 'Recovery notification acceptance is unresolved; automatic replay is blocked.');
    } else if (claim.job.workflowId === 'personalized_followup') {
      await checkpoint('preparing');
      await agents.bootstrap(principal, `${key}-agent`);
      let task = claim.data.taskId ? await agents.getTask(principal, claim.data.taskId)
        : await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: `${key}-task` });
      task = await agents.getTask(principal, task.id);
      for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) {
        task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-advance-${task.version}` });
      }
      if (task.state !== 'input_required' || task.stale) {
        await checkpoint('done', {}, 'failed', 'TASK_NOT_CURRENT', 'Prepare a current recommendation task before retrying.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      await checkpoint('preparing', { taskId: task.id, taskVersion: task.version });
      let reasoning = await getOptionalTaskReasoning(principal, task.id);
      if (!reasoning) {
        if (!process.env.OPENAI_API_KEY?.trim()) throw new AppError('NOT_CONFIGURED', 'OpenAI configuration is required.');
        await checkpoint('reasoning');
        await currentContact();
        await guard('model');
        reasoning = await generateTaskReasoning(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-reasoning` }, {
          beforeEffect: () => guard('model'), afterEffect: () => guard(),
        });
      }
      if (reasoning.status !== 'ready') {
        await checkpoint('done', {}, 'needs_attention', reasoning.errorCode ?? 'MODEL_UNVERIFIED', 'Model generation has no usable verified result; automatic repetition is blocked.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      await checkpoint('reasoning', { reasoningReceiptId: reasoning.id, reasoningReady: true });
      requireTelegram();
      const workflow = await reservePurchaseWorkflow(principal, claim.job.sourceReceiptId, 'personalized_followup', expectedContact ?? undefined);
      if (workflow.status === 'skipped') {
        await checkpoint('done', {}, 'skipped', 'POLICY_BLOCKED', 'The current contact policy excludes personalized follow-ups.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      if (workflow.status !== 'sending' || (!workflow.newlyReserved && claim.data.workflowReceiptId !== workflow.id) || !(await authorizePurchaseWorkflow(principal, workflow))) {
        await checkpoint('done', {}, 'needs_attention', 'EXISTING_DELIVERY_OUTCOME', 'An existing workflow outcome requires review before further delivery.');
        return { processed: true, jobId: id, state: claim.job.state };
      }
      await checkpoint('delivery', { workflowReceiptId: workflow.id });
      const preview = await telegram.getPreview(request, task.id);
      await checkpoint('delivery', { workflowReceiptId: workflow.id, requiredCardCount: preview.productCards?.length ?? 0, requiredProductIds: preview.productCards?.map(card => card.productId) ?? [] });
      await guard('delivery');
      const result = await telegram.send(request, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-telegram` });
      await settlePurchaseWorkflow(principal, workflow, result.status === 'accepted' ? 'accepted' : 'unknown', { result });
      await guard();
      if (result.status === 'accepted') await checkpoint('done', { deliveryReceiptId: result.id }, 'accepted');
      else await checkpoint('done', { deliveryReceiptId: result.id }, 'needs_attention', 'DELIVERY_UNVERIFIED', 'Some required messages lack verified acceptance; automatic repetition is blocked.');
    } else {
      await checkpoint('done', {}, 'failed', 'UNSUPPORTED_WORKFLOW', 'This worker does not support the queued workflow kind.');
    }
    return { processed: true, jobId: id, state: claim.job.state };
  } catch (error) {
    if (error instanceof JobStopped) return { processed: true, jobId: id, state: claim.job.state };
    // A stale owner may retain provider evidence, but cannot settle or advance this job.
    try {
      await guard();
      await checkpoint('done', {}, 'failed', error instanceof AppError && error.code === 'NOT_CONFIGURED' ? 'CONFIGURATION_REQUIRED' : 'LOCAL_STEP_FAILED',
        'The workflow could not complete this step. Retry is offered only when the server can prove no ambiguous provider work.');
      return { processed: true, jobId: id, state: claim.job.state };
    } catch {
      const current = await rpc<WorkflowJobDetail>('ambassadors_local_workflow_job_detail', { p_org: ORG_ID, p_actor: claim.job.customerId, p_id: id });
      return { processed: true, jobId: id, state: current.job.state };
    }
  }
}
