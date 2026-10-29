import type { PersonalAgentResponse } from '../../contracts';
import type { Principal } from '../auth';
import { getCustomer, getCatalogWithStock } from '../repositories/reads';
import { rankRecommendations } from '../domain/recommendation-ranking';
import { AppError } from '../errors';
import { isDbConfigured, ORG_ID, rpc } from '../db';
import { applyPurchaseSignals, getCustomerRecommendationSnapshot } from './customer-context';
import { getRecommendationFeedback, recommendationFeedbackSignals } from './recommendation-feedback';
import { getMerchantOrderHistory, merchantHistoryRows } from '../integrations/zapier-order-events';

export type CustomerAgent = {
  id: string;
  customerId: string;
  status: 'active' | 'disabled';
  createdAt: string;
  brainRevision: number;
};

export type RecommendationMemoryKey = 'preferred_styles' | 'preferred_colors';

export type CustomerAgentMemory = {
  id: string;
  agentId: string;
  key: RecommendationMemoryKey;
  value: string[];
  revision: number;
  consentId: string;
  provenance: { kind: 'customer_confirmation'; actorId: string; receiptId: string };
  supersedesId?: string;
  createdAt: string;
};

export type CustomerAgentBrain = {
  agent: CustomerAgent;
  memoryConsentId: string | null;
  memoryConsentExpiresAt: string | null;
  memories: CustomerAgentMemory[];
};

export type CustomerAgentMemoryConsent = {
  id: string;
  agentId: string;
  purpose: 'recommendations';
  expiresAt: string;
  createdAt: string;
  brainRevision: number;
};

export type CustomerAgentMemoryReceipt = {
  id: string;
  agentId: string;
  key: RecommendationMemoryKey;
  value: string[];
  revision: number;
  consentId: string;
  provenance: { kind: 'customer_confirmation'; actorId: string; receiptId: string };
  supersedesId?: string;
  createdAt: string;
  brainRevision: number;
};

export type CustomerAgentMemoryRevocation = {
  id: string;
  agentId: string;
  purpose: 'recommendations';
  expiresAt: string;
  revokedAt: string;
  scrubbedMemoryCount: number;
  brainRevision: number;
};

export type CustomerAgentTaskReceipt = {
  id: string;
  taskId: string;
  kind: 'customer_agent_task';
  action: 'created' | 'checkpoint_advanced' | 'canceled' | 'invalidated';
  status: 'persisted';
  createdAt: string;
};

export type CustomerAgentTaskCheckpoint = {
  step: 'queued' | 'profile_loaded' | 'proposals_ready';
  brainRevision: number;
  memoryConsentId: string | null;
  proposals?: PersonalAgentResponse;
};

export type CustomerAgentTask = {
  id: string;
  agentId: string;
  customerId: string;
  kind: 'prepare_recommendations';
  state: 'queued' | 'running' | 'input_required' | 'canceled';
  version: number;
  brainRevision: number;
  memoryConsentId: string | null;
  checkpoint: CustomerAgentTaskCheckpoint | null;
  stale: boolean;
  receipt: CustomerAgentTaskReceipt;
  createdAt: string;
  updatedAt: string;
};

export type GrantMemoryConsentInput = {
  purpose: 'recommendations';
  expiresInSeconds: number;
  idempotencyKey: string;
};

export type SaveMemoryInput = {
  consentId: string;
  key: RecommendationMemoryKey;
  value: string[];
  supersedesId?: string;
  idempotencyKey: string;
};

export type CreateAgentTaskInput = {
  kind: 'prepare_recommendations';
  idempotencyKey: string;
};

export type AdvanceAgentTaskInput = {
  expectedVersion: number;
  idempotencyKey: string;
};

export type CancelAgentTaskInput = {
  expectedVersion: number;
  idempotencyKey: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireCustomer(principal: Principal): string {
  if (principal.orgId !== ORG_ID || principal.role !== 'customer'
    || !principal.customerId || principal.actorId !== principal.customerId) {
    throw new AppError('UNAUTHORIZED', 'A verified customer principal is required.');
  }
  if (!isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'Customer agent features require the demo database.');
  return principal.customerId;
}

function requireIdempotencyKey(value: string): void {
  if (typeof value !== 'string' || value.trim() !== value || value.length < 8 || value.length > 160) {
    throw new AppError('INVALID_INPUT', 'A valid idempotency key is required.');
  }
}

function requireUuid(value: string, label: string): void {
  if (!uuidPattern.test(value)) throw new AppError('INVALID_INPUT', `A valid ${label} is required.`);
}

async function requireConsentedCustomer(customerId: string) {
  const customer = await getCustomer(customerId);
  if (!customer || !customer.consented) {
    throw new AppError('UNAUTHORIZED', 'This demo customer profile is not available for agent access.');
  }
  return customer;
}

export async function bootstrap(principal: Principal, idempotencyKey: string): Promise<CustomerAgent> {
  const customerId = requireCustomer(principal);
  requireIdempotencyKey(idempotencyKey);
  await requireConsentedCustomer(customerId);
  return rpc<CustomerAgent>('ambassadors_bootstrap_customer_agent', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_key: idempotencyKey,
  });
}

