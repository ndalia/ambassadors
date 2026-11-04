import { handle } from '../../../../../../server/http';
import { getSkincareAnalytics, parseSkincareAnalyticsPage } from '../../../../../../server/skincare-analytics';

export const GET = (request: Request) => handle(request, principal =>
  getSkincareAnalytics(principal, parseSkincareAnalyticsPage(request)), { role: 'staff' });
