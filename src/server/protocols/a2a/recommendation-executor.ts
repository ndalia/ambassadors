import { TaskState, type Task } from '@a2a-js/sdk';
import { TaskNotCancelableError } from '@a2a-js/sdk/errors';
import { AgentEvent, type AgentExecutor, type ExecutionEventBus, type RequestContext } from '@a2a-js/sdk/server';
import { z } from 'zod';
import { AppError } from '../../errors';
import { isSupabaseAuthMode } from '../../auth';
import type { Customer, CustomerContextView, PersonalAgentRequest, PersonalAgentResponse } from '../../../contracts';
import { getCatalogWithStock, getCustomer } from '../../repositories/reads';
import { getExternalAgentRecommendationFeedback, recommendationFeedbackSignals } from '../../agents/recommendation-feedback';
import { getCustomerRecommendationSnapshot } from '../../agents/customer-context';
import { rankPurchaseRecommendations } from '../../agents/recommendation-personalization';
import { rankRecommendations } from '../../domain/recommendation-ranking';
import { getA2ADelegationId, type ExternalAgentPrincipal } from '../../policies/external-agent';
import { advanceA2ACheckpoint, assertA2ACheckpointAuthority } from './checkpoint-service';
import { A2A_CHECKPOINT_CONTEXT_KEY, CHECKPOINT_EXTENSION_URI, type A2ACheckpointClaim } from './checkpoint-context';
import { taskFromSnapshot } from './task-snapshot';

export const EXTERNAL_AGENT_CONTEXT_KEY = 'ambassadors.externalAgentPrincipal';

const requestSchema = z.object({
  customerId: z.string().min(1),
  budgetCents: z.number().int().positive().safe(),
  preferredStyles: z.array(z.string().min(1).max(100)).max(20),
  intent: z.literal('recommend_and_prepare_cart'),
  customerApprovalRequired: z.literal(true),
}).strict();

export function parseRecommendationRequest(value: unknown): PersonalAgentRequest {
  const parsed = requestSchema.safeParse(value);
  if (!parsed.success) throw new AppError('INVALID_INPUT', 'Recommendation request does not match the advertised skill.');
  return parsed.data;
}

export function principalFromContext(context: { state: Map<string, unknown> }): ExternalAgentPrincipal {
  const principal = context.state.get(EXTERNAL_AGENT_CONTEXT_KEY);
  if (!principal || typeof principal !== 'object' || !('customerId' in principal) || !('orgId' in principal)) {
    throw new AppError('UNAUTHORIZED', 'A valid customer delegation is required.');
  }
  return principal as ExternalAgentPrincipal;
}

export function assertRecommendationAuthorized(
  input: PersonalAgentRequest,
  principal: ExternalAgentPrincipal,
  customer: Customer | null,
): asserts customer is Customer {
  if (!customer || customer.id !== principal.customerId || input.customerId !== principal.customerId || !customer.consented) {
    throw new AppError('UNAUTHORIZED', 'This demo customer profile is not available for agent recommendations.');
  }
  if (input.budgetCents > customer.budgetCents) {
    throw new AppError('UNAUTHORIZED', 'Requested budget exceeds the delegated customer limit.');
  }
  if (new Set(input.preferredStyles).size !== input.preferredStyles.length
    || input.preferredStyles.some((style) => !customer.preferredStyles.includes(style))) {
    throw new AppError('UNAUTHORIZED', 'Requested preferences exceed the delegated customer profile.');
  }
}

function getRequest(requestContext: RequestContext): PersonalAgentRequest {
  const parts = requestContext.userMessage.parts;
  if (parts.length !== 1 || parts[0].content?.$case !== 'data') {
    throw new AppError('INVALID_INPUT', 'Send one structured recommendation request.');
  }
  if (parts[0].mediaType !== 'application/json') {
    throw new AppError('INVALID_INPUT', 'Send the structured request as application/json.');
  }
  return parseRecommendationRequest(parts[0].content.value);
}

function taskForExecution(task: Task, state: TaskState): Task {
  const snapshot = taskFromSnapshot(task);
  if (!snapshot) throw new AppError('INTERNAL_ERROR', 'The A2A task snapshot is invalid.');
  const checkpointMetadata = snapshot.metadata?.[CHECKPOINT_EXTENSION_URI];
  let metadata = snapshot.metadata;
  if (checkpointMetadata && typeof checkpointMetadata === 'object' && !Array.isArray(checkpointMetadata)) {
    const progress = { ...(checkpointMetadata as Record<string, unknown>) };
    delete progress.checkpoint;
    metadata = { ...snapshot.metadata, [CHECKPOINT_EXTENSION_URI]: progress };
  }
  return {
    ...snapshot,
    status: { state, timestamp: new Date().toISOString(), message: undefined },
    metadata,
  };
}

function publishTask(eventBus: ExecutionEventBus, task: Task): void {
  eventBus.publish(AgentEvent.task(task));
}

function publishStatus(eventBus: ExecutionEventBus, task: Task): void {
  if (!task.status) throw new AppError('INTERNAL_ERROR', 'The A2A task status is missing.');
  eventBus.publish(AgentEvent.statusUpdate({
    taskId: task.id,
    contextId: task.contextId,
    status: { ...task.status, message: undefined },
    metadata: task.metadata,
  }));
}

