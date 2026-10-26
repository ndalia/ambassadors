import { createSimulatedOrder } from '../tools/commerce';
import { body, handle, AppError } from '../http';
import { orderInput } from '../validation';

export function purchase(request: Request, retry: boolean) {
  return handle(request, async principal => {
    const input = await body(request, orderInput);
    if (input.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'Only the confirmed customer may request this purchase.');
    return createSimulatedOrder({ customerId: principal.customerId!, orgId: principal.orgId, actor: 'customer', allowPurchases: true }, input, retry);
  }, { role: 'customer', mutation: true, successStatus: data => data.run.state === 'needs_human' ? 202 : 200 });
}
