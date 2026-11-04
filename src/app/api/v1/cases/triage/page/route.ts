import { handle } from '../../../../../../server/http';
import { getCaseTriagePage, parseCaseTriagePage } from '../../../../../../server/case-triage';

export const GET = (request: Request) => handle(
  request,
  principal => getCaseTriagePage(principal, parseCaseTriagePage(request)),
  { role: 'staff' },
);
