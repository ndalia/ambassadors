import { AgentCard as AgentCardCodec } from '@a2a-js/sdk';
import { buildAgentCard, publicRequestOrigin } from '../../../../server/protocols/a2a/agent-card';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  const card = AgentCardCodec.toJSON(buildAgentCard(publicRequestOrigin(request)));
  return Response.json(card, { headers: { 'Cache-Control': 'no-store' } });
}
