import type {
  AgentRun,
  CampaignLaunchReceipt,
  Customer,
  DashboardMetrics,
  DemoPurchaseConsent,
  HumanCase,
  OrderAttempt,
  Playbook,
  Product,
  RecommendationSet,
  Result,
} from '../contracts';
import type {
  SourcePageQuery,
  StockSourcePageQuery,
  ZapierCatalogSourcePage,
  ZapierStockSourcePage,
} from '../contracts/source-pages';

export type DataMode = 'seeded' | 'live_demo' | 'unknown';
export type DemoPersona = 'maya' | 'jordan' | 'priya' | 'operator_demo' | 'manager_demo';
export type DemoSessionInfo = {
  actorId: string;
  role: 'customer' | 'operator' | 'manager';
  customerId?: string;
  expiresAt: string;
  simulated: true;
};

export const demoPersonas: { id: DemoPersona; label: string; role: string }[] = [
  { id: 'maya', label: 'Maya Chen', role: 'Customer' },
  { id: 'jordan', label: 'Jordan Lee', role: 'Customer' },
  { id: 'priya', label: 'Priya Shah', role: 'Customer' },
  { id: 'operator_demo', label: 'Operator', role: 'Operator' },
  { id: 'manager_demo', label: 'Manager', role: 'Manager' },
];

export function isDemoPersona(value: string | null): value is DemoPersona {
  return demoPersonas.some((persona) => persona.id === value);
}

export function isStaffPersona(value: DemoPersona | null): value is 'operator_demo' | 'manager_demo' {
  return value === 'operator_demo' || value === 'manager_demo';
}

export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

const definitiveMutationDenials = new Set(['NOT_CONFIGURED', 'NOT_FOUND', 'INVALID_INPUT', 'UNAUTHORIZED', 'CONSENT_REQUIRED', 'INSUFFICIENT_STOCK', 'STORE_FULFILLMENT_RULE_MISSING', 'APPROVAL_REQUIRED', 'CONFLICT']);
/** Only explicit denials establish that a command did not complete; other failures need same-command recovery. */
export function isUncertainMutationError(error: unknown): boolean {
  return !(error instanceof ApiError) || !definitiveMutationDenials.has(error.code);
}

export function isSentCampaignConflict(error: unknown, campaignId: string): error is ApiError {
  if (!(error instanceof ApiError) || error.code !== 'CONFLICT') return false;
  if (!error.details || typeof error.details !== 'object') return false;
  const details = error.details as Record<string, unknown>;
  return details.campaignStatus === 'sent' && details.campaignId === campaignId;
}

export type ApiResponse<T> = { data: T; dataMode: DataMode };
export const DEMO_SESSION_EXPIRED_EVENT = 'ambassadors:demo-session-expired';
export const HOSTED_SESSION_CHECK_EVENT = 'ambassadors:hosted-session-check';
let browserSessionRevision = 0;
export const getBrowserSessionRevision = () => browserSessionRevision;
export const advanceBrowserSessionRevision = () => ++browserSessionRevision;
let demoSessionGeneration = 0;
const localSessionErrors = new Set(['Select a local demo persona first.', 'Invalid demo session.', 'Invalid or expired demo session.']);

export async function request<T>(path: string, input?: unknown, method?: 'POST' | 'PUT', signal?: AbortSignal): Promise<ApiResponse<T>> {
  const sessionGeneration = demoSessionGeneration;
  const hostedRevision = browserSessionRevision;
  let response: Response;
  try {
    response = await fetch('/api/v1' + path, {
      method: input === undefined ? 'GET' : method ?? 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      ...(input === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Could not reach the workspace. Try again.');
  }

  let result: Result<T>;
  try {
    result = (await response.json()) as Result<T>;
  } catch {
    throw new ApiError('INVALID_RESPONSE', 'The workspace returned an unreadable response.');
  }

  if (!result || typeof result !== 'object' || !('ok' in result)) {
    throw new ApiError('INVALID_RESPONSE', 'The workspace returned an unexpected response.');
  }
  if (!result.ok) {
    if (path !== '/demo/session' && sessionGeneration > 0 && sessionGeneration === demoSessionGeneration && result.error.code === 'UNAUTHORIZED' && localSessionErrors.has(result.error.message) && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(DEMO_SESSION_EXPIRED_EVENT));
    }
    if (!path.startsWith('/auth/') && result.error.code === 'UNAUTHORIZED' && hostedRevision === browserSessionRevision && typeof window !== 'undefined') window.dispatchEvent(new Event(HOSTED_SESSION_CHECK_EVENT));
    throw new ApiError(result.error.code, result.error.message, result.error.details);
  }
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'The workspace could not complete the request.');

  const header = response.headers.get('x-data-mode')?.toLowerCase();
  const dataMode: DataMode = header === 'seeded' || header === 'live_demo' ? header : 'unknown';
  return { data: result.data, dataMode };
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Try again.';
}

export function createIdempotencyKey(prefix: string): string {
  const id = globalThis.crypto?.randomUUID?.();
  return prefix + '-' + (id || Date.now() + '-' + Math.random().toString(36).slice(2));
}

export function notifyWorkflowChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ambassadors:workflow-updated'));
}

/** Reads the public A2A Agent Card. It is an official A2A document, not a Result<T> envelope. */
export async function getAgentCard(): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch('/api/a2a/agent-card', { credentials: 'omit', cache: 'no-store' });
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Could not reach the local demo server to read the Agent Card.');
  }
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'The Agent Card endpoint returned HTTP ' + response.status + '.');
  try {
    return await response.json();
  } catch {
    throw new ApiError('INVALID_RESPONSE', 'The Agent Card endpoint returned unreadable JSON.');
  }
}

