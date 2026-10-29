// Test-only read model, never a production authority resolver. The production
// MCP factory does not import this module. Explicit enablement and NODE_ENV=test
// are both required; injected records are synthetic server-side evidence.
export const CUSTOMER_AGENT_TASK_STATUS_TEMPLATE = 'ambassadors://customer/tasks/{taskId}';
export const CUSTOMER_AGENT_MEMORY_EXPORT_TEMPLATE = 'ambassadors://customer/memory-exports/{exportId}';
export const CUSTOMER_AGENT_RESOURCE_UNAVAILABLE_MESSAGE = 'The requested customer resource is not available.';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const taskStates = new Set(['queued', 'running', 'input_required', 'canceled']);
const checkpointSteps = new Set(['queued', 'profile_loaded', 'proposals_ready']);
const memoryKeys = new Set(['preferred_styles', 'preferred_colors']);
const taskScopes = ['customer_agent.tasks.read', 'customer_agent.tasks.resume', 'customer_agent.tasks.cancel'] as const;
const allowedScopes = new Set<string>([...taskScopes, 'customer_agent.memory_exports.read']);

type TaskScope = (typeof taskScopes)[number];

export type TaskStatusView = {
  taskId: string;
  kind: 'prepare_recommendations';
  state: 'queued' | 'running' | 'input_required' | 'canceled';
  version: number;
  checkpoint: { step: 'queued' | 'profile_loaded' | 'proposals_ready' };
  createdAt: string;
  updatedAt: string;
};

export type MemoryExportView = {
  exportId: string;
  purpose: 'recommendations';
  expiresAt: string;
  memories: Array<{
    key: 'preferred_styles' | 'preferred_colors';
    value: string[];
    revision: number;
    confirmedAt: string;
    provenance: { kind: 'customer_confirmation'; receiptId: string };
  }>;
};

export type CustomerAgentReadFixtureEvidence = {
  verifiedPrincipal: {
    actorId: string;
    orgId: string;
    customerId: string;
    delegationId?: string;
  };
  delegation: {
    id: string;
    orgId: string;
    customerId: string;
    customerAgentId: string;
    status: string;
    profileConsented: boolean;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
  };
  customerAgent: {
    id: string;
    orgId: string;
    customerId: string;
    status: string;
  };
  capability: {
    id: string;
    orgId: string;
    customerId: string;
    delegationId: string;
    scopes: string[];
    taskBindings: Record<TaskScope, string[]>;
    exportIds: string[];
    approvalReceiptId: string;
    status: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
  };
  capabilityApprovalReceipt: {
    id: string;
    orgId: string;
    customerId: string;
    approverCustomerId: string;
    delegationId: string;
    capabilityId: string;
    kind: string;
    action: string;
    status: string;
    createdAt: string;
  };
  tasks: Array<Record<string, unknown>>;
  memoryExportApprovals: Array<{
    id: string;
    orgId: string;
    customerId: string;
    customerAgentId: string;
    delegationId: string;
    memoryConsentId: string;
    approvalReceiptId: string;
    selectedMemories: Array<{ memoryId: string; key: string; revision: number }>;
    status: string;
    approvedAt: string;
    expiresAt: string;
    revokedAt: string | null;
  }>;
  memoryExportApprovalReceipts: Array<{
    id: string;
    orgId: string;
    customerId: string;
    approverCustomerId: string;
    customerAgentId: string;
    delegationId: string;
    exportId: string;
    memoryConsentId: string;
    kind: string;
    action: string;
    status: string;
    createdAt: string;
  }>;
  activeMemoryConsent: {
    id: string;
    orgId: string;
    customerId: string;
    customerAgentId: string;
    purpose: string;
    status: string;
    createdAt: string;
    expiresAt: string;
    revokedAt: string | null;
  };
  memories: Array<{
    id: string;
    orgId: string;
    customerId: string;
    customerAgentId: string;
    memoryConsentId: string;
    key: string;
    value: unknown;
    revision: number;
    status: string;
    sourceReceiptId: string;
    supersedesId?: string | null;
  }>;
  memoryConfirmationReceipts: Array<{
    id: string;
    orgId: string;
    customerId: string;
    customerAgentId: string;
    memoryConsentId: string;
    kind: string;
    action: string;
    status: string;
    createdAt: string;
  }>;
  catalog: { styles: string[]; colors: string[] };
};

export type CustomerAgentReadFixtureResolver = ReturnType<typeof createCustomerAgentReadFixtureResolver>;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function uniqueUuidList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isUuid) && new Set(value).size === value.length;
}

