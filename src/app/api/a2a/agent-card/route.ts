import { hostedPilotSelected } from '../../../../server/runtime';
import { AgentCard as AgentCardCodec } from '@a2a-js/sdk';
import { buildAgentCard, publicRequestOrigin } from '../../../../server/protocols/a2a/agent-card';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  if (hostedPilotSelected()) return Response.json({ ok: false, error: { code: 'NOT_CONFIGURED', message: 'External-agent transports are disabled in this invited hosted pilot.' } }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const card = AgentCardCodec.toJSON(buildAgentCard(publicRequestOrigin(request)));
  return Response.json(card, { headers: { 'Cache-Control': 'no-store' } });
}
