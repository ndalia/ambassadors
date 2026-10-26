import { z } from 'zod';
import { isSupabaseAuthMode } from '../../../../../../server/auth';
import { body, handle, AppError } from '../../../../../../server/http';
import { rpc } from '../../../../../../server/db';
import { idempotencyKey } from '../../../../../../server/validation';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(request, async principal => {
    if (!isSupabaseAuthMode()) throw new AppError('NOT_CONFIGURED', 'Persisted agent delegations require hosted authentication.');
    const { id } = z.object({ id: z.string().uuid() }).parse(await context.params);
    const input = await body(request, z.object({ idempotencyKey }).strict());
    return rpc<{ id: string; revoked: true }>('ambassadors_revoke_agent_delegation', {
      p_org: principal.orgId, p_actor: principal.actorId, p_id: id, p_key: input.idempotencyKey,
    });
  }, { role: 'customer', mutation: true });
}
