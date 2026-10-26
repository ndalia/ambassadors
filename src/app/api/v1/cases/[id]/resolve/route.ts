import type { HumanCase } from '../../../../../../contracts';
import { ORG_ID, rpc } from '../../../../../../server/db';
import { body, handle, AppError } from '../../../../../../server/http';
import { resolveInput } from '../../../../../../server/validation';
import { z } from 'zod';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(request, async principal => {
    const input = await body(request, resolveInput);
    const caseId = z.uuid().parse((await context.params).id);
    if (input.operatorId !== principal.actorId) throw new AppError('UNAUTHORIZED', 'Operator ID must match the authenticated persona.');
    return rpc<HumanCase>('ambassadors_resolve', { p_org: ORG_ID, p_actor: principal.actorId, p_case_id: caseId, p_payload: input });
  }, { role: 'operator', mutation: true });
}
