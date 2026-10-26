import type { Playbook } from '../../../../../../contracts';
import { ORG_ID, rpc } from '../../../../../../server/db';
import { body, handle, AppError } from '../../../../../../server/http';
import { approveInput } from '../../../../../../server/validation';
import { z } from 'zod';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(request, async principal => {
    const input = await body(request, approveInput);
    const playbookId = z.uuid().parse((await context.params).id);
    if (input.approverId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'Approver ID must match the authenticated persona.');
    return rpc<Playbook>('ambassadors_approve', { p_org: ORG_ID, p_actor: principal.actorId, p_playbook_id: playbookId, p_payload: input });
  }, { role: 'manager', mutation: true });
}
