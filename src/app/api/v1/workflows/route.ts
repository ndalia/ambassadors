import { handle } from '../../../../server/http';
import { assertLocalOutreachRequest } from '../../../../server/notifications/local-outreach-http';
import { getWorkflowWorkspace } from '../../../../server/workflows';
export const GET = (request: Request) => handle(request, async () => {
  assertLocalOutreachRequest(request);
  return getWorkflowWorkspace();
}, { role: 'staff' });