export async function selectDemoPersona(persona: DemoPersona) {
  const result = await request<DemoSessionInfo>('/demo/session', { persona });
  demoSessionGeneration++;
  return result;
}
export const getCustomerDirectory = (query = '') => request<{ customers: Customer[]; hasMore: boolean }>('/customer-directory?q=' + encodeURIComponent(query));
export const getCustomers = () => request<Customer[]>('/customers');
export function getCustomersPage(input: { q?: string; cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  if (input.q) query.set('q', input.q);
  if (input.cursor) query.set('cursor', input.cursor);
  query.set('limit', String(input.limit ?? 20));
  return request<{ items: Customer[]; total: number; nextCursor: string | null; limit: number }>('/customers/page?' + query, undefined, undefined, signal);
}
export const getCustomer = (id: string) => request<Customer>('/customers/' + encodeURIComponent(id));
export const createQueuedCampaign = (input: { name: string; customerIds: string[]; idempotencyKey: string }, expectedActorId: 'operator_demo' | 'manager_demo') => request<import('../contracts').QueuedCampaignReceipt>('/queued-campaigns', { ...input, expectedActorId });
export const getQueuedCampaigns = () => request<import('../contracts').QueuedCampaignList>('/queued-campaigns');
export const getQueuedCampaign = (id: string) => request<import('../contracts').QueuedCampaignDetail>('/queued-campaigns/' + encodeURIComponent(id));
export const getCustomerReplies = (customerId?: string) => request<import('../contracts').CustomerReplyList>('/customer-replies' + (customerId ? '?customerId=' + encodeURIComponent(customerId) : ''));
export const reviewCustomerReply = (id: string, input: { status: 'reviewed' | 'resolved'; notes: string; expectedVersion: number; idempotencyKey: string }) => request<import('../contracts').CustomerReply>('/customer-replies/' + encodeURIComponent(id) + '/review', input);
export async function getCustomerReplyContext(id: string) {
  const result = await request<import('../contracts').CustomerReplyContextWorkspace>('/customer-replies/' + encodeURIComponent(id) + '/context');
  if (result.data.replyId !== id || (result.data.receipt && (result.data.receipt.replyId !== id || result.data.receipt.customerId !== result.data.customerId))) throw new ApiError('INVALID_RESPONSE', 'The context evidence does not match this reply.');
  return result;
}
export async function applyCustomerReplyContext(id: string, input: { expectedReplyVersion: number; expectedContextRevision: number; patch: import('../contracts').CustomerReplyContextPatch; idempotencyKey: string }) {
  const result = await request<import('../contracts').CustomerReplyContextReceipt>('/customer-replies/' + encodeURIComponent(id) + '/context', input);
  if (result.data.replyId !== id || result.data.replyVersion !== input.expectedReplyVersion || result.data.previousContextRevision !== input.expectedContextRevision) throw new ApiError('INVALID_RESPONSE', 'The context receipt does not match this request.');
  return result;
}
export const getCustomerReplyResponse = (id: string) => request<import('../contracts').CustomerReplyResponseWorkspace>('/customer-replies/' + encodeURIComponent(id) + '/response');
export const sendCustomerReplyResponse = (id: string, input: { text: string; expectedReplyVersion: number; idempotencyKey: string }) => request<import('../contracts').CustomerReplyResponse>('/customer-replies/' + encodeURIComponent(id) + '/response', input);
export const acknowledgeCustomerReplyResponse = (id: string, input: { expectedReviewVersion: 0; notes: string; idempotencyKey: string }) => request<import('../contracts').CustomerReplyResponseWorkspace>('/customer-replies/' + encodeURIComponent(id) + '/response/review', input);
function verifyFreshRequestReview(item: import('../contracts').AutomationReviewItem): void {
  const fresh = item.freshRequest;
  if (fresh === undefined || fresh === null) return;
  const disposition = fresh.disposition;
  if (item.sourceKind !== 'telegram_refresh' || item.workflowId !== 'recommendation_refresh'
    || typeof fresh.expiresAt !== 'string' || Number.isNaN(Date.parse(fresh.expiresAt)) || typeof fresh.canRelease !== 'boolean'
    || ![null, 'MANAGER_REQUIRED', 'OUTCOME_ACCEPTED', 'NOT_UNCERTAIN', 'LIVE_LEASE', 'ALREADY_RELEASED'].includes(fresh.releaseBlockedReason)
    || (disposition !== null && (!disposition || !disposition.id || disposition.commandId !== item.sourceId
      || disposition.customerId !== item.customerId || disposition.actorId !== 'manager_demo'
      || !Number.isSafeInteger(disposition.originalVersion) || disposition.originalVersion < 0))) {
    throw new ApiError('INVALID_RESPONSE', 'The fresh recommendation request does not match this investigation.');
  }
}
export async function getAutomationReviews(customerId?: string, filter: import('../contracts').AutomationReviewFilter = 'unreviewed') {
  const query = new URLSearchParams({ filter }); if (customerId) query.set('customerId', customerId);
  const result = await request<import('../contracts').AutomationReviewList>('/automation-reviews?' + query.toString());
  if (result.data.customerId !== (customerId ?? null) || result.data.filter !== filter || !Array.isArray(result.data.items) || (customerId && result.data.items.some((item) => item.customerId !== customerId))) throw new ApiError('INVALID_RESPONSE', 'Automation reviews do not match this workspace scope.');
  if (result.data.counts?.blockedRequests !== undefined && (!Number.isSafeInteger(result.data.counts.blockedRequests) || result.data.counts.blockedRequests < 0)) throw new ApiError('INVALID_RESPONSE', 'The blocked request count could not be verified.');
  result.data.items.forEach(verifyFreshRequestReview);
  return result;
}
export async function getAutomationReview(sourceKind: import('../contracts').AutomationSourceKind, sourceId: string) {
  const result = await request<import('../contracts').AutomationReviewItem>('/automation-reviews/' + encodeURIComponent(sourceKind) + '/' + encodeURIComponent(sourceId));
  if (result.data.sourceKind !== sourceKind || result.data.sourceId !== sourceId) throw new ApiError('INVALID_RESPONSE', 'The investigation does not match this automation.');
  verifyFreshRequestReview(result.data);
  return result;
}
export async function acknowledgeAutomationReview(sourceKind: import('../contracts').AutomationSourceKind, sourceId: string, input: { expectedSourceVersion: number; expectedReviewVersion: 0; notes: string; idempotencyKey: string }) {
  const result = await request<import('../contracts').AutomationReviewReceipt>('/automation-reviews/' + encodeURIComponent(sourceKind) + '/' + encodeURIComponent(sourceId) + '/acknowledge', input);
  if (result.data.sourceKind !== sourceKind || result.data.sourceId !== sourceId || result.data.sourceVersion !== input.expectedSourceVersion || result.data.reviewVersion !== 1 || result.data.notes !== input.notes) throw new ApiError('INVALID_RESPONSE', 'The investigation receipt does not match this request.');
  return result;
}
export async function getZapierCatalogSource() {
  const result = await request<import('../contracts').ZapierCatalogSource>('/catalog-source');
  if (!Array.isArray(result.data.products) || !Array.isArray(result.data.receipts)) throw new ApiError('INVALID_RESPONSE', 'The catalog source returned an unreadable snapshot.');
  return result;
}
export async function getZapierStockSource() {
  const result = await request<import('../contracts').ZapierStockSource>('/stock-source');
  if (!Array.isArray(result.data.rows) || !Array.isArray(result.data.receipts)) throw new ApiError('INVALID_RESPONSE', 'The stock source returned an unreadable snapshot.');
  return result;
}
function sourcePageQuery(input: SourcePageQuery = {}): string {
  const query = new URLSearchParams();
  const q = input.q?.trim();
  if (q) query.set('q', q);
  if (input.cursor) query.set('cursor', input.cursor);
  query.set('limit', String(input.limit ?? 20));
  return query.toString();
}
function hasExactFields(value: unknown, fields: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === fields.length && keys.every(key => fields.includes(key));
}
function isSourcePageBase(value: unknown): value is { enabled: boolean; configured: boolean; endpoint: string; revisionEndpointTemplate: string; total: number; limit: number; nextCursor: string | null; receipts: unknown[] } {
  if (!value || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return typeof page.enabled === 'boolean'
    && typeof page.configured === 'boolean'
    && typeof page.endpoint === 'string'
    && typeof page.revisionEndpointTemplate === 'string'
    && Number.isSafeInteger(page.total) && (page.total as number) >= 0
    && Number.isSafeInteger(page.limit) && (page.limit as number) >= 1 && (page.limit as number) <= 50
    && (page.nextCursor === null || typeof page.nextCursor === 'string' && page.nextCursor.length > 0 && page.nextCursor.length <= 4096)
    && Array.isArray(page.receipts) && page.receipts.length <= 20;
}
function isCatalogSourcePage(value: unknown): value is ZapierCatalogSourcePage {
  if (!isSourcePageBase(value)) return false;
  if (!hasExactFields(value, ['enabled', 'configured', 'endpoint', 'revisionEndpointTemplate', 'products', 'total', 'limit', 'nextCursor', 'receipts'])) return false;
  const page = value as ZapierCatalogSourcePage;
  if (!Array.isArray(page.products) || page.products.length > page.limit || page.products.length > page.total) return false;
  if (!page.products.every(entry => {
    if (!entry || typeof entry !== 'object' || !entry.product || typeof entry.product !== 'object') return false;
    const product = entry.product as Record<string, unknown>;
    return typeof product.id === 'string' && typeof product.name === 'string'
      && typeof product.category === 'string' && typeof product.color === 'string' && Array.isArray(product.tags)
      && Number.isSafeInteger(product.priceCents) && (product.priceCents as number) > 0 && typeof product.isSale === 'boolean'
      && Number.isSafeInteger(entry.revision) && entry.revision >= 0
      && (entry.lastSourceAt === null || typeof entry.lastSourceAt === 'string');
  })) return false;
  return new Set(page.products.map(entry => entry.product.id)).size === page.products.length;
}
function isStockSourcePage(value: unknown): value is ZapierStockSourcePage {
  if (!isSourcePageBase(value)) return false;
  if (!hasExactFields(value, ['enabled', 'configured', 'endpoint', 'revisionEndpointTemplate', 'rows', 'total', 'limit', 'nextCursor', 'receipts'])) return false;
  const page = value as ZapierStockSourcePage;
  if (!Array.isArray(page.rows) || page.rows.length > page.limit || page.rows.length > page.total) return false;
  if (!page.rows.every(row => Boolean(row && typeof row === 'object' && typeof row.productId === 'string' && typeof row.productName === 'string'
    && (row.locationId === 'ONLINE' || row.locationId === 'SF-STORE')
    && Number.isSafeInteger(row.quantity) && row.quantity >= 0
    && Number.isSafeInteger(row.revision) && row.revision >= 0
    && (row.lastSourceAt === null || typeof row.lastSourceAt === 'string')))) return false;
  return new Set(page.rows.map(row => rowKeyForValidation(row))).size === page.rows.length;
}
function rowKeyForValidation(row: { productId: string; locationId: string }): string {
  return row.productId + '\u0000' + row.locationId;
}
export async function getZapierCatalogSourcePage(input: SourcePageQuery = {}, signal?: AbortSignal) {
  const result = await request<ZapierCatalogSourcePage>('/catalog-source/page?' + sourcePageQuery(input), undefined, undefined, signal);
  if (!isCatalogSourcePage(result.data)) throw new ApiError('INVALID_RESPONSE', 'The paged catalog source returned an unreadable snapshot.');
  return result;
}
export async function getZapierStockSourcePage(input: StockSourcePageQuery = {}, signal?: AbortSignal) {
  const query = new URLSearchParams(sourcePageQuery(input));
  if (input.location && input.location !== 'all') query.set('location', input.location);
  if (input.outOfStock) query.set('outOfStock', 'true');
  const result = await request<ZapierStockSourcePage>('/stock-source/page?' + query, undefined, undefined, signal);
  if (!isStockSourcePage(result.data)) throw new ApiError('INVALID_RESPONSE', 'The paged stock source returned an unreadable snapshot.');
  return result;
}
export const getCatalog = () => request<Product[]>('/catalog');
export const getDashboard = () => request<DashboardMetrics>('/dashboard');
export const getRelationshipOutcomes = () => request<import('../contracts').RelationshipOutcomes>('/outcomes');
export const getCases = () => request<HumanCase[]>('/cases');
export function getCasesPage(input: { q?: string; status?: 'pending' | 'in_progress' | 'resolved' | 'open'; customerId?: string; id?: string; cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== '') query.set(key, String(value));
  query.set('limit', String(input.limit ?? 20));
  return request<import('../contracts/pagination').Page<HumanCase>>('/cases/page?' + query, undefined, undefined, signal);
}
export async function getCasePurchaseApproval(caseId: string, signal?: AbortSignal) {
  const result = await request<import('../contracts').FulfillmentApproval>('/cases/' + encodeURIComponent(caseId) + '/purchase-approval', undefined, undefined, signal);
  if (result.data.caseId !== caseId) throw new ApiError('INVALID_RESPONSE', 'The approval status did not match this fulfillment case.');
  return result;
}
export const getRun = (id: string) => request<AgentRun>('/runs/' + encodeURIComponent(id));
export const getPlaybooks = () => request<Playbook[]>('/playbooks');
export function getPlaybooksPage(input: { status?: 'proposed' | 'approved' | 'rejected'; sourceCaseId?: string; cursor?: string; limit?: number } = {}, signal?: AbortSignal) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== '') query.set(key, String(value));
  query.set('limit', String(input.limit ?? 20));
  return request<import('../contracts/pagination').Page<Playbook>>('/playbooks/page?' + query, undefined, undefined, signal);
}