export async function getBrain(principal: Principal): Promise<CustomerAgentBrain> {
  requireCustomer(principal);
  await requireConsentedCustomer(principal.customerId!);
  return rpc<CustomerAgentBrain>('ambassadors_get_customer_agent_brain', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
  });
}

export async function grantMemoryConsent(
  principal: Principal,
  input: GrantMemoryConsentInput,
): Promise<CustomerAgentMemoryConsent> {
  const customerId = requireCustomer(principal);
  requireIdempotencyKey(input.idempotencyKey);
  if (input.purpose !== 'recommendations' || !Number.isInteger(input.expiresInSeconds)
    || input.expiresInSeconds < 60 || input.expiresInSeconds > 2_592_000) {
    throw new AppError('INVALID_INPUT', 'Recommendation memory consent lasts between 60 seconds and 30 days.');
  }
  await requireConsentedCustomer(customerId);
  return rpc<CustomerAgentMemoryConsent>('ambassadors_grant_memory_consent', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_payload: input,
  });
}

export async function revokeMemoryConsent(
  principal: Principal,
  consentId: string,
  idempotencyKey: string,
): Promise<CustomerAgentMemoryRevocation> {
  requireCustomer(principal);
  requireUuid(consentId, 'memory consent id');
  requireIdempotencyKey(idempotencyKey);
  return rpc<CustomerAgentMemoryRevocation>('ambassadors_revoke_memory_consent', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_consent_id: consentId,
    p_key: idempotencyKey,
  });
}

export async function saveMemory(
  principal: Principal,
  input: SaveMemoryInput,
): Promise<CustomerAgentMemoryReceipt> {
  const customerId = requireCustomer(principal);
  requireUuid(input.consentId, 'memory consent id');
  requireIdempotencyKey(input.idempotencyKey);
  if (!['preferred_styles', 'preferred_colors'].includes(input.key)
    || !Array.isArray(input.value) || input.value.length > 8
    || input.value.some((value) => typeof value !== 'string' || !value || value.trim() !== value || value.length > 32)
    || new Set(input.value.map((value) => value.toLowerCase())).size !== input.value.length
    || (input.supersedesId !== undefined && !uuidPattern.test(input.supersedesId))) {
    throw new AppError('INVALID_INPUT', 'Preference memories must be short, unique catalog values.');
  }
  await requireConsentedCustomer(customerId);
  return rpc<CustomerAgentMemoryReceipt>('ambassadors_save_agent_memory', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_payload: input,
  });
}

export async function createTask(
  principal: Principal,
  input: CreateAgentTaskInput,
): Promise<CustomerAgentTask> {
  const customerId = requireCustomer(principal);
  requireIdempotencyKey(input.idempotencyKey);
  if (input.kind !== 'prepare_recommendations') throw new AppError('INVALID_INPUT', 'Unsupported customer agent task.');
  await requireConsentedCustomer(customerId);
  return rpc<CustomerAgentTask>('ambassadors_create_agent_task', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_payload: input,
  });
}

export async function getTask(principal: Principal, taskId: string): Promise<CustomerAgentTask> {
  requireCustomer(principal);
  requireUuid(taskId, 'task id');
  await requireConsentedCustomer(principal.customerId!);
  return rpc<CustomerAgentTask>('ambassadors_get_agent_task', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_task_id: taskId,
  });
}

