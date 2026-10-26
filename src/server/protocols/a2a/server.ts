import { DefaultRequestHandler, InMemoryTaskStore, JsonRpcTransportHandler } from '@a2a-js/sdk/server';
import { buildAgentCard } from './agent-card';
import { RecommendationExecutor } from './recommendation-executor';

const servers = new Map<string, { requestHandler: DefaultRequestHandler; transport: JsonRpcTransportHandler }>();

export function getA2AServer(origin: string) {
  let server = servers.get(origin);
  if (!server) {
    const requestHandler = new DefaultRequestHandler(
      buildAgentCard(origin),
      new InMemoryTaskStore(),
      new RecommendationExecutor(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { validateInputModes: true },
    );
    server = { requestHandler, transport: new JsonRpcTransportHandler(requestHandler) };
    servers.set(origin, server);
  }
  return server;
}
