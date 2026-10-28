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
  { id: 'operator_demo', label: 'Demo operator', role: 'Operator' },
  { id: 'manager_demo', label: 'Demo manager', role: 'Manager' },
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

export function isSentCampaignConflict(error: unknown, campaignId: string): error is ApiError {
  if (!(error instanceof ApiError) || error.code !== 'CONFLICT') return false;
  if (!error.details || typeof error.details !== 'object') return false;
  const details = error.details as Record<string, unknown>;
  return details.campaignStatus === 'sent' && details.campaignId === campaignId;
}

export type ApiResponse<T> = { data: T; dataMode: DataMode };

async function request<T>(path: string, input?: unknown): Promise<ApiResponse<T>> {
  let response: Response;
  try {
    response = await fetch('/api/v1' + path, {
      method: input === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      ...(input === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Could not reach the local demo server. Check that it is running and try again.');
  }

  let result: Result<T>;
  try {
    result = (await response.json()) as Result<T>;
  } catch {
    throw new ApiError('INVALID_RESPONSE', 'The local demo server returned an unreadable response.');
  }

  if (!result || typeof result !== 'object' || !('ok' in result)) {
    throw new ApiError('INVALID_RESPONSE', 'The local demo server returned an unexpected response.');
  }
  if (!result.ok) throw new ApiError(result.error.code, result.error.message, result.error.details);
  if (!response.ok) throw new ApiError('HTTP_ERROR', 'The local demo server could not complete the request.');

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

export const selectDemoPersona = (persona: DemoPersona) =>
  request<DemoSessionInfo>('/demo/session', { persona });
export const getCustomers = () => request<Customer[]>('/customers');
export const getCustomer = (id: string) => request<Customer>('/customers/' + encodeURIComponent(id));
export const getCatalog = () => request<Product[]>('/catalog');
export const getDashboard = () => request<DashboardMetrics>('/dashboard');
export const getCases = () => request<HumanCase[]>('/cases');
export const getRun = (id: string) => request<AgentRun>('/runs/' + encodeURIComponent(id));
export const getPlaybooks = () => request<Playbook[]>('/playbooks');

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
