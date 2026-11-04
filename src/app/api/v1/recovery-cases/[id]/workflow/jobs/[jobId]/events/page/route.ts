import { handle } from '../../../../../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../../../../../server/runtime';
import { getRecoveryWorkflowEventsPage, parseRecoveryWorkflowEventsPage } from '../../../../../../../../../../server/recovery-workflow';

export const GET = (request: Request, { params }: { params: Promise<{ id: string; jobId: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  const { id, jobId } = await params;
  return getRecoveryWorkflowEventsPage(principal, id, jobId, parseRecoveryWorkflowEventsPage(request, id, jobId));
}, { role: 'staff' });
