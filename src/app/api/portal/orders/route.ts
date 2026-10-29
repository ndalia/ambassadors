import type { PortalOrderResult } from '../../../../contracts';
import { AppError, body } from '../../../../server/http';
import { portalRequest } from '../../../../server/portal';
import { orderInput, id } from '../../../../server/validation';
import { createSimulatedOrder } from '../../../../server/tools/commerce';
import { getCustomerContext } from '../../../../server/agents/customer-context';
import * as agents from '../../../../server/agents/customer-agent';
import { generateTaskReasoning } from '../../../../server/agents/task-reasoning';
import { createLocalOutreachTelegramService } from '../../../../server/notifications/local-outreach-telegram';
import { authorizePurchaseWorkflow, reservePurchaseWorkflow, sendPurchaseConfirmation, settlePurchaseWorkflow } from '../../../../server/workflows';
import { durablePurchaseJobsEnabled, getPurchaseDispatch } from '../../../../server/workflow-jobs';

const input = orderInput.omit({ customerId: true }).extend({ customerId: id.optional() }).strict();
export const POST = (request: Request) => portalRequest<PortalOrderResult>(request, async principal => {
  const payload = await body(request, input);
  if (payload.customerId && payload.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The purchase must belong to this storefront customer.');
  const order = await createSimulatedOrder({ customerId: principal.customerId!, orgId: principal.orgId, actor: 'customer', allowPurchases: true }, payload);
  if (order.run.state !== 'completed' || !order.receipt) return { order, outreach: { status: 'skipped', reason: 'Follow-up waits for a completed purchase.' } };
  try {
    const dispatch = await getPurchaseDispatch(principal, order.receipt.id);
    if (dispatch.jobs.length || dispatch.mode === 'durable') return { order, workflowJobs: dispatch.jobs,
      ...(dispatch.jobs.length ? {} : { outreach: { status: 'failed' as const, reason: 'The purchase completed; its durable workflow dispatch needs attention.' } }) };
    if (dispatch.mode !== 'legacy' || durablePurchaseJobsEnabled()) return { order, workflowJobs: [],
      outreach: { status: 'failed', reason: 'The purchase completed; workflow configuration needs attention before messages can run.' } };
  } catch {
    return { order, outreach: { status: 'failed', reason: 'The purchase completed; its workflow dispatch could not be verified. Messages were not started.' } };
  }
  let confirmation: PortalOrderResult['confirmation'];
  try { confirmation = await sendPurchaseConfirmation(principal, order.receipt.id); }
  catch { confirmation = { status: 'failed', reason: 'The purchase completed, but its confirmation could not be delivered.' }; }
  let workflow: Awaited<ReturnType<typeof reservePurchaseWorkflow>> | undefined;
  try {
    const context = await getCustomerContext(principal, principal.customerId!);
    if (context.messagePreference !== 'proactive') return { order, confirmation, outreach: { status: 'skipped', reason: 'Your messaging preference disables proactive recommendations.' } };
    workflow = await reservePurchaseWorkflow(principal, order.receipt.id, 'personalized_followup');
    if (workflow.status === 'skipped') return { order, confirmation, outreach: { status: 'skipped', reason: workflow.reason } };
    if (!workflow.newlyReserved) return { order, confirmation, outreach: { status: workflow.status === 'accepted' ? 'accepted' : 'failed',
      ...(workflow.result ? { receipt: workflow.result } : {}), ...(workflow.status === 'accepted' ? {} : { reason: 'The previous follow-up attempt is unresolved and will not be repeated.' }) } };
    if (!(await authorizePurchaseWorkflow(principal, workflow))) return { order, confirmation, outreach: { status: 'skipped', reason: 'The current workflow or contact policy prevents this follow-up.' } };
    const key = `portal-purchase-${order.receipt.id}`;
    await agents.bootstrap(principal, `${key}-agent`);
    let task = await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: `${key}-task` });
    for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) {
      task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-step-${step}` });
    }
    const reasoning = await generateTaskReasoning(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-reasoning` });
    if (reasoning.status !== 'ready') {
      await settlePurchaseWorkflow(principal, workflow, 'failed', { reason: 'Model analysis is not ready.' });
      return { order, confirmation, outreach: { status: 'failed', reason: 'The purchase completed; its model-backed follow-up needs attention.' } };
    }
    if (!(await authorizePurchaseWorkflow(principal, workflow))) return { order, confirmation, outreach: { status: 'skipped', reason: 'The current workflow or contact policy prevents this follow-up.' } };
    const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal });
    const receipt = await telegram.send(request, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-telegram` });
    await settlePurchaseWorkflow(principal, workflow, receipt.status === 'accepted' ? 'accepted' : 'unknown', { result: receipt });
    return { order, confirmation, outreach: { status: receipt.status === 'accepted' ? 'accepted' : 'failed', receipt,
      ...(receipt.status === 'accepted' ? {} : { reason: 'The purchase completed; provider acceptance of the follow-up is unresolved.' }) } };
  } catch (error) {
    if (workflow?.newlyReserved) {
      try { await settlePurchaseWorkflow(principal, workflow, 'unknown', { reason: 'The follow-up did not reach a verified outcome.' }); } catch { /* The existing sending reservation prevents an unsafe replay. */ }
    }
    return { order, confirmation, outreach: { status: 'failed', reason: error instanceof AppError ? error.message : 'The purchase completed, but its follow-up could not be prepared.' } };
  }
}, true, data => data.order.run.state === 'needs_human' ? 202 : 200);
