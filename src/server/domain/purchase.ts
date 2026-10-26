import type { OrderAttempt } from '../../contracts';
import { ORG_ID, rpc } from '../db';
import { body, handle, AppError } from '../http';
import { orderInput } from '../validation';

export function purchase(request: Request, retry: boolean) {
  return handle(request, async principal => {
    const input = await body(request, orderInput);
    if (input.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'Only the confirmed customer may request this purchase.');
    return rpc<OrderAttempt>('ambassadors_order', { p_org: ORG_ID, p_actor: principal.actorId, p_payload: input, p_retry: retry });
  }, { role: 'customer', mutation: true, successStatus: data => data.run.state === 'needs_human' ? 202 : 200 });
}
