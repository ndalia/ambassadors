import type { PortalOrderResult } from '../../../../contracts';
import { AppError, body } from '../../../../server/http';
import { portalRequest } from '../../../../server/portal';
import { orderInput, id } from '../../../../server/validation';
import { createSimulatedOrder } from '../../../../server/tools/commerce';
import { getCustomerContext } from '../../../../server/agents/customer-context';
import * as agents from '../../../../server/agents/customer-agent';
import { generateTaskReasoning } from '../../../../server/agents/task-reasoning';
import { createLocalOutreachTelegramService } from '../../../../server/notifications/local-outreach-telegram';

const input = orderInput.omit({ customerId: true }).extend({ customerId: id.optional() }).strict();
export const POST = (request: Request) => portalRequest<PortalOrderResult>(request, async principal => {
  const payload = await body(request, input);
  if (payload.customerId && payload.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The purchase must belong to this storefront customer.');
  const order = await createSimulatedOrder({ customerId: principal.customerId!, orgId: principal.orgId, actor: 'customer', allowPurchases: true }, payload);
  if (order.run.state !== 'completed' || !order.receipt) return { order, outreach: { status: 'skipped', reason: 'Follow-up waits for a completed purchase.' } };
  try {
    const context = await getCustomerContext(principal, principal.customerId!);
    if (context.messagePreference !== 'proactive') return { order, outreach: { status: 'skipped', reason: 'Your messaging preference disables proactive recommendations.' } };
    const key = `portal-purchase-${order.receipt.id}`;
    await agents.bootstrap(principal, `${key}-agent`);
    let task = await agents.createTask(principal, { kind: 'prepare_recommendations', idempotencyKey: `${key}-task` });
    for (let step = 0; step < 2 && ['queued', 'running'].includes(task.state); step++) {
      task = await agents.advanceTask(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-step-${step}` });
    }
    const reasoning = await generateTaskReasoning(principal, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-reasoning` });
    if (reasoning.status !== 'ready') return { order, outreach: { status: 'failed', reason: 'The purchase completed; its model-backed follow-up needs attention.' } };
    const telegram = createLocalOutreachTelegramService({ resolvePrincipal: async () => principal });
    const receipt = await telegram.send(request, task.id, { expectedVersion: task.version, idempotencyKey: `${key}-telegram` });
    return { order, outreach: { status: receipt.status === 'accepted' ? 'accepted' : 'failed', receipt,
      ...(receipt.status === 'accepted' ? {} : { reason: 'The purchase completed; provider acceptance of the follow-up is unresolved.' }) } };
  } catch (error) {
    return { order, outreach: { status: 'failed', reason: error instanceof AppError ? error.message : 'The purchase completed, but its follow-up could not be prepared.' } };
  }
}, true, data => data.order.run.state === 'needs_human' ? 202 : 200);
