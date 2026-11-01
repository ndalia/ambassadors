import { portalRequest } from '../../../../../server/portal';
import { getSkincareContext } from '../../../../../server/skincare-demo';
import { id } from '../../../../../server/validation';
export const GET = (request: Request) => portalRequest(request, principal => {
  const selected = new URL(request.url).searchParams.get('customerId');
  return getSkincareContext(principal, selected === null ? principal.customerId : id.parse(selected));
});