export const previewCampaign = (input: { campaignId: string; customerId: string }) =>
  request<RecommendationSet>('/campaigns/preview', input);
export const getCampaignRecommendations = (campaignId: string, customerId: string) =>
  request<RecommendationSet>(
    '/campaigns/' + encodeURIComponent(campaignId) + '/recommendations?customerId=' + encodeURIComponent(customerId),
  );
export const launchCampaign = (input: { campaignId: string; idempotencyKey: string }) =>
  request<CampaignLaunchReceipt>('/campaigns/launch', input);
export const createConsent = (input: {
  customerId: string;
  productId: string;
  maxPriceCents: number;
  idempotencyKey: string;
}) => request<DemoPurchaseConsent>('/consents', input);
export const createOrder = (input: {
  customerId: string;
  productId: string;
  qty: number;
  authorizationToken: string;
  idempotencyKey: string;
}) => request<OrderAttempt>('/orders', input);
export const retryOrder = (input: {
  customerId: string;
  productId: string;
  qty: number;
  authorizationToken: string;
  idempotencyKey: string;
}) => request<OrderAttempt>('/simulations/retry', input);
export const resolveCase = (
  id: string,
  input: {
    operatorId: string;
    resolution: string;
    storeId: 'SF-STORE';
    evidence: string;
    idempotencyKey: string;
  },
) => request<HumanCase>('/cases/' + encodeURIComponent(id) + '/resolve', input);
export const approvePlaybook = (
  id: string,
  input: {
    approverId: string;
    decision: 'approve' | 'reject';
    notes: string;
    idempotencyKey: string;
  },
) => request<Playbook>('/playbooks/' + encodeURIComponent(id) + '/approve', input);

