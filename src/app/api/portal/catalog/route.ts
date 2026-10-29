import { portalRequest } from '../../../../server/portal';
import { getCatalog } from '../../../../server/repositories/reads';
export const GET = (request: Request) => portalRequest(request, () => getCatalog());
