import type { DemoPurchaseConsent } from '../../../../contracts';
import { ORG_ID, rpc } from '../../../../server/db';
import { body, handle, AppError } from '../../../../server/http';
import { consentInput } from '../../../../server/validation';

export async function POST(request: Request) {
  return handle(request, async principal => {
    const input = await body(request, consentInput);
    if (input.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The confirmation must belong to the current customer persona.');
    return rpc<DemoPurchaseConsent>('ambassadors_consent', { p_org: ORG_ID, p_actor: principal.actorId, p_payload: input });
  }, { role: 'customer', mutation: true });
}
