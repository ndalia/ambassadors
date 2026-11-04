import { handle } from '../../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../../server/runtime';
import { getPlaybookRollbackTargetsPage, parsePlaybookRollbackTargetsPage } from '../../../../../../../server/playbook-rollout';

export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  const { id } = await params;
  return getPlaybookRollbackTargetsPage(principal, id, parsePlaybookRollbackTargetsPage(request, id));
}, { role: 'staff' });