function capabilityBindingsValid(evidence: CustomerAgentReadFixtureEvidence): boolean {
  const capability = evidence.capability;
  if (!Array.isArray(capability.scopes) || new Set(capability.scopes).size !== capability.scopes.length
    || capability.scopes.some((scope) => !allowedScopes.has(scope))) return false;
  const taskBindingLists = taskScopes.map((scope) => capability.taskBindings?.[scope]);
  if (taskBindingLists.some((ids) => !uniqueUuidList(ids))) return false;
  const boundTaskIds = new Set(taskBindingLists.flatMap((ids) => ids));
  return boundTaskIds.size <= 20 && uniqueUuidList(capability.exportIds) && capability.exportIds.length <= 20;
}

function activeAuthority(evidence: CustomerAgentReadFixtureEvidence | undefined, now: number) {
  if (!evidence) return undefined;
  const { verifiedPrincipal: principal, delegation, customerAgent, capability, capabilityApprovalReceipt: receipt } = evidence;
  if (!principal || principal.actorId !== 'personal_agent_demo' || principal.orgId !== 'northline'
    || !principal.customerId || !isUuid(principal.delegationId)
    || !delegation || delegation.id !== principal.delegationId
    || delegation.orgId !== principal.orgId || delegation.customerId !== principal.customerId
    || delegation.status !== 'active' || delegation.revokedAt !== null || delegation.profileConsented !== true
    || !customerAgent || !isUuid(customerAgent.id) || customerAgent.id !== delegation.customerAgentId || customerAgent.orgId !== principal.orgId
    || customerAgent.customerId !== principal.customerId || customerAgent.status !== 'active'
    || !capability || !isUuid(capability.id) || !isUuid(capability.approvalReceiptId)
    || capability.orgId !== principal.orgId || capability.customerId !== principal.customerId
    || capability.delegationId !== delegation.id || capability.status !== 'active' || capability.revokedAt !== null
    || !capabilityBindingsValid(evidence)) return undefined;

  const delegationCreatedAt = timestamp(delegation.createdAt);
  const delegationExpiresAt = timestamp(delegation.expiresAt);
  const capabilityCreatedAt = timestamp(capability.createdAt);
  const capabilityExpiresAt = timestamp(capability.expiresAt);
  const receiptCreatedAt = timestamp(receipt?.createdAt);
  if (delegationCreatedAt === undefined || delegationCreatedAt > now || delegationExpiresAt === undefined
    || delegationExpiresAt <= now || delegationExpiresAt <= delegationCreatedAt
    || capabilityCreatedAt === undefined || capabilityExpiresAt === undefined || capabilityExpiresAt <= now
    || capabilityCreatedAt < delegationCreatedAt || capabilityCreatedAt > now || capabilityExpiresAt <= capabilityCreatedAt
    || capabilityExpiresAt - capabilityCreatedAt < 60 * 1000
    || capabilityExpiresAt - capabilityCreatedAt > 60 * 60 * 1000
    || capabilityExpiresAt > delegationExpiresAt || receiptCreatedAt === undefined || receiptCreatedAt > now
    || receiptCreatedAt > capabilityCreatedAt
    || !receipt || receipt.id !== capability.approvalReceiptId || receipt.orgId !== principal.orgId
    || receipt.customerId !== principal.customerId || receipt.approverCustomerId !== principal.customerId
    || receipt.delegationId !== delegation.id || receipt.capabilityId !== capability.id
    || receipt.kind !== 'customer_confirmation' || receipt.action !== 'customer_agent_capability_approved'
    || receipt.status !== 'persisted') return undefined;

  return { evidence, principal, delegation, customerAgent, capability };
}

function hasTaskReadScope(capability: CustomerAgentReadFixtureEvidence['capability']): boolean {
  return capability.scopes.includes('customer_agent.tasks.read') && capability.taskBindings['customer_agent.tasks.read'].length > 0;
}

function hasMemoryExportReadScope(capability: CustomerAgentReadFixtureEvidence['capability']): boolean {
  return capability.scopes.includes('customer_agent.memory_exports.read') && capability.exportIds.length > 0;
}

