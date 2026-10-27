import { DefaultRequestHandler, JsonRpcTransportHandler } from '@a2a-js/sdk/server';
import { buildAgentCard } from './agent-card';
import { RecommendationExecutor } from './recommendation-executor';
import { DurableA2ATaskStore } from './task-store';

const servers = new Map<string, { requestHandler: DefaultRequestHandler; transport: JsonRpcTransportHandler }>();

export function getA2AServer(origin: string) {
  let server = servers.get(origin);
  if (!server) {
    const requestHandler = new DefaultRequestHandler(
      buildAgentCard(origin),
      new DurableA2ATaskStore(),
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
