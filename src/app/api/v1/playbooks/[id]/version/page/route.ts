import { handle } from '../../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../../server/runtime';
import { getPlaybookVersionPage, parsePlaybookVersionPage } from '../../../../../../../server/playbook-rollout';

export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  const { id } = await params;
  return getPlaybookVersionPage(principal, id, parsePlaybookVersionPage(request, id));
}, { role: 'staff' });
