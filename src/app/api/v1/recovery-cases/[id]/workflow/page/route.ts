import { handle } from '../../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../../server/runtime';
import { getRecoveryWorkflowPage, parseRecoveryWorkflowPage } from '../../../../../../../server/recovery-workflow';

export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  const { id } = await params;
  return getRecoveryWorkflowPage(principal, id, parseRecoveryWorkflowPage(request, id));
}, { role: 'staff' });
