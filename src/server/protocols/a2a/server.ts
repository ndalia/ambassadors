import { DefaultRequestHandler, JsonRpcTransportHandler } from '@a2a-js/sdk/server';
import { buildAgentCard } from './agent-card';
import { RecommendationExecutor } from './recommendation-executor';
import { DurableA2ATaskStore } from './task-store';
import { CheckpointAwareRequestHandler } from './checkpoint-request-handler';

const servers = new Map<string, { requestHandler: CheckpointAwareRequestHandler; transport: JsonRpcTransportHandler }>();

export function getA2AServer(origin: string) {
  let server = servers.get(origin);
  if (!server) {
    const sdkHandler = new DefaultRequestHandler(
      buildAgentCard(origin),
      new DurableA2ATaskStore(),
      new RecommendationExecutor(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { validateInputModes: true, keepBusAliveStates: [] },
    );
    const requestHandler = new CheckpointAwareRequestHandler(sdkHandler);
    server = { requestHandler, transport: new JsonRpcTransportHandler(requestHandler) };
    servers.set(origin, server);
  }
  return server;
}
