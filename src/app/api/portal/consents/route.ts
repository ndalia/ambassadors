import type { DemoPurchaseConsent } from '../../../../contracts';
import { ORG_ID, rpc } from '../../../../server/db';
import { AppError, body } from '../../../../server/http';
import { portalRequest } from '../../../../server/portal';
import { consentInput, id } from '../../../../server/validation';

const input = consentInput.omit({ customerId: true }).extend({ customerId: id.optional() }).strict();
export const POST = (request: Request) => portalRequest(request, async principal => {
  const payload = await body(request, input);
  if (payload.customerId && payload.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The approval must belong to this storefront customer.');
  return rpc<DemoPurchaseConsent>('ambassadors_consent', { p_org: ORG_ID, p_actor: principal.actorId, p_payload: { ...payload, customerId: principal.customerId } });
}, true);
