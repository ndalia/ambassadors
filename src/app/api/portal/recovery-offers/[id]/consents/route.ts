import { body } from '../../../../../../server/http';
import { portalRequest } from '../../../../../../server/portal';
import { createRecoveryOfferConsent, recoveryConsentInput } from '../../../../../../server/agents/recovery-offers';
export const POST = (request: Request, context: { params: Promise<{ id: string }> }) => portalRequest(request, async principal =>
  createRecoveryOfferConsent(principal, (await context.params).id, await body(request, recoveryConsentInput)), true);