export type CustomerAgentView = { id: string; customerId: string; status: 'active'; createdAt: string };
export type CustomerBrainView = {
  agent: CustomerAgentView;
  profile: Customer;
  memories: { id: string; key: 'preferred_styles' | 'preferred_colors'; value: string[]; revision: number; createdAt: string }[];
  revision: number;
};
export type CustomerAgentTaskView = {
  id: string; agentId: string; customerId: string; kind: 'prepare_recommendations';
  state: 'queued' | 'running' | 'input_required' | 'canceled'; version: number;
  checkpoint: { step: 'queued' | 'profile_loaded' | 'proposals_ready'; brainRevision: number; proposals?: import('../contracts').PersonalAgentResponse };
  createdAt: string; updatedAt: string;
};
export type CustomerTaskSurface = import('../contracts').CustomerTaskSurfaceWire;
function customerAgentPath(path: string, customerId?: string): string {
  return customerId ? '/customers/' + encodeURIComponent(customerId) + '/agent' + path : '/customer-agent' + path;
}
export const bootstrapCustomerAgent = (idempotencyKey: string, customerId?: string) => request<CustomerAgentView>(customerAgentPath('/bootstrap', customerId), { idempotencyKey });
export const getCustomerBrain = (customerId?: string) => request<CustomerBrainView>(customerAgentPath('/brain', customerId));
export const createCustomerAgentTask = (idempotencyKey: string, customerId?: string) => request<CustomerAgentTaskView>(customerAgentPath('/tasks', customerId), { kind: 'prepare_recommendations', idempotencyKey });
export const getCustomerAgentTask = (id: string, customerId?: string) => request<CustomerAgentTaskView>(customerAgentPath('/tasks/' + encodeURIComponent(id), customerId));
export const advanceCustomerAgentTask = (id: string, expectedVersion: number, idempotencyKey: string, customerId?: string) => request<CustomerAgentTaskView>(customerAgentPath('/tasks/' + encodeURIComponent(id) + '/advance', customerId), { expectedVersion, idempotencyKey });
export const cancelCustomerAgentTask = (id: string, expectedVersion: number, idempotencyKey: string, customerId?: string) => request<CustomerAgentTaskView>(customerAgentPath('/tasks/' + encodeURIComponent(id) + '/cancel', customerId), { expectedVersion, idempotencyKey });
export const getCustomerTaskSurface = (id: string, customerId?: string) => request<CustomerTaskSurface>(customerAgentPath('/tasks/' + encodeURIComponent(id) + '/surface', customerId));
export const getCustomerOutreachDraft = (id: string, customerId?: string) => request<import('../contracts').CustomerOutreachDraft>(customerAgentPath('/tasks/' + encodeURIComponent(id) + '/outreach', customerId));
export const submitCustomerTaskAction = (taskId: string, input: import('./client/task-surface-action').CustomerTaskActionInput, customerId?: string) => request<CustomerAgentTaskView>(customerAgentPath('/tasks/' + encodeURIComponent(taskId) + '/actions', customerId), input);
export const getTelegramConfiguration = () => request<import('../contracts').LocalTelegramConnectionStatus>('/notifications/telegram/status');
export const sendTelegramOutreach = (taskId: string, expectedVersion: number, idempotencyKey: string, customerId?: string) => request<import('../contracts').LocalTelegramReceipt>(customerAgentPath('/tasks/' + encodeURIComponent(taskId) + '/outreach/telegram/send', customerId), { expectedVersion, idempotencyKey });
export const getTelegramOutreachDelivery = (taskId: string, receiptId: string, customerId?: string) => request<import('../contracts').LocalTelegramReceipt>(customerAgentPath('/tasks/' + encodeURIComponent(taskId) + '/outreach/telegram/delivery', customerId) + '?receiptId=' + encodeURIComponent(receiptId));
export const getTelegramOutreachPreview = (taskId: string, customerId?: string) => request<import('../contracts').LocalTelegramPreview>(customerAgentPath('/tasks/' + encodeURIComponent(taskId) + '/outreach/telegram/preview', customerId));
export async function getTelegramFeedbackRefreshes(customerId: string) {
  const result = await request<import('../contracts').TelegramFeedbackRefreshList>('/customers/' + encodeURIComponent(customerId) + '/telegram-feedback-refreshes');
  if (result.data.customerId !== customerId || !Array.isArray(result.data.commands) || result.data.commands.some((command) => command.customerId !== customerId)) throw new ApiError('INVALID_RESPONSE', 'Fresh recommendation history does not match this customer.');
  return result;
}
export async function releaseTelegramFeedbackRefresh(customerId: string, commandId: string, expectedVersion: number, idempotencyKey: string) {
  const result = await request<import('../contracts').TelegramFeedbackRefreshRelease>('/customers/' + encodeURIComponent(customerId) + '/telegram-feedback-refreshes/' + encodeURIComponent(commandId) + '/release', { expectedVersion, idempotencyKey });
  const { command, disposition } = result.data;
  if (!command || !disposition || command.customerId !== customerId || command.id !== commandId
    || command.origin !== 'fresh_request' || disposition.customerId !== customerId || disposition.commandId !== commandId
    || disposition.actorId !== 'manager_demo' || disposition.originalVersion !== expectedVersion
    || !command.disposition || command.disposition.id !== disposition.id
    || command.disposition.commandId !== commandId || command.disposition.customerId !== customerId
    || command.disposition.actorId !== 'manager_demo' || command.disposition.originalVersion !== expectedVersion) {
    throw new ApiError('INVALID_RESPONSE', 'The recommendation request disposition does not match this customer and request.');
  }
  return result;
}
export const getCustomerTaskReasoning = (taskId: string, customerId?: string) => request<import('../contracts').CustomerTaskReasoning>(customerAgentPath('/tasks/' + encodeURIComponent(taskId) + '/reasoning', customerId));
export const generateCustomerTaskReasoning = (taskId: string, expectedVersion: number, idempotencyKey: string, customerId?: string) => request<import('../contracts').CustomerTaskReasoning>(customerAgentPath('/tasks/' + encodeURIComponent(taskId) + '/reasoning', customerId), { expectedVersion, idempotencyKey });
export const getCustomerContext = (id: string) => request<import('../contracts').CustomerContextView>('/customers/' + encodeURIComponent(id) + '/context');
function relationshipWorkspaceScope(value: import('../contracts').RelationshipObjectiveWorkspace, customerId: string) {
  if (!value || value.customerId !== customerId || value.brain?.customer?.profile?.id !== customerId
    || value.objective && value.objective.customerId !== customerId
    || value.proposal && (value.proposal.customerId !== customerId || value.proposal.objectiveId !== value.objective?.id)
    || value.planner?.latestAttempt && (value.planner.latestAttempt.customerId !== customerId || value.planner.latestAttempt.objectiveId !== value.objective?.id)
    || value.planner?.latestPlan && (value.planner.latestPlan.customerId !== customerId || value.planner.latestPlan.objectiveId !== value.objective?.id)
    || [value.brain?.retrieval, value.planner?.latestPlan?.retrieval].some(retrieval => retrieval && (retrieval.customerId !== customerId || retrieval.items.some(item => item.scope.kind === 'customer' && item.scope.customerId !== customerId || item.authority !== 'context_only')))
    || !Array.isArray(value.history) || value.history.some(item => item.customerId !== customerId)
    || typeof value.runtime?.enabled !== 'boolean') throw new ApiError('INVALID_RESPONSE', 'The relationship snapshot does not match this customer.');
  if (value.execution) {
    const preview = value.execution.preview;
    if (typeof value.execution.enabled !== 'boolean' || !Array.isArray(value.execution.history)
      || preview && (preview.customerId !== customerId || preview.objectiveId !== value.objective?.id || preview.proposalId !== value.proposal?.id)
      || [value.execution.latest, ...value.execution.history].some(item => item && (item.grant.customerId !== customerId || item.grant.objectiveId !== value.objective?.id
        || item.receipt && (item.receipt.customerId !== customerId || item.receipt.grantId !== item.grant.id || item.receipt.objectiveId !== item.grant.objectiveId || item.receipt.proposalId !== item.grant.proposalId || item.receipt.caseId !== item.grant.caseId)
        || item.offer && (!item.receipt || item.offer.id !== item.receipt.offerId)))) throw new ApiError('INVALID_RESPONSE', 'The recovery execution snapshot does not match this customer and grant.');
  }
  return value;
}
export async function getRelationshipObjective(customerId: string, signal?: AbortSignal) {
  const result = await request<import('../contracts').RelationshipObjectiveWorkspace>('/customers/' + encodeURIComponent(customerId) + '/relationship-objective', undefined, undefined, signal);
  relationshipWorkspaceScope(result.data, customerId);
  return result;
}
export async function submitRelationshipObjective(customerId: string, command: import('../contracts').RelationshipObjectiveCommand) {
  const { action, ...fields } = command;
  let path = '/customers/' + encodeURIComponent(customerId) + '/relationship-objective';
  let body: unknown;
  if (action === 'start' || action === 'check') { path += '/' + action; body = fields; }
  else if (action === 'authorize_execution' || action === 'revoke_execution') { path += '/execution' + (action === 'revoke_execution' ? '/revoke' : ''); body = fields; }
  else if (action === 'planner_mode') { path += '/planner'; body = fields; }
  else if (action === 'reviewed' || action === 'dismissed') {
    const { proposalId, ...decision } = fields as Omit<Extract<import('../contracts').RelationshipObjectiveCommand, { action: 'reviewed' | 'dismissed' }>, 'action'>;
    path += '/proposals/' + encodeURIComponent(proposalId) + '/decision'; body = { ...decision, decision: action };
  } else { path += '/control'; body = { ...fields, action }; }
  const result = await request<import('../contracts').RelationshipObjectiveMutation>(path, body);
  const receipt = result.data?.receipt;
  if (!receipt || typeof receipt.id !== 'string' || !receipt.id.trim() || typeof receipt.objectiveId !== 'string' || !receipt.objectiveId.trim()
    || !Number.isSafeInteger(receipt.version) || receipt.version < 1 || typeof receipt.createdAt !== 'string' || !Number.isFinite(Date.parse(receipt.createdAt))
    || receipt.idempotencyKey !== command.idempotencyKey || receipt.customerId !== customerId || receipt.actorId !== command.expectedActorId || receipt.action !== action
    || 'objectiveId' in command && receipt.objectiveId !== command.objectiveId
    || action === 'planner_mode' && receipt.mode !== command.mode
    || (action === 'authorize_execution' || action === 'revoke_execution') && (receipt.version !== command.expectedVersion + 1 || typeof receipt.grantId !== 'string' || !receipt.grantId.trim() || typeof receipt.previewRevision !== 'string' || !receipt.previewRevision.trim() || !Number.isSafeInteger(receipt.grantVersion) || receipt.grantVersion! < 1)
    || action === 'authorize_execution' && (receipt.previewRevision !== command.expectedPreviewRevision || receipt.grantVersion !== 1)
    || action === 'revoke_execution' && (receipt.grantId !== command.grantId || receipt.grantVersion !== command.expectedGrantVersion + 1)) throw new ApiError('INVALID_RESPONSE', 'The saved relationship receipt does not match this request.');
  relationshipWorkspaceScope(result.data.workspace, customerId);
  if (action === 'authorize_execution' || action === 'revoke_execution') {
    const execution = result.data.workspace.execution;
    const grant = [execution?.latest, ...(execution?.history ?? [])].find(item => item?.grant.id === receipt.grantId)?.grant;
    if (grant && (grant.previewRevision !== receipt.previewRevision || grant.version < receipt.grantVersion! || grant.objectiveId !== command.objectiveId || grant.customerId !== customerId)
      || !grant && action === 'authorize_execution' && result.data.workspace.objective?.id === command.objectiveId && result.data.workspace.objective.version === receipt.version) throw new ApiError('INVALID_RESPONSE', 'The saved authorization receipt does not match its grant.');
  }
  return result;
}
export type KnowledgeCommand =
  | { action: 'propose'; input: import('../contracts').ProposeKnowledgeInput }
  | { action: 'correct'; noteId: string; scope: import('../contracts').KnowledgeScope; input: import('../contracts').CorrectKnowledgeInput }
  | { action: 'review'; noteId: string; revisionId: string; scope: import('../contracts').KnowledgeScope; input: import('../contracts').ReviewKnowledgeInput }
  | { action: 'retract'; noteId: string; scope: import('../contracts').KnowledgeScope; input: import('../contracts').RetractKnowledgeInput };
