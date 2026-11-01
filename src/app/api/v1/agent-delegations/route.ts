import { z } from 'zod';
import { isSupabaseAuthMode } from '../../../../server/auth';
import { body, handle, AppError } from '../../../../server/http';
import { rpc } from '../../../../server/db';
import { hostedPilotSelected } from '../../../../server/runtime';
import { idempotencyKey } from '../../../../server/validation';

const inputSchema = z.object({ allowPurchases: z.boolean().default(false), expiresInSeconds: z.number().int().min(60).max(3600), idempotencyKey }).strict();

export async function POST(request: Request) {
  return handle(request, async principal => {
    if (!isSupabaseAuthMode()) throw new AppError('NOT_CONFIGURED', 'Persisted agent delegations require hosted authentication.');
    if (hostedPilotSelected()) throw new AppError('NOT_CONFIGURED', 'External-agent delegations are disabled in this invited hosted pilot.');
    const input = await body(request, inputSchema);
    return rpc<{ id: string; customerId: string; allowPurchases: boolean; expiresAt: string; token: string }>(
      'ambassadors_issue_agent_delegation', { p_org: principal.orgId, p_actor: principal.actorId, p_payload: input },
    );
  }, { role: 'customer', mutation: true });
}
