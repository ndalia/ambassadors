import { TaskState, type Task } from '@a2a-js/sdk';
import { z } from 'zod';
import type { Customer, PersonalAgentResponse } from '../../contracts';
import type { Principal } from '../auth';
import { AppError } from '../errors';
import { localMemoryProjectionSchema, type LocalMemoryProjection } from './local-memory-projection';
import { rankRecommendations } from '../domain/recommendation-ranking';
import type { ExternalAgentPrincipal } from '../policies/external-agent';
import type { ProductStock } from '../repositories/reads';
import { createTrustedQueueAdapter } from '../protocols/a2a/trusted-queue-adapter';
import { createA2AWorker, WorkerGuardError, type BoundWorkerWork } from '../protocols/a2a/worker-orchestrator';
import { taskFromSnapshot } from '../protocols/a2a/task-snapshot';
import { assertRecommendationAuthorized } from '../protocols/a2a/recommendation-executor';

export type { LocalMemoryProjection } from './local-memory-projection';

const id = z.string().uuid();
const customer = z.enum(['maya', 'jordan', 'priya']);
const date = z.string().refine(value => Number.isFinite(Date.parse(value)));
const preferences = z.array(z.string().min(1).max(32)).max(20);
const limitsSchema = z.object({ dueAtMs: z.number().int().nonnegative().safe(), deadlineAtMs: z.number().int().nonnegative().safe() }).strict().refine(value => value.dueAtMs < value.deadlineAtMs);
const inputSchema = z.object({ budgetCents: z.number().int().positive().max(99_999_999), preferredStyles: preferences }).strict();
const referenceSchema = z.object({
  principal: z.object({ actorId: z.literal('personal_agent_demo'), orgId: z.literal('northline'), customerId: customer,
    delegationId: id, allowPurchases: z.literal(false) }).strict(),
  taskId: z.string().min(1).max(200), messageIdHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const operationSchema = z.object({
  customerAgentId: id, orgId: z.literal('northline'), customerId: customer, taskId: z.string(), messageIdHash: z.string(),
  delegationId: id, mode: z.literal('sync'), version: z.number().int().nonnegative().safe(), leaseFence: z.number().int().positive().safe(),
  checkpointStep: z.enum(['queued', 'profile_loaded', 'proposals_ready', 'failed', 'canceled', 'scrubbed']),
  input: inputSchema.nullable(), snapshot: z.unknown(),
  grant: z.object({ id, orgId: z.literal('northline'), customerId: customer, allowPurchases: z.literal(false),
    issuerEnabled: z.literal(true), expiresAt: date, revokedAt: z.null() }).strict(),
}).strict();
const brainSchema = z.object({
  agent: z.object({ id, customerId: customer, status: z.literal('active'), createdAt: date,
    brainRevision: z.number().int().nonnegative().safe() }).strict(),
  memoryConsentId: id, memoryConsentExpiresAt: date,
  memories: z.array(z.object({ id, agentId: id, key: z.enum(['preferred_styles', 'preferred_colors']),
    value: z.array(z.string().min(1).max(32)).max(8), revision: z.number().int().positive().safe(), consentId: id,
    provenance: z.object({ kind: z.literal('customer_confirmation'), actorId: customer, receiptId: id }).strict(),
    supersedesId: id.nullish(), createdAt: date }).strict()).max(2),
}).strict();

type Reference = z.infer<typeof referenceSchema>;
type Operation = z.infer<typeof operationSchema>;
type Brain = z.infer<typeof brainSchema>;
export type LocalMemoryOperation = { principal: ExternalAgentPrincipal & { delegationId: string }; taskId: string; messageIdHash: string };
export type LocalMemoryQueueBackend = {
  /** Trusted server adapters only. No default provider transport or credential is selected. */
  resolveOwner(request: Request): Promise<Principal>;
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
  loadOperation(reference: LocalMemoryOperation): Promise<unknown>;
  loadCustomer(customerId: string): Promise<Customer | null>;
  loadCatalog(): Promise<ProductStock[]>;
};

function requireValue(value: unknown, code = 'UNAUTHORIZED'): asserts value {
  if (!value) throw new AppError(code, 'The current customer recommendation context is unavailable.');
}
function referenceFromWork(work: BoundWorkerWork): Reference {
  return referenceSchema.parse({ principal: work.principal, taskId: work.claim.task.id, messageIdHash: work.claim.messageIdHash });
}

/** Manual LOCAL test composition. No route, scheduler, credential issuance or default network adapter. */
export function createLocalMemoryQueueFlow(options: { enabled?: boolean; now: () => number; backend: LocalMemoryQueueBackend }) {
  if (process.env.NODE_ENV !== 'test' || options.enabled !== true) return null;
  const { backend } = options;
  const now = () => { const value = options.now(); requireValue(Number.isSafeInteger(value) && value >= 0, 'INVALID_INPUT'); return value; };
  const adapter = createTrustedQueueAdapter({ enabled: true, transport: backend.rpc })!;
  async function owner(request: Request, reference?: Reference) {
    const value = await backend.resolveOwner(request);
    requireValue(value.role === 'customer' && value.orgId === 'northline' && value.actorId === value.customerId
      && customer.safeParse(value.customerId).success && Number.isSafeInteger(value.expiresAt) && value.expiresAt > now());
    if (reference) requireValue(value.customerId === reference.principal.customerId && value.orgId === reference.principal.orgId);
    return value;
  }
  async function assertBound(reference: Reference) {
    await backend.rpc('ambassadors_a2a_check_with_delegation', {
      p_org: reference.principal.orgId, p_customer: reference.principal.customerId, p_principal: reference.principal.actorId,
      p_delegation_id: reference.principal.delegationId, p_message_id_hash: reference.messageIdHash, p_task_id: reference.taskId,
    });
  }
  async function operation(reference: Reference): Promise<{ row: Operation; task: Task }> {
    const parsed = operationSchema.safeParse(await backend.loadOperation(structuredClone(reference)));
    requireValue(parsed.success);
    const row = parsed.data;
    const task = taskFromSnapshot(row.snapshot);
    requireValue(task && task.id === reference.taskId && row.taskId === reference.taskId
      && row.customerId === reference.principal.customerId && row.orgId === reference.principal.orgId
      && row.messageIdHash === reference.messageIdHash && row.delegationId === reference.principal.delegationId
      && row.grant.id === row.delegationId && row.grant.customerId === row.customerId && row.grant.orgId === row.orgId
      && Date.parse(row.grant.expiresAt) > now());
    const state = task.status?.state;
    requireValue((state === TaskState.TASK_STATE_WORKING && ((row.version === 0 && row.checkpointStep === 'queued') || (row.version === 1 && row.checkpointStep === 'profile_loaded')))
      || (state === TaskState.TASK_STATE_COMPLETED && row.version === 2 && row.checkpointStep === 'proposals_ready')
      || (state === TaskState.TASK_STATE_CANCELED && ['canceled', 'scrubbed'].includes(row.checkpointStep))
      || (state === TaskState.TASK_STATE_FAILED && row.checkpointStep === 'failed'), 'CONFLICT');
    return { row, task };
  }
  function active(task: Task) {
    if (task.status?.state === TaskState.TASK_STATE_CANCELED) throw new WorkerGuardError('canceled');
    if (task.status?.state !== TaskState.TASK_STATE_WORKING) throw new WorkerGuardError('terminal');
  }
  async function context(request: Request, reference: Reference, work?: BoundWorkerWork, allowCompleted = true) {
    await owner(request, reference); await assertBound(reference);
    const before = await operation(reference);
    if (!work) requireValue(before.task.status?.state === TaskState.TASK_STATE_WORKING
      || (allowCompleted && before.task.status?.state === TaskState.TASK_STATE_COMPLETED), 'CONFLICT');
    if (work) {
      active(before.task);
      requireValue(before.row.version === work.claim.version && before.row.leaseFence === work.claim.leaseFence, 'CONFLICT');
    }
    const profile = await backend.loadCustomer(reference.principal.customerId);
    requireValue(profile?.consented && profile.id === reference.principal.customerId && before.row.input);
    assertRecommendationAuthorized({ ...before.row.input, customerId: profile.id, intent: 'recommend_and_prepare_cart', customerApprovalRequired: true }, reference.principal, profile);
    const rawBrain = await backend.rpc('ambassadors_get_customer_agent_brain', { p_org: 'northline', p_actor: profile.id });
    const parsed = brainSchema.safeParse(rawBrain); requireValue(parsed.success, 'CONSENT_REQUIRED');
    const brain = parsed.data;
    requireValue(brain.agent.customerId === profile.id && brain.agent.id === before.row.customerAgentId);
    requireValue(Date.parse(brain.memoryConsentExpiresAt) > now(), 'CONSENT_REQUIRED');
    requireValue(new Set(brain.memories.map(memory => memory.key)).size === brain.memories.length
      && brain.memories.every(memory => memory.agentId === brain.agent.id && memory.consentId === brain.memoryConsentId
        && memory.provenance.actorId === profile.id && new Set(memory.value.map(value => value.toLowerCase())).size === memory.value.length));
    await assertBound(reference); await owner(request, reference);
    const after = await operation(reference);
    if (work) active(after.task);
    requireValue(after.row.version === before.row.version && after.row.leaseFence === before.row.leaseFence
      && after.row.checkpointStep === before.row.checkpointStep && after.task.status?.state === before.task.status?.state, 'CONFLICT');
    requireValue(Date.parse(brain.memoryConsentExpiresAt) > now(), 'CONSENT_REQUIRED');
    return { ...after, profile, brain, input: before.row.input };
  }
  function sameProfile(a: Customer, b: Customer) {
    requireValue(a.budgetCents === b.budgetCents && JSON.stringify(a.preferredStyles) === JSON.stringify(b.preferredStyles)
      && JSON.stringify(a.preferredColors) === JSON.stringify(b.preferredColors), 'CONFLICT');
  }
  function sameMemory(a: Brain, b: Brain) {
    requireValue(a.agent.brainRevision === b.agent.brainRevision && a.memoryConsentId === b.memoryConsentId
      && a.memoryConsentExpiresAt === b.memoryConsentExpiresAt && JSON.stringify(a.memories) === JSON.stringify(b.memories), 'CONFLICT');
  }
  function available(catalog: ProductStock[], profile: Customer, input: z.infer<typeof inputSchema>) {
    return catalog.filter(({ product, onlineQty, storeQty }) => Number.isSafeInteger(product.priceCents) && product.priceCents > 0
      && product.priceCents <= input.budgetCents && product.priceCents <= profile.budgetCents
      && Number.isInteger(onlineQty) && onlineQty >= 0 && Number.isInteger(storeQty) && storeQty >= 0 && (onlineQty > 0 || storeQty > 0));
  }
  return {
    async enroll(request: Request, input: LocalMemoryOperation, limits: { dueAtMs: number; deadlineAtMs: number }) {
      const parsed = referenceSchema.safeParse(input); const bounds = limitsSchema.safeParse(limits); requireValue(parsed.success && bounds.success, 'INVALID_INPUT');
      const current = await context(request, parsed.data, undefined, false);
      requireValue(bounds.data.deadlineAtMs <= now() + 300_000 && bounds.data.deadlineAtMs <= Date.parse(current.row.grant.expiresAt)
        && bounds.data.deadlineAtMs <= Date.parse(current.brain.memoryConsentExpiresAt), 'INVALID_INPUT');
      const ack = await adapter.enroll({ customerAgentId: current.row.customerAgentId, messageIdHash: parsed.data.messageIdHash, ...bounds.data });
      const after = await context(request, parsed.data, undefined, false); sameMemory(current.brain, after.brain); sameProfile(current.profile, after.profile); // A persisted ack never substitutes for current read authority.
      return { jobId: ack.jobId, state: ack.state, revision: ack.revision };
    },
    async tick(request: Request) {
      const currentOwner = await owner(request);
      const worker = createA2AWorker({ enabled: true, now, storage: adapter.storage, checkpoints: adapter.checkpoints,
        authority: { async assert(work) { await adapter.authority.assert(work, now()); await context(request, referenceFromWork(work), work); } },
        async runStep(work, step) {
          const reference = referenceFromWork(work); const before = await context(request, reference, work);
          if (step === 'profile_loaded') return null;
          // Persist only the existing profile-scoped request/result; private memory stays ephemeral.
          const catalog = available(await backend.loadCatalog(), before.profile, before.input);
          const ranked = rankRecommendations({ ...before.profile, budgetCents: before.input.budgetCents, preferredStyles: before.input.preferredStyles }, catalog).recommendations.slice(0, 3);
          const prices = new Map(catalog.map(item => [item.product.id, item.product.priceCents]));
          const after = await context(request, reference, work); sameMemory(before.brain, after.brain); sameProfile(before.profile, after.profile);
          return { proposals: ranked.map(item => ({ productId: item.productId, priceCents: prices.get(item.productId)!, rationale: item.reason })),
            requiresCustomerApproval: true, simulated: true } satisfies PersonalAgentResponse;
        },
      })!;
      return worker.tick({ orgId: 'northline', customerId: currentOwner.customerId! }, 1);
    },
    async project(request: Request, input: LocalMemoryOperation): Promise<LocalMemoryProjection> {
      const parsed = referenceSchema.safeParse(input); requireValue(parsed.success, 'INVALID_INPUT'); const reference = parsed.data;
      await owner(request, reference); await assertBound(reference); const stored = await operation(reference);
      const base = { taskId: reference.taskId, version: stored.row.version, simulated: true as const };
      await assertBound(reference); await owner(request, reference);
      if (stored.task.status?.state === TaskState.TASK_STATE_CANCELED) return localMemoryProjectionSchema.parse({ ...base, status: 'canceled', actions: [] });
      if (stored.task.status?.state === TaskState.TASK_STATE_FAILED) return localMemoryProjectionSchema.parse({ ...base, status: 'failed', actions: [] });
      const before = await context(request, reference);
      if (before.task.status?.state !== TaskState.TASK_STATE_COMPLETED) return localMemoryProjectionSchema.parse({ ...base, version: before.row.version, status: 'working', actions: [] });
      const part = before.task.artifacts?.[0]?.parts?.[0];
      requireValue(part?.content?.$case === 'data', 'CONFLICT');
      const response = part.content.value as PersonalAgentResponse;
      const catalog = available(await backend.loadCatalog(), before.profile, before.input);
      const confirmed = new Map(response.proposals.map(item => [item.productId, item.priceCents]));
      const styles = before.brain.memories.find(memory => memory.key === 'preferred_styles')?.value;
      const colors = before.brain.memories.find(memory => memory.key === 'preferred_colors')?.value;
      const ranked = rankRecommendations({ ...before.profile, budgetCents: before.input.budgetCents,
        preferredStyles: styles ? styles.filter(value => before.input.preferredStyles.includes(value)) : before.input.preferredStyles,
        preferredColors: colors ? colors.filter(value => before.profile.preferredColors.includes(value)) : before.profile.preferredColors,
      }, catalog.filter(item => confirmed.get(item.product.id) === item.product.priceCents)).recommendations.slice(0, 3);
      const after = await context(request, reference); sameMemory(before.brain, after.brain); sameProfile(before.profile, after.profile);
      requireValue(after.row.version === before.row.version && after.task.status?.state === TaskState.TASK_STATE_COMPLETED, 'CONFLICT');
      const prices = new Map(catalog.map(item => [item.product.id, item.product.priceCents]));
      const result: PersonalAgentResponse = { proposals: ranked.map(item => ({ productId: item.productId, priceCents: prices.get(item.productId)!, rationale: 'A current in-stock option within the approved recommendation budget.' })), requiresCustomerApproval: true, simulated: true };
      return localMemoryProjectionSchema.parse({ ...base, version: after.row.version, status: 'review_required', result,
        actions: result.proposals.length ? [{ name: 'review_recommendations', taskId: reference.taskId }] : [] });
    },
  };
}
