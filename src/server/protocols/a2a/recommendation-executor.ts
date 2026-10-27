import { z } from 'zod';
import { TaskState } from '@a2a-js/sdk';
import { TaskNotCancelableError } from '@a2a-js/sdk/errors';
import { AgentEvent, type AgentExecutor, type ExecutionEventBus, type RequestContext } from '@a2a-js/sdk/server';
import type { PersonalAgentResponse } from '../../../contracts';
import { AppError } from '../../errors';
import { rpc } from '../../db';
import { getCatalogWithStock, getCustomer } from '../../repositories/reads';
import { rankRecommendations } from '../../domain/recommendation-ranking';
import type { ExternalAgentPrincipal } from '../../policies/external-agent';

export const EXTERNAL_AGENT_CONTEXT_KEY = 'ambassadors.externalAgentPrincipal';

const requestSchema = z.object({
  customerId: z.string().min(1),
  budgetCents: z.number().int().positive(),
  preferredStyles: z.array(z.string().min(1)).max(20),
  intent: z.literal('recommend_and_prepare_cart'),
  customerApprovalRequired: z.literal(true),
}).strict();

function principalFromContext(context: RequestContext['context']): ExternalAgentPrincipal {
  const principal = context.state.get(EXTERNAL_AGENT_CONTEXT_KEY);
  if (!principal || typeof principal !== 'object' || !('customerId' in principal) || !('orgId' in principal)) {
    throw new AppError('UNAUTHORIZED', 'A valid customer delegation is required.');
  }
  return principal as ExternalAgentPrincipal;
}

function getRequest(requestContext: RequestContext) {
  const parts = requestContext.userMessage.parts;
  if (parts.length !== 1 || parts[0].content?.$case !== 'data') {
    throw new AppError('INVALID_INPUT', 'Send one structured recommendation request.');
  }
  const content = parts[0].content;
  if (content?.$case !== 'data') throw new AppError('INVALID_INPUT', 'Send one structured recommendation request.');
  if (parts[0].mediaType !== 'application/json') throw new AppError('INVALID_INPUT', 'Send the structured request as application/json.');
  const parsed = requestSchema.safeParse(content.value);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Recommendation request does not match the advertised skill.');
  return parsed.data;
}

function publishStatus(eventBus: ExecutionEventBus, taskId: string, contextId: string, state: TaskState): void {
  eventBus.publish(AgentEvent.statusUpdate({
    taskId,
    contextId,
    status: { state, message: undefined, timestamp: new Date().toISOString() },
    metadata: state === TaskState.TASK_STATE_COMPLETED ? { simulated: true, requiresCustomerApproval: true } : undefined,
  }));
}

export class RecommendationExecutor implements AgentExecutor {
  async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId } = requestContext;
    eventBus.publish(AgentEvent.task({
      id: taskId,
      contextId,
      status: { state: TaskState.TASK_STATE_SUBMITTED, message: undefined, timestamp: new Date().toISOString() },
      artifacts: [],
      history: [],
      metadata: { simulated: true, transportTaskDurability: 'active_in_process' },
    }));
    publishStatus(eventBus, taskId, contextId, TaskState.TASK_STATE_WORKING);

    const principal = principalFromContext(requestContext.context);
    const input = getRequest(requestContext);
    if (input.customerId !== principal.customerId) throw new AppError('UNAUTHORIZED', 'The request is outside the delegated customer scope.');

    const customer = await getCustomer(principal.customerId);
    if (!customer || !customer.consented) throw new AppError('UNAUTHORIZED', 'This demo customer profile is not available for agent recommendations.');
    if (input.budgetCents > customer.budgetCents) throw new AppError('UNAUTHORIZED', 'Requested budget exceeds the delegated customer limit.');
    if (new Set(input.preferredStyles).size !== input.preferredStyles.length
      || input.preferredStyles.some((style) => !customer.preferredStyles.includes(style))) {
      throw new AppError('UNAUTHORIZED', 'Requested preferences exceed the delegated customer profile.');
    }

    const inventory = await getCatalogWithStock();
    const inScopeCustomer = { ...customer, budgetCents: input.budgetCents, preferredStyles: input.preferredStyles };
    const available = inventory.filter(({ product, onlineQty, storeQty }) => (
      product.priceCents <= input.budgetCents && (onlineQty > 0 || storeQty > 0)
    ));
    const ranked = rankRecommendations(inScopeCustomer, available).recommendations;
    const productsById = new Map(inventory.map(({ product }) => [product.id, product]));
    const response: PersonalAgentResponse = {
      proposals: ranked.slice(0, 3).flatMap(({ productId, reason }) => {
        const product = productsById.get(productId);
        return product ? [{ productId, priceCents: product.priceCents, rationale: reason }] : [];
      }),
      requiresCustomerApproval: true,
      simulated: true,
    };
    const redactedRequest = {
      intent: input.intent,
      budgetCents: input.budgetCents,
      preferredStyles: input.preferredStyles,
    };

    await rpc<string>('ambassadors_record_a2a', {
      p_org: principal.orgId,
      p_customer: principal.customerId,
      p_principal: principal.actorId,
      p_task: taskId,
      p_request: redactedRequest,
      p_response: response,
    });

    eventBus.publish(AgentEvent.artifactUpdate({
      taskId,
      contextId,
      artifact: {
        artifactId: 'recommendation-proposals',
        name: 'Personalized product proposals',
        description: 'Simulated recommendations that require separate customer approval.',
        parts: [{
          content: { $case: 'data', value: response },
          mediaType: 'application/json',
          filename: '',
          metadata: undefined,
        }],
        metadata: { simulated: true, requiresCustomerApproval: true },
        extensions: [],
      },
      append: false,
      lastChunk: true,
      metadata: undefined,
    }));
    publishStatus(eventBus, taskId, contextId, TaskState.TASK_STATE_COMPLETED);
  }

  async cancelTask(_taskId: string, _eventBus: ExecutionEventBus): Promise<void> {
    throw new TaskNotCancelableError('Recommendation processing cannot be canceled safely while it is running.');
  }
}
