import { body, handle } from '../../../../../../server/http';
import { assertOperationalStaffRequest } from '../../../../../../server/runtime';
import { applyPlaybookRollout, playbookRolloutInput } from '../../../../../../server/playbook-rollout';

export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) => handle(request, async principal => {
  assertOperationalStaffRequest(request);
  const { id } = await params;
  return applyPlaybookRollout(principal, id, await body(request, playbookRolloutInput));
}, { role: 'manager', mutation: true });
