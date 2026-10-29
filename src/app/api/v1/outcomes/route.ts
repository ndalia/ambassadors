import { handle, AppError } from '../../../../server/http';
import { resolvePrincipal } from '../../../../server/auth';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { getRelationshipOutcomes } from '../../../../server/agents/relationship-outcomes';
export const GET = (request:Request) => handle(request,async principal=>{
  assertLocalOutreachRequest(request);
  if (new URL(request.url).searchParams.size) throw new AppError('INVALID_INPUT','This workspace outcomes endpoint accepts no query parameters.');
  // Staff authorization still applies when storage is unavailable; this endpoint has no seeded fallback.
  return getRelationshipOutcomes(principal??await resolvePrincipal(request));
},{role:'staff'});
