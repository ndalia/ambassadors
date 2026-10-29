import { body, handle, AppError } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { listRecoveryCases, reportRecoveryCase, recoveryReportInput } from '../../../../server/agents/recovery-offers';
import { id } from '../../../../server/validation';
export const GET = (request: Request) => handle(request, principal => {
  assertLocalOutreachRequest(request);
  const query = new URL(request.url).searchParams;
  if (query.size > 1 || (query.size === 1 && query.getAll('customerId').length !== 1)) throw new AppError('INVALID_INPUT', 'Use one optional customer filter.');
  return listRecoveryCases(principal, query.has('customerId') ? id.parse(query.get('customerId')) : undefined);
}, { role: 'staff' });
export const POST = (request: Request) => handle(request, async principal => {
  assertLocalOutreachRequest(request);
  return reportRecoveryCase(principal, await body(request, recoveryReportInput));
}, { role: 'operator', mutation: true });