function buildProposals(customer: Customer, input: PersonalAgentRequest, inventory: Awaited<ReturnType<typeof getCatalogWithStock>>, feedback: ReturnType<typeof recommendationFeedbackSignals>, local: boolean, history?: CustomerContextView['purchaseHistory']): PersonalAgentResponse {
  const inScopeCustomer = { ...customer, budgetCents: input.budgetCents, preferredStyles: input.preferredStyles };
  const available = inventory.filter(({ product, onlineQty, storeQty }) => (
    product.priceCents <= input.budgetCents && (onlineQty > 0 || storeQty > 0)
  ));
  const ranked = local && customer.beauty && history !== undefined
    ? rankPurchaseRecommendations(inScopeCustomer, history, inventory, feedback).recommendations
    : rankRecommendations(inScopeCustomer, available, feedback).recommendations;
  const productsById = new Map(inventory.map(({ product }) => [product.id, product]));
  return {
    proposals: ranked.slice(0, 3).flatMap(({ productId, reason }) => {
      const product = productsById.get(productId);
      return product ? [{ productId, priceCents: product.priceCents, rationale: local ? 'This item fits your approved budget and is currently available. Separate customer approval is required.' : reason }] : [];
    }),
    requiresCustomerApproval: true,
    simulated: true,
  };
}

export class RecommendationExecutor implements AgentExecutor {
  async execute(requestContext: RequestContext, eventBus: ExecutionEventBus): Promise<void> {
    const principal = principalFromContext(requestContext.context);
    const claim = requestContext.context.state.get(A2A_CHECKPOINT_CONTEXT_KEY) as A2ACheckpointClaim | undefined;
    if (!claim) throw new AppError('INTERNAL_ERROR', 'The A2A execution lease is missing.');

    let activeClaim = claim;
    const initialState = activeClaim.mode === 'sync' && activeClaim.checkpointStep === 'queued' && activeClaim.leaseFence === 1
      ? TaskState.TASK_STATE_SUBMITTED
      : TaskState.TASK_STATE_WORKING;
    await assertA2ACheckpointAuthority(principal, activeClaim);
    publishTask(eventBus, taskForExecution(activeClaim.task, initialState));

    try {
      const input = getRequest(requestContext);
      const customer = await getCustomer(principal.customerId);
      assertRecommendationAuthorized(input, principal, customer);

      if (activeClaim.checkpointStep === 'queued') {
        activeClaim = await advanceA2ACheckpoint(principal, activeClaim, 'profile_loaded');
        if (activeClaim.mode === 'checkpointed') {
          publishStatus(eventBus, activeClaim.task);
          return;
        }
        publishStatus(eventBus, activeClaim.task);
      }

      await assertA2ACheckpointAuthority(principal, activeClaim);
      const freshCustomer = await getCustomer(principal.customerId);
      assertRecommendationAuthorized(input, principal, freshCustomer);
      let inventory = await getCatalogWithStock();
      const local = !isSupabaseAuthMode();
      let feedback = local ? recommendationFeedbackSignals(await getExternalAgentRecommendationFeedback(principal), inventory) : [];
      let scopedCustomer = freshCustomer;
      let history: CustomerContextView['purchaseHistory'] | undefined;
      if (local && freshCustomer.beauty) {
        // Read-only scope adaptation; the checkpoint authority is checked on both sides.
        const snapshot = await getCustomerRecommendationSnapshot({ actorId: principal.customerId, customerId: principal.customerId,
          role: 'customer', orgId: principal.orgId, expiresAt: Date.now() }, principal.customerId);
        scopedCustomer = snapshot.context.customer;
        assertRecommendationAuthorized(input, principal, scopedCustomer);
        inventory = snapshot.inventory; feedback = snapshot.feedback; history = snapshot.context.purchaseHistory;
      }
      await assertA2ACheckpointAuthority(principal, activeClaim);
      const response = buildProposals(scopedCustomer, input, inventory, feedback, local, history);
      const completed = await advanceA2ACheckpoint(principal, activeClaim, 'proposals_ready', response);
      eventBus.publish(AgentEvent.artifactUpdate({
        taskId: completed.task.id,
        contextId: completed.task.contextId,
        artifact: {
          artifactId: 'recommendation-proposals',
          name: 'Personalized product proposals',
          description: 'Simulated recommendations that require separate customer approval.',
          parts: [{ content: { $case: 'data', value: response }, mediaType: 'application/json', filename: '', metadata: undefined }],
          metadata: { simulated: true, requiresCustomerApproval: true },
          extensions: [],
        },
        append: false,
        lastChunk: true,
        metadata: undefined,
      }));
      publishStatus(eventBus, completed.task);
    } catch (error) {
      if (error instanceof AppError && error.code === 'UNAUTHORIZED' && getA2ADelegationId(principal)) throw error;
      try {
        const failed = await advanceA2ACheckpoint(principal, activeClaim, 'failed');
        publishStatus(eventBus, failed.task);
      } catch (failure) {
        if (failure instanceof AppError && failure.code === 'UNAUTHORIZED' && getA2ADelegationId(principal)) throw failure;
        throw new AppError('INTERNAL_ERROR', 'The A2A request could not be completed.');
      }
    }
  }

  async cancelTask(_taskId: string, _eventBus: ExecutionEventBus): Promise<void> {
    throw new TaskNotCancelableError('Use the durable A2A task cancellation endpoint.');
  }
}