export async function advanceTask(
  principal: Principal,
  taskId: string,
  input: AdvanceAgentTaskInput,
): Promise<CustomerAgentTask> {
  const customerId = requireCustomer(principal);
  requireUuid(taskId, 'task id');
  requireIdempotencyKey(input.idempotencyKey);
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new AppError('INVALID_INPUT', 'A valid task version is required.');
  }
  const customer = await requireConsentedCustomer(customerId);
  const [task, brain] = await Promise.all([getTask(principal, taskId), getBrain(principal)]);

  const checkpointBase = { brainRevision: brain.agent.brainRevision, memoryConsentId: brain.memoryConsentId };
  let state: 'running' | 'input_required';
  let checkpoint: CustomerAgentTaskCheckpoint;
  const snapshotIsCurrent = !task.stale && task.brainRevision === brain.agent.brainRevision
    && task.memoryConsentId === brain.memoryConsentId;

  if (task.state === 'queued' || task.state === 'canceled') {
    // Let the persisted mutation receipt resolve an exact replay before the SQL function applies CAS.
    state = 'running';
    checkpoint = { step: 'profile_loaded', ...checkpointBase };
  } else if (task.state === 'running' && snapshotIsCurrent && task.checkpoint?.step === 'profile_loaded') {
    state = 'input_required';
    checkpoint = await proposalsCheckpoint(principal, customer, brain, checkpointBase);
  } else if (task.state === 'running' || task.state === 'input_required') {
    state = 'input_required';
    checkpoint = await proposalsCheckpoint(principal, customer, brain, checkpointBase);
  } else {
    throw new AppError('CONFLICT', 'The recommendation task cannot advance from its current state.');
  }

  return rpc<CustomerAgentTask>('ambassadors_advance_agent_task', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_task_id: taskId,
    p_payload: {
      expectedVersion: input.expectedVersion,
      brainRevision: brain.agent.brainRevision,
      memoryConsentId: brain.memoryConsentId,
      state,
      checkpoint,
      idempotencyKey: input.idempotencyKey,
    },
  });
}

export async function cancelTask(
  principal: Principal,
  taskId: string,
  input: CancelAgentTaskInput,
): Promise<CustomerAgentTask> {
  requireCustomer(principal);
  requireUuid(taskId, 'task id');
  requireIdempotencyKey(input.idempotencyKey);
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new AppError('INVALID_INPUT', 'A valid task version is required.');
  }
  await requireConsentedCustomer(principal.customerId!);
  return rpc<CustomerAgentTask>('ambassadors_cancel_agent_task', {
    p_org: ORG_ID,
    p_actor: principal.actorId,
    p_task_id: taskId,
    p_payload: input,
  });
}

async function proposalsCheckpoint(
  principal: Principal,
  customer: NonNullable<Awaited<ReturnType<typeof getCustomer>>>,
  brain: CustomerAgentBrain,
  base: Pick<CustomerAgentTaskCheckpoint, 'brainRevision' | 'memoryConsentId'>,
): Promise<CustomerAgentTaskCheckpoint> {
  const styles = brain.memories.find((memory) => memory.key === 'preferred_styles')?.value;
  const colors = brain.memories.find((memory) => memory.key === 'preferred_colors')?.value;
  const scopedCustomer = {
    ...customer,
    ...(styles ? { preferredStyles: styles } : {}),
    ...(colors ? { preferredColors: colors } : {}),
  };
  const contextEnabled = process.env.AMBASSADORS_CONTEXT_LAYER_ENABLED === 'true'
    && process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true';
  const snapshot = contextEnabled ? await getCustomerRecommendationSnapshot(principal, customer.id) : null;
  const allInventory = snapshot?.inventory ?? await getCatalogWithStock();
  const feedback = snapshot?.feedback ?? (process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'
    ? recommendationFeedbackSignals(await getRecommendationFeedback(principal, customer.id), allInventory) : []);
  const history = snapshot?.context.purchaseHistory ?? (process.env.AMBASSADORS_AUTH_MODE === 'local' && process.env.AMBASSADORS_LOCAL_DEMO === 'true'
    ? merchantHistoryRows(await getMerchantOrderHistory(principal, customer.id)) : []);
  const signals = applyPurchaseSignals(scopedCustomer, history, allInventory);
  const inventory = signals.inventory.filter(({ product, onlineQty, storeQty }) =>
    product.priceCents <= customer.budgetCents && (onlineQty > 0 || storeQty > 0));
  const { recommendations } = rankRecommendations(signals.customer, inventory, feedback, signals.styleSources);
  const prices = new Map(inventory.map(({ product }) => [product.id, product.priceCents]));
  return {
    step: 'proposals_ready',
    ...base,
    proposals: {
      proposals: recommendations.map(({ productId, reason }) => {
        const characters = Array.from(reason);
        return { productId, priceCents: prices.get(productId)!,
          // Canonical task checkpoints allow at most 500 characters per rationale.
          rationale: characters.length > 500 ? characters.slice(0, 499).join('') + '…' : reason };
      }),
      requiresCustomerApproval: true,
      simulated: true,
    },
  };
}