function taskView(evidence: CustomerAgentReadFixtureEvidence, authority: NonNullable<ReturnType<typeof activeAuthority>>, taskId: string): TaskStatusView | undefined {
  if (!hasTaskReadScope(authority.capability)
    || !authority.capability.taskBindings['customer_agent.tasks.read'].includes(taskId)) return undefined;
  const matchingTasks = evidence.tasks.filter((task) => task.id === taskId);
  if (matchingTasks.length !== 1) return undefined;
  const task = matchingTasks[0];
  const step = task.checkpoint && typeof task.checkpoint === 'object'
    ? (task.checkpoint as Record<string, unknown>).step
    : task.state === 'queued' ? 'queued' : undefined;
  const createdAt = timestamp(task.createdAt);
  const updatedAt = timestamp(task.updatedAt);
  if (task.orgId !== authority.principal.orgId || task.customerId !== authority.principal.customerId
    || task.customerAgentId !== authority.customerAgent.id || task.kind !== 'prepare_recommendations'
    || typeof task.state !== 'string' || !taskStates.has(task.state) || task.stale !== false
    || !Number.isSafeInteger(task.version) || (task.version as number) < 0
    || (task.version as number) > 2_147_483_647
    || typeof step !== 'string' || !checkpointSteps.has(step)
    || createdAt === undefined || updatedAt === undefined || createdAt > updatedAt || updatedAt > Date.now()) return undefined;
  return {
    taskId,
    kind: 'prepare_recommendations',
    state: task.state as TaskStatusView['state'],
    version: task.version as number,
    checkpoint: { step: step as TaskStatusView['checkpoint']['step'] },
    createdAt: task.createdAt as string,
    updatedAt: task.updatedAt as string,
  };
}

function validPreferenceValues(value: unknown, key: 'preferred_styles' | 'preferred_colors', evidence: CustomerAgentReadFixtureEvidence): value is string[] {
  const catalogValues = key === 'preferred_styles' ? evidence.catalog?.styles : evidence.catalog?.colors;
  return Array.isArray(value) && value.length <= 8 && new Set(value).size === value.length
    && Array.isArray(catalogValues) && value.every((item) => typeof item === 'string'
      && item.length > 0 && item.length <= 32 && item.trim() === item && catalogValues.includes(item));
}

function memoryExportView(
  evidence: CustomerAgentReadFixtureEvidence,
  authority: NonNullable<ReturnType<typeof activeAuthority>>,
  exportId: string,
  now: number,
): MemoryExportView | undefined {
  const capability = authority.capability;
  if (!hasMemoryExportReadScope(capability) || !capability.exportIds.includes(exportId)) return undefined;
  const exports = evidence.memoryExportApprovals.filter((item) => item.id === exportId);
  if (exports.length !== 1) return undefined;
  const approval = exports[0];
  const consent = evidence.activeMemoryConsent;
  const exportReceiptMatches = evidence.memoryExportApprovalReceipts.filter((receipt) => receipt.id === approval.approvalReceiptId);
  if (exportReceiptMatches.length !== 1) return undefined;
  const exportReceipt = exportReceiptMatches[0];
  const approvalTime = timestamp(approval.approvedAt);
  const exportExpiry = timestamp(approval.expiresAt);
  const consentCreatedAt = timestamp(consent?.createdAt);
  const consentExpiry = timestamp(consent?.expiresAt);
  const capabilityExpiry = timestamp(capability.expiresAt);
  const receiptTime = timestamp(exportReceipt.createdAt);
  if (approval.orgId !== authority.principal.orgId || approval.customerId !== authority.principal.customerId
    || approval.customerAgentId !== authority.customerAgent.id || approval.delegationId !== authority.delegation.id
    || approval.status !== 'active' || approval.revokedAt !== null || !isUuid(approval.approvalReceiptId)
    || !isUuid(approval.memoryConsentId)
    || approval.memoryConsentId !== consent?.id || consent.orgId !== authority.principal.orgId
    || consent.customerId !== authority.principal.customerId || consent.customerAgentId !== authority.customerAgent.id
    || consent.purpose !== 'recommendations' || consent.status !== 'active' || consent.revokedAt !== null
    || approvalTime === undefined || approvalTime > now || exportExpiry === undefined || exportExpiry <= now
    || approvalTime >= exportExpiry || exportExpiry - approvalTime < 60 * 1000
    || exportExpiry - approvalTime > 60 * 60 * 1000 || consentCreatedAt === undefined || consentCreatedAt > now
    || consentExpiry === undefined || consentExpiry <= now || consentExpiry <= consentCreatedAt || exportExpiry > consentExpiry
    || capabilityExpiry === undefined || capabilityExpiry > exportExpiry || capabilityExpiry > consentExpiry
    || receiptTime === undefined || receiptTime > now
    || receiptTime > approvalTime
    || exportReceipt.orgId !== approval.orgId || exportReceipt.customerId !== approval.customerId
    || exportReceipt.approverCustomerId !== approval.customerId || exportReceipt.customerAgentId !== approval.customerAgentId
    || exportReceipt.delegationId !== approval.delegationId || exportReceipt.exportId !== approval.id
    || exportReceipt.memoryConsentId !== approval.memoryConsentId || exportReceipt.kind !== 'customer_confirmation'
    || exportReceipt.action !== 'customer_agent_memory_export_approved' || exportReceipt.status !== 'persisted'
    || !Array.isArray(approval.selectedMemories) || approval.selectedMemories.length < 1
    || approval.selectedMemories.length > 2) return undefined;

  const selectedKeys = new Set<string>();
  const memories: MemoryExportView['memories'] = [];
  for (const pin of approval.selectedMemories) {
    if (!memoryKeys.has(pin.key) || selectedKeys.has(pin.key) || !isUuid(pin.memoryId)
      || !Number.isSafeInteger(pin.revision) || pin.revision < 1) return undefined;
    selectedKeys.add(pin.key);
    const key = pin.key as 'preferred_styles' | 'preferred_colors';
    const matches = evidence.memories.filter((memory) => memory.id === pin.memoryId);
    if (matches.length !== 1) return undefined;
    const memory = matches[0];
    const currentForKey = evidence.memories.filter((candidate) => candidate.orgId === authority.principal.orgId
      && candidate.customerId === authority.principal.customerId && candidate.customerAgentId === authority.customerAgent.id
      && candidate.memoryConsentId === consent.id && candidate.key === key && candidate.status === 'active');
    if (currentForKey.length !== 1 || currentForKey[0].id !== memory.id || currentForKey[0].revision !== pin.revision
      || memory.orgId !== authority.principal.orgId || memory.customerId !== authority.principal.customerId
      || memory.customerAgentId !== authority.customerAgent.id || memory.memoryConsentId !== consent.id
      || memory.key !== key || memory.revision !== pin.revision || memory.status !== 'active'
      || !isUuid(memory.sourceReceiptId) || !validPreferenceValues(memory.value, key, evidence)) return undefined;

    const receipts = evidence.memoryConfirmationReceipts.filter((receipt) => receipt.id === memory.sourceReceiptId);
    if (receipts.length !== 1) return undefined;
    const sourceReceipt = receipts[0];
    if (sourceReceipt.orgId !== memory.orgId || sourceReceipt.customerId !== memory.customerId
      || sourceReceipt.customerAgentId !== memory.customerAgentId || sourceReceipt.memoryConsentId !== consent.id
      || sourceReceipt.kind !== 'customer_confirmation' || sourceReceipt.action !== 'memory_saved'
      || sourceReceipt.status !== 'persisted' || timestamp(sourceReceipt.createdAt) === undefined
      || (timestamp(sourceReceipt.createdAt) as number) > now
      || (timestamp(sourceReceipt.createdAt) as number) > approvalTime) return undefined;

    memories.push({
      key,
      value: [...memory.value],
      revision: pin.revision,
      confirmedAt: sourceReceipt.createdAt,
      provenance: { kind: 'customer_confirmation', receiptId: sourceReceipt.id },
    });
  }
  return {
    exportId,
    purpose: 'recommendations',
    expiresAt: new Date(Math.min(capabilityExpiry, exportExpiry, consentExpiry)).toISOString(),
    memories,
  };
}

