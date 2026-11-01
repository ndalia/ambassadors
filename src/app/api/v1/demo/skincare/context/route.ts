import { handle } from '../../../../../../server/http';
import { getSkincareContext } from '../../../../../../server/skincare-demo';
import { id } from '../../../../../../server/validation';
export const GET = (request: Request) => handle(request, principal => {
  const selected = new URL(request.url).searchParams.get('customerId');
  return getSkincareContext(principal, selected === null ? undefined : id.parse(selected));
});