export const knowledgeScopeMatches = (a: import('../contracts').KnowledgeScope, b: import('../contracts').KnowledgeScope) => Boolean(a && b && a.kind === b.kind && (a.kind === 'business' || b.kind === 'customer' && a.customerId === b.customerId));
function knowledgeDetailScope(detail: import('../contracts').KnowledgeDetailWorkspace, noteId?: string, scope?: import('../contracts').KnowledgeScope) {
  if (!detail?.head || noteId && detail.head.id !== noteId || scope && !knowledgeScopeMatches(detail.head.scope, scope)
    || !Array.isArray(detail.history) || [detail.pendingRevision, detail.currentReviewedRevision, ...detail.history].some(item => item && (item.noteId !== detail.head.id || !knowledgeScopeMatches(item.scope, detail.head.scope) || item.authority !== 'context_only'))) throw new ApiError('INVALID_RESPONSE', 'The knowledge detail does not match this note and scope.');
}
export async function getKnowledge(scope: import('../contracts').KnowledgeScope, filter: 'all' | 'needs_review' | 'active', cursor?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ scope: scope.kind, filter, ...(scope.kind === 'customer' ? { customerId: scope.customerId } : {}), ...(cursor ? { cursor } : {}) });
  const result = await request<import('../contracts').KnowledgeListWorkspace>('/knowledge?' + query, undefined, undefined, signal);
  if (result.data?.scope !== scope.kind || result.data.filter !== filter || result.data.customerId !== (scope.kind === 'customer' ? scope.customerId : null) || !Array.isArray(result.data.heads) || result.data.heads.some(head => !knowledgeScopeMatches(head.scope, scope))) throw new ApiError('INVALID_RESPONSE', 'The knowledge list does not match this scope.');
  return result;
}
export async function getKnowledgeDetail(noteId: string, scope: import('../contracts').KnowledgeScope, beforeRevision?: number, signal?: AbortSignal) {
  const result = await request<import('../contracts').KnowledgeDetailWorkspace>('/knowledge/' + encodeURIComponent(noteId) + (beforeRevision ? '?beforeRevision=' + beforeRevision : ''), undefined, undefined, signal);
  knowledgeDetailScope(result.data, noteId, scope); return result;
}
export async function getKnowledgeSources(scope: import('../contracts').KnowledgeScope, cursor?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ scope: scope.kind, ...(scope.kind === 'customer' ? { customerId: scope.customerId } : {}), ...(cursor ? { cursor } : {}) });
  const result = await request<import('../contracts').KnowledgeSourceCatalog>('/knowledge/sources?' + query, undefined, undefined, signal);
  if (!knowledgeScopeMatches(result.data?.scope, scope) || !Array.isArray(result.data.sources) || result.data.sources.some(source => source.scope.kind !== 'business' && !knowledgeScopeMatches(source.scope, scope))) throw new ApiError('INVALID_RESPONSE', 'The source picker does not match this scope.');
  return result;
}
export async function submitKnowledge(command: KnowledgeCommand) {
  let path = '/knowledge';
  if (command.action !== 'propose') path += '/' + encodeURIComponent(command.noteId) + (command.action === 'correct' ? '/revisions' : command.action === 'retract' ? '/retract' : '/revisions/' + encodeURIComponent(command.revisionId) + '/review');
  const result = await request<import('../contracts').KnowledgeMutation>(path, command.input);
  const receipt = result.data?.receipt; const scope = command.action === 'propose' ? command.input.scope : command.scope;
  const expectedVersion = command.action === 'propose' ? 1 : command.input.expectedHeadVersion + 1;
  if (!receipt || [receipt.id, receipt.noteId, receipt.revisionId].some(id => typeof id !== 'string' || !id.trim()) || typeof receipt.createdAt !== 'string' || !Number.isFinite(Date.parse(receipt.createdAt)) || receipt.action !== command.action
    || receipt.actorId !== command.input.expectedActorId || receipt.idempotencyKey !== command.input.idempotencyKey || receipt.headVersion !== expectedVersion || !knowledgeScopeMatches(receipt.scope, scope)
    || command.action !== 'propose' && receipt.noteId !== command.noteId || command.action === 'review' && (receipt.revisionId !== command.revisionId || receipt.decision !== command.input.decision)
    || command.action !== 'review' && receipt.decision !== null || command.action === 'retract' && receipt.revisionId !== command.input.currentReviewedRevisionId) throw new ApiError('INVALID_RESPONSE', 'The saved knowledge receipt does not match this request.');
  knowledgeDetailScope(result.data.workspace, receipt.noteId, scope);
  if (!Number.isSafeInteger(result.data.workspace.head.version) || result.data.workspace.head.version < receipt.headVersion) throw new ApiError('INVALID_RESPONSE', 'The knowledge detail is older than its receipt.');
  return result;
}
export const getSkincareOverview = (options: import('../contracts/skincare-overview').SkincareOverviewOptions = {}) => {
  const params = new URLSearchParams();
  options.customerIds?.forEach(id => params.append('customerId', id));
  if (options.includePreviews === false) params.set('includePreviews', 'false');
  return request<import('../contracts/skincare-overview').BoundedSkincareOverview>('/demo/skincare/overview' + (params.size ? '?' + params.toString() : ''));
};
export const getSkincareContext = (customerId?: string) => request<import('../contracts').SkincareContext>('/demo/skincare/context' + (customerId ? '?customerId=' + encodeURIComponent(customerId) : ''));
export const getCustomerRecommendationPreview = (id: string) => request<import('../contracts').CustomerRecommendationPreview>('/customers/' + encodeURIComponent(id) + '/recommendation-preview');
export async function getCustomerRecommendationFeedback(customerId: string) {
  const result = await request<import('../contracts').RecommendationFeedbackWorkspace>('/customers/' + encodeURIComponent(customerId) + '/recommendation-feedback');
  if (result.data.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'The recommendation feedback does not match this customer.');
  return result;
}
export async function getZapierMerchantOrders(customerId: string) {
  const result = await request<import('../contracts').ZapierOrderSource>('/customers/' + encodeURIComponent(customerId) + '/merchant-orders');
  const source = result.data;
  if (source.customerId !== customerId || !Array.isArray(source.purchases) || !Array.isArray(source.receipts) || !Array.isArray(source.notifications) || [...source.purchases, ...source.receipts, ...source.notifications].some((entry) => entry.customerId !== customerId)) throw new ApiError('INVALID_RESPONSE', 'Merchant purchase records do not match this customer.');
  const shipment = source.shipmentDelays;
  if (shipment !== undefined && (!shipment || !Array.isArray(shipment.delays) || !Array.isArray(shipment.receipts)
    || shipment.delays.length > 20 || shipment.receipts.length > 20
    || [...shipment.delays, ...shipment.receipts].some((entry) => !entry || entry.customerId !== customerId))) throw new ApiError('INVALID_RESPONSE', 'Merchant shipment records do not match this customer.');
  return result;
}
export const getZapierCustomerSource = (customerId: string) => request<import('../contracts').ZapierCustomerSource>('/integrations/zapier?customerId=' + encodeURIComponent(customerId));
export const createCustomerContext = (input: import('../contracts').CustomerContextInput) => request<import('../contracts').CustomerContextView>('/customers', input);
export const updateCustomerContext = (id: string, input: import('../contracts').CustomerContextInput & { expectedRevision: number }) => request<import('../contracts').CustomerContextView>('/customers/' + encodeURIComponent(id) + '/context', input, 'PUT');

