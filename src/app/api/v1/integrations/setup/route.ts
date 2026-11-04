import { AppError, handle } from '../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../server/runtime';
import { getIntegrationSetup } from '../../../../../server/integrations/setup';

export const GET = (request: Request) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  if (new URL(request.url).search) throw new AppError('INVALID_INPUT', 'Integration setup accepts no query parameters.');
  return getIntegrationSetup(principal);
}, { role: 'staff' });
