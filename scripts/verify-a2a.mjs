import { randomUUID } from 'node:crypto';
import { Role, TaskState } from '@a2a-js/sdk';
import { ClientFactory, DefaultAgentCardResolver, JsonRpcTransportFactory } from '@a2a-js/sdk/client';

const baseUrl = (process.env.AMBASSADORS_DEMO_URL || 'http://127.0.0.1:3008').replace(/\/$/, '');
const token = process.env.AMBASSADORS_AGENT_TOKEN;
const customerId = process.env.AMBASSADORS_AGENT_CUSTOMER_ID;
const budgetCents = 15_000;
const timeoutMs = 10_000;

function requireConfiguration() {
  if (!token || token.length < 32) throw new Error('Set a valid AMBASSADORS_AGENT_TOKEN before running verification.');
  if (customerId !== 'maya') throw new Error('Set AMBASSADORS_AGENT_CUSTOMER_ID=maya for this verification scenario.');
}

function createFetch(bearer, observeResponse) {
  return async (input, init = {}) => {
    const headers = new Headers(init.headers);
    if (bearer) headers.set('Authorization', `Bearer ${bearer}`);
    const response = await fetch(input, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
    observeResponse?.(response.status);
    return response;
  };
}

function createClient(bearer, observeResponse) {
  const fetchImpl = createFetch(bearer, observeResponse);
  const cardResolver = new DefaultAgentCardResolver({ fetchImpl });
  const factory = new ClientFactory({
    cardResolver,
    transports: [new JsonRpcTransportFactory({ fetchImpl })],
  });
  return factory.createFromUrl(baseUrl);
}

function sendRequest(requestCustomerId = customerId) {
  return {
    tenant: 'northline',
    message: {
      messageId: randomUUID(),
      contextId: '',
      taskId: '',
      role: Role.ROLE_USER,
      parts: [{
        content: {
          $case: 'data',
          value: {
            customerId: requestCustomerId,
            budgetCents,
            preferredStyles: ['wide-leg'],
            intent: 'recommend_and_prepare_cart',
            customerApprovalRequired: true,
          },
        },
        mediaType: 'application/json',
        filename: '',
        metadata: undefined,
      }],
      metadata: undefined,
      extensions: [],
      referenceTaskIds: [],
    },
    configuration: undefined,
    metadata: undefined,
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  requireConfiguration();

  const cardResponse = await fetch(new URL('/.well-known/agent-card.json', baseUrl), {
    signal: AbortSignal.timeout(timeoutMs),
  });
  assert(cardResponse.ok, `Agent Card returned HTTP ${cardResponse.status}.`);
  const wireCard = await cardResponse.json();
  assert(!JSON.stringify(wireCard).includes('"$case"'), 'Agent Card wire JSON contains SDK-internal oneof fields.');
  const cardInterface = wireCard.supportedInterfaces?.find((item) => item.protocolBinding === 'JSONRPC');
  assert(cardInterface?.protocolVersion === '1.0', 'Agent Card does not advertise A2A protocol version 1.0.');
  assert(wireCard.skills?.some((skill) => skill.id === 'recommend_and_prepare_cart'), 'Agent Card is missing recommend_and_prepare_cart.');

  const client = await createClient(token);
  const result = await client.sendMessage(sendRequest());
  assert('status' in result && result.status?.state === TaskState.TASK_STATE_COMPLETED, 'Recommendation task did not complete.');
  const task = result;
  const artifact = task.artifacts?.find((item) => item.artifactId === 'recommendation-proposals');
  const content = artifact?.parts?.[0]?.content;
  assert(content?.$case === 'data', 'Recommendation artifact did not contain structured data.');
  const response = content.value;
  assert(response.requiresCustomerApproval === true && response.simulated === true, 'Recommendation response is missing simulation or approval gates.');
  assert(Array.isArray(response.proposals) && response.proposals.length > 0, 'No recommendation proposals were returned.');
  assert(Array.isArray(response.proposals) && response.proposals.every((proposal) => proposal.priceCents <= budgetCents), 'A proposal exceeds the delegated budget.');

  const storedTask = await client.getTask({ tenant: 'northline', id: task.id }, { signal: AbortSignal.timeout(timeoutMs) });
  assert(storedTask.status?.state === TaskState.TASK_STATE_COMPLETED, 'GetTask did not return the completed task.');

  const unauthenticatedStatuses = [];
  const unauthenticatedClient = await createClient(undefined, (status) => unauthenticatedStatuses.push(status));
  let unauthenticatedRejected = false;
  try {
    await unauthenticatedClient.sendMessage(sendRequest(), { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    unauthenticatedRejected = true;
  }
  assert(unauthenticatedRejected && unauthenticatedStatuses.some((status) => status === 401 || status === 403), 'An unauthenticated A2A request was not refused with an authorization status.');

  const spoofed = await client.sendMessage(sendRequest('other-customer'), { signal: AbortSignal.timeout(timeoutMs) });
  assert('status' in spoofed && spoofed.status?.state === TaskState.TASK_STATE_FAILED, 'A spoofed customer request was not refused.');

  let streamingVerified = false;
  let streamingTaskId;
  if (wireCard.capabilities?.streaming === true) {
    const events = [];
    for await (const event of client.sendMessageStream(sendRequest(), { signal: AbortSignal.timeout(timeoutMs) })) {
      events.push(event);
      if (event.payload?.$case === 'task') streamingTaskId = event.payload.value.id;
      if (event.payload?.$case === 'statusUpdate') streamingTaskId = event.payload.value.taskId;
    }
    streamingVerified = events.some((event) => (
      event.payload?.$case === 'statusUpdate'
      && event.payload.value.status?.state === TaskState.TASK_STATE_COMPLETED
    ) || (
      event.payload?.$case === 'task'
      && event.payload.value.status?.state === TaskState.TASK_STATE_COMPLETED
    ));
    assert(streamingVerified, 'The advertised streaming transport did not reach a completed task state.');
  }

  console.log(JSON.stringify({
    ok: true,
    protocolVersion: cardInterface.protocolVersion,
    skillId: 'recommend_and_prepare_cart',
    taskId: task.id,
    ...(streamingTaskId ? { streamingTaskId } : {}),
    proposalIds: response.proposals.map((proposal) => proposal.productId),
    checks: {
      taskRetrieval: true,
      approvalRequired: true,
      simulated: true,
      noAuthenticationRejected: unauthenticatedRejected,
      spoofedCustomerRejected: true,
      streaming: streamingVerified,
    },
  }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'A2A verification failed.' }));
  process.exitCode = 1;
});