export const getWorkflowWorkspace = () => request<import('../contracts').WorkflowWorkspace>('/workflows');
function isTeamAccessMember(value: unknown): value is import('../contracts/team-access').TeamAccessMember {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const member = value as Record<string, unknown>;
  const fields = Object.keys(member);
  if (fields.length !== 6 || fields.some(field => !['actorId', 'role', 'enabled', 'version', 'createdAt', 'disabledAt'].includes(field))) return false;
  return (member.actorId === 'operator_demo' && member.role === 'operator'
    || member.actorId === 'manager_demo' && member.role === 'manager')
    && typeof member.enabled === 'boolean'
    && Number.isSafeInteger(member.version) && (member.version as number) >= 1
    && typeof member.createdAt === 'string' && Number.isFinite(Date.parse(member.createdAt))
    && (member.disabledAt === null || typeof member.disabledAt === 'string' && Number.isFinite(Date.parse(member.disabledAt)));
}

function isTeamAccessRoster(value: unknown): value is import('../contracts/team-access').TeamAccessRoster {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const roster = value as Record<string, unknown>;
  const fields = Object.keys(roster);
  if (fields.length !== 4 || fields.some(field => !['asOf', 'items', 'scope', 'mode'].includes(field))) return false;
  if (roster.scope !== 'single_workspace' || roster.mode !== 'hosted'
    || typeof roster.asOf !== 'string' || !Number.isFinite(Date.parse(roster.asOf))
    || !Array.isArray(roster.items) || roster.items.length > 2 || !roster.items.every(isTeamAccessMember)) return false;
  return new Set(roster.items.map(item => item.actorId)).size === roster.items.length;
}

