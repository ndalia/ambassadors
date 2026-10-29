import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { resolvePrincipal } from '../auth';
import type { getCustomer, getCatalogWithStock } from '../repositories/reads';
import type { getBrain } from './customer-agent';
import { AppError } from '../errors';
import { createLocalMemoryQueueFlow, type LocalMemoryOperation, type LocalMemoryQueueBackend } from './local-memory-queue';

const referenceSchema = z.object({
  principal: z.object({ actorId: z.literal('personal_agent_demo'), orgId: z.literal('northline'),
    customerId: z.enum(['maya', 'jordan', 'priya']), delegationId: z.string().uuid(), allowPurchases: z.literal(false) }).strict(),
  taskId: z.string().min(1).max(200), messageIdHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const workerCalls = new Set(['ambassadors_worker_enroll', 'ambassadors_worker_take_due', 'ambassadors_worker_inspect',
  'ambassadors_worker_reconcile', 'ambassadors_worker_defer', 'ambassadors_worker_stop',
  'ambassadors_worker_advance', 'ambassadors_worker_renew']);

export type LocalMemoryPersistenceAdapters = {
  /** Explicit existing server client, RPC and repositories for the SAME isolated local target. */
  db: Pick<SupabaseClient, 'from'>;
  rpc: LocalMemoryQueueBackend['rpc'];
  isDbConfigured(): boolean;
  resolvePrincipal: typeof resolvePrincipal;
  getCustomer: typeof getCustomer;
  getCatalogWithStock: typeof getCatalogWithStock;
  getBrain: typeof getBrain;
};

function denied(): never { throw new AppError('UNAUTHORIZED', 'The current customer operation is unavailable.'); }
function row(data: unknown, error: unknown): Record<string, unknown> {
  if (error) throw new AppError('INTERNAL_ERROR', 'Could not load the persisted customer operation.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) denied();
  return data as Record<string, unknown>;
}

/** Explicit manual LOCAL composition. No client, session, transport or credential defaults. */
export function createPersistedLocalMemoryQueueFlow(options: {
  enabled?: boolean; request: Request; now: () => number; adapters: LocalMemoryPersistenceAdapters;
}) {
  if (process.env.NODE_ENV !== 'test' || options.enabled !== true) return null;
  const { adapters: ports, request } = options;
  async function owner(customerId?: string) {
    if (!ports.isDbConfigured()) throw new AppError('NOT_CONFIGURED', 'The isolated local persistence target is required.');
    const principal = await ports.resolvePrincipal(request);
    if (principal.orgId !== 'northline' || principal.role !== 'customer' || principal.actorId !== principal.customerId
      || !['maya', 'jordan', 'priya'].includes(principal.customerId ?? '') || !Number.isSafeInteger(principal.expiresAt)
      || principal.expiresAt <= options.now() || (customerId && principal.customerId !== customerId)) denied();
    return principal;
  }
  async function bound(reference: LocalMemoryOperation) {
    await ports.rpc('ambassadors_a2a_check_with_delegation', {
      p_org: 'northline', p_customer: reference.principal.customerId, p_principal: 'personal_agent_demo',
      p_delegation_id: reference.principal.delegationId, p_message_id_hash: reference.messageIdHash, p_task_id: reference.taskId,
    });
  }
  const backend: LocalMemoryQueueBackend = {
    async resolveOwner(candidate) { if (candidate !== request) denied(); return owner(); },
    async rpc(name, args) {
      const principal = await owner();
      let result: unknown;
      if (name === 'ambassadors_get_customer_agent_brain') {
        if (args.p_org !== principal.orgId || args.p_actor !== principal.customerId || Object.keys(args).length !== 2) denied();
        result = await ports.getBrain(principal);
      } else {
        if (!workerCalls.has(name) && name !== 'ambassadors_a2a_check_with_delegation') denied();
        if (args.p_org !== undefined && args.p_org !== principal.orgId) denied();
        if (args.p_customer !== undefined && args.p_customer !== principal.customerId) denied();
        result = await ports.rpc(name, args);
      }
      await owner(principal.customerId);
      return result;
    },
    async loadOperation(input) {
      const parsed = referenceSchema.safeParse(input); if (!parsed.success) denied();
      const reference = parsed.data; const customerId = reference.principal.customerId;
      await owner(customerId); await bound(reference);
      const agentResult = await ports.db.from('customer_agents').select('id')
        .eq('org_id', 'northline').eq('customer_id', customerId).eq('status', 'active').maybeSingle();
      const agent = row(agentResult.data, agentResult.error); if (!z.string().uuid().safeParse(agent.id).success) denied();
      const messageResult = await ports.db.from('a2a_task_messages').select('task_id,message_id_hash,delegation_id,request_mode')
        .eq('org_id', 'northline').eq('customer_agent_id', agent.id).eq('task_id', reference.taskId)
        .eq('message_id_hash', reference.messageIdHash).eq('delegation_id', reference.principal.delegationId).maybeSingle();
      const message = row(messageResult.data, messageResult.error);
      if (message.task_id !== reference.taskId || message.message_id_hash !== reference.messageIdHash
        || message.delegation_id !== reference.principal.delegationId || message.request_mode !== 'sync') denied();
      const taskResult = await ports.db.from('a2a_task_snapshots').select('job_mode,version,lease_fence,checkpoint_step,job_input,snapshot')
        .eq('org_id', 'northline').eq('customer_agent_id', agent.id).eq('customer_id', customerId).eq('task_id', reference.taskId).maybeSingle();
      const task = row(taskResult.data, taskResult.error);
      const grantResult = await ports.db.from('agent_delegations').select('id,org_id,customer_id,issuer_auth_user_id,allow_purchases,expires_at,revoked_at')
        .eq('org_id', 'northline').eq('customer_id', customerId).eq('id', message.delegation_id).maybeSingle();
      const grant = row(grantResult.data, grantResult.error);
      if (grant.id !== message.delegation_id || grant.org_id !== 'northline' || grant.customer_id !== customerId
        || grant.allow_purchases !== false || grant.revoked_at !== null || typeof grant.expires_at !== 'string'
        || !(Date.parse(grant.expires_at) > options.now()) || !z.string().uuid().safeParse(grant.issuer_auth_user_id).success) denied();
      const issuerResult = await ports.db.from('auth_bindings').select('enabled')
        .eq('auth_user_id', grant.issuer_auth_user_id).eq('org_id', 'northline').eq('customer_id', customerId)
        .eq('actor_id', customerId).eq('role', 'customer').eq('enabled', true).maybeSingle();
      const issuer = row(issuerResult.data, issuerResult.error); if (issuer.enabled !== true) denied();
      await bound(reference); await owner(customerId);
      return {
        customerAgentId: agent.id, orgId: 'northline', customerId, taskId: message.task_id,
        messageIdHash: message.message_id_hash, delegationId: message.delegation_id,
        mode: task.job_mode, version: task.version, leaseFence: task.lease_fence, checkpointStep: task.checkpoint_step,
        input: task.job_input, snapshot: task.snapshot,
        grant: { id: grant.id, orgId: grant.org_id, customerId: grant.customer_id, allowPurchases: grant.allow_purchases,
          issuerEnabled: issuer.enabled, expiresAt: grant.expires_at, revokedAt: grant.revoked_at },
      };
    },
    async loadCustomer(customerId) {
      await owner(customerId); const profile = await ports.getCustomer(customerId);
      if (!profile?.consented || profile.id !== customerId) denied();
      await owner(customerId); return profile;
    },
    async loadCatalog() {
      const principal = await owner(); const catalog = await ports.getCatalogWithStock();
      await owner(principal.customerId); return catalog;
    },
  };
  const flow = createLocalMemoryQueueFlow({ enabled: true, now: options.now, backend })!;
  return {
    enroll: (reference: LocalMemoryOperation, limits: { dueAtMs: number; deadlineAtMs: number }) => flow.enroll(request, reference, limits),
    tick: () => flow.tick(request),
    project: (reference: LocalMemoryOperation) => flow.project(request, reference),
  };
}