export function createCustomerAgentReadFixtureResolver(options: {
  enabled?: boolean;
  readEvidence: () => CustomerAgentReadFixtureEvidence | undefined | Promise<CustomerAgentReadFixtureEvidence | undefined>;
}) {
  const isFixtureEnabled = () => options.enabled === true && process.env.NODE_ENV === 'test';
  const freshAuthority = async () => {
    if (!isFixtureEnabled()) return undefined;
    try {
      return activeAuthority(await options.readEvidence(), Date.now());
    } catch {
      return undefined;
    }
  };

  return {
    async discover(): Promise<{ taskStatus: boolean; memoryExports: boolean }> {
      const authority = await freshAuthority();
      if (!authority) return { taskStatus: false, memoryExports: false };
      const now = Date.now();
      const taskStatus = hasTaskReadScope(authority.capability)
        && authority.capability.taskBindings['customer_agent.tasks.read']
          .some((taskId) => taskView(authority.evidence, authority, taskId) !== undefined);
      const memoryExports = hasMemoryExportReadScope(authority.capability)
        && authority.capability.exportIds
          .some((exportId) => memoryExportView(authority.evidence, authority, exportId, now) !== undefined);
      return {
        taskStatus,
        memoryExports,
      };
    },
    async readTask(taskId: string): Promise<TaskStatusView | undefined> {
      if (!isFixtureEnabled() || !isUuid(taskId)) return undefined;
      try {
        const evidence = await options.readEvidence();
        const authority = activeAuthority(evidence, Date.now());
        return authority ? taskView(evidence!, authority, taskId) : undefined;
      } catch {
        return undefined;
      }
    },
    async readMemoryExport(exportId: string): Promise<MemoryExportView | undefined> {
      if (!isFixtureEnabled() || !isUuid(exportId)) return undefined;
      try {
        const evidence = await options.readEvidence();
        const now = Date.now();
        const authority = activeAuthority(evidence, now);
        return authority ? memoryExportView(evidence!, authority, exportId, now) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