export async function getTeamAccess(signal?: AbortSignal) {
  const result = await request<import('../contracts/team-access').TeamAccessRoster>('/team/access', undefined, undefined, signal);
  if (!isTeamAccessRoster(result.data)) throw new ApiError('INVALID_RESPONSE', 'The team access roster could not be verified.');
  return result;
}

export async function disableTeamAccess(input: import('../contracts/team-access').DisableTeamAccessInput, signal?: AbortSignal) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length !== 3 || Object.keys(input).some(field => !['actorId', 'expectedVersion', 'idempotencyKey'].includes(field))
    || input.actorId !== 'operator_demo' || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1
    || typeof input.idempotencyKey !== 'string' || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 160 || input.idempotencyKey !== input.idempotencyKey.trim()) {
    throw new ApiError('INVALID_INPUT', 'The team access request is invalid.');
  }
  const result = await request<import('../contracts/team-access').DisableTeamAccessReceipt>('/team/access/disable', input, undefined, signal);
  const receipt = result.data;
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw new ApiError('INVALID_RESPONSE', 'The team access receipt could not be verified.');
  const fields = Object.keys(receipt as Record<string, unknown>);
  if (fields.length !== 7 || fields.some(field => !['id', 'actorId', 'enabled', 'version', 'disabledAt', 'disabledBy', 'replayed'].includes(field))) throw new ApiError('INVALID_RESPONSE', 'The team access receipt could not be verified.');
  if (typeof receipt.id !== 'string' || !receipt.id.trim() || receipt.actorId !== input.actorId
    || receipt.enabled !== false || !Number.isSafeInteger(receipt.version) || receipt.version !== input.expectedVersion + 1
    || typeof receipt.disabledAt !== 'string' || !Number.isFinite(Date.parse(receipt.disabledAt))
    || receipt.disabledBy !== 'manager_demo' || typeof receipt.replayed !== 'boolean') {
    throw new ApiError('INVALID_RESPONSE', 'The team access receipt could not be verified.');
  }
  return result;
}
export const keepWorkflowProposalPaused = (id: import('../contracts').WorkflowId, input: { expectedRevision: number; idempotencyKey: string }) => request<import('../contracts').WorkflowProposalDecision>('/workflows/' + encodeURIComponent(id) + '/proposal-decisions', input);
export const activateWorkflowProposal = (id: import('../contracts').WorkflowId, input: { expectedRevision: number; idempotencyKey: string }) => request<import('../contracts').WorkflowProposalActivationCommand>('/workflows/' + encodeURIComponent(id) + '/proposal-activations', input);
export const getWorkflowProposalActivationOutcome = (id: import('../contracts').WorkflowId, input: { expectedRevision: number; idempotencyKey: string }) => request<{ command: import('../contracts').WorkflowProposalActivationCommand | null }>('/workflows/' + encodeURIComponent(id) + '/proposal-activations/outcome?expectedRevision=' + input.expectedRevision + '&idempotencyKey=' + encodeURIComponent(input.idempotencyKey));
export const updateWorkflowDefinition = (id: import('../contracts').WorkflowId, input: { expectedRevision: number; enabled: boolean; idempotencyKey: string }) => request<import('../contracts').WorkflowDefinition>('/workflows/' + encodeURIComponent(id), input, 'PUT');
export const enqueueCustomerExperience = (input: { customerId: string; idempotencyKey: string; expectedActorId: 'operator_demo' | 'manager_demo' }) => request<import('../contracts').CustomerExperience>('/customer-experiences', input);
export const getCustomerExperiences = (customerId?: string) => request<import('../contracts').CustomerExperienceList>('/customer-experiences' + (customerId ? '?customerId=' + encodeURIComponent(customerId) : ''));
export const getCustomerExperience = (id: string) => request<import('../contracts').CustomerExperience>('/customer-experiences/' + encodeURIComponent(id));
export const getShipmentRecoveryPreview = (customerId: string) => request<import('../contracts').ShipmentRecoveryPreview>('/workflows/shipment_recovery/preview?customerId=' + encodeURIComponent(customerId));

