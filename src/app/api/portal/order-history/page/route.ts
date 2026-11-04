import { portalRequest } from '../../../../../server/portal';
import { getPortalOrderHistoryPage, parsePortalOrderHistoryPage } from '../../../../../server/portal-order-history';

export const GET = (request: Request) => portalRequest(request, async principal =>
  getPortalOrderHistoryPage(principal, parsePortalOrderHistoryPage(request))
);