export const getWorkflowJobs = () => request<import('../contracts').WorkflowJobList>('/workflow-jobs');
export const getWorkflowJob = (id: string) => request<import('../contracts').WorkflowJobDetail>('/workflow-jobs/' + encodeURIComponent(id));
export const retryWorkflowJob = (id: string, input: { expectedVersion: number; idempotencyKey: string }) => request<import('../contracts').WorkflowJobDetail>('/workflow-jobs/' + encodeURIComponent(id) + '/retry', input);
export const cancelWorkflowJob = (id: string, input: { expectedVersion: number; idempotencyKey: string }) => request<import('../contracts').WorkflowJobDetail>('/workflow-jobs/' + encodeURIComponent(id) + '/cancel', input);

export const getRecoveryCases = (customerId?: string) => request<import('../contracts').RecoveryCaseList>('/recovery-cases' + (customerId ? '?customerId=' + encodeURIComponent(customerId) : ''));
export const getRecoveryCase = (id: string) => request<import('../contracts').RecoveryCaseDetail>('/recovery-cases/' + encodeURIComponent(id));
export const reportRecoveryCase = (input: { orderId: string; delayEvidence: string; idempotencyKey: string }) => request<import('../contracts').RecoveryCaseDetail>('/recovery-cases', input);
export const proposeRecoveryOffer = (id: string, input: { productId: string; expectedVersion: number; idempotencyKey: string }) => request<import('../contracts').RecoveryCaseDetail>('/recovery-cases/' + encodeURIComponent(id) + '/proposals', input);
export const decideRecoveryOffer = (id: string, input: { decision: 'approve' | 'reject'; expectedVersion: number; reviewNotes: string; idempotencyKey: string }) => request<import('../contracts').RecoveryCaseDetail>('/recovery-offers/' + encodeURIComponent(id) + '/decision', input);
export const revokeRecoveryOffer = (id: string, input: { expectedVersion: number; reviewNotes: string; idempotencyKey: string }) => request<import('../contracts').RecoveryCaseDetail>('/recovery-offers/' + encodeURIComponent(id) + '/revoke', input);
