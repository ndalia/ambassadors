import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getTask: vi.fn(), getBrain: vi.fn(), getCustomer: vi.fn(), getCatalogWithStockByIds: vi.fn(), reasoning: vi.fn() }));
vi.mock('../../src/server/agents/customer-agent', () => ({ getTask: mocks.getTask, getBrain: mocks.getBrain }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.getCustomer, getCatalogWithStockByIds: mocks.getCatalogWithStockByIds }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getOptionalTaskReasoning: mocks.reasoning }));
import { getCustomerOutreach } from '../../src/server/agents/customer-outreach';

const principal = { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const task = { id: 'task-id', customerId: 'maya', state: 'input_required', version: 2, brainRevision: 0, memoryConsentId: null,
  stale: false, checkpoint: { step: 'proposals_ready', proposals: { proposals: [{ productId: 'denim', priceCents: 8900, rationale: 'Recommended because it matches your wide-leg style.' }] } } };
const customer = { id: 'maya', name: 'Maya Chen', consented: true, preferredStyles: ['wide-leg'], preferredColors: ['cream'], budgetCents: 15000 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getTask.mockResolvedValue(task);
  mocks.getBrain.mockResolvedValue({ agent: { brainRevision: 0 }, memoryConsentId: null, memories: [] });
  mocks.getCustomer.mockResolvedValue(customer);
  mocks.getCatalogWithStockByIds.mockResolvedValue([{ product: { id: 'denim', name: 'Wide Leg Denim', priceCents: 8900 }, onlineQty: 0, storeQty: 3 }]);
  mocks.reasoning.mockResolvedValue(null);
  vi.stubEnv('OPENAI_API_KEY', '');
});
afterEach(() => vi.unstubAllEnvs());

describe('personalized outreach from persisted tasks', () => {
  it('creates a draft with authoritative price, task provenance and explicit unsent state', async () => {
    const result = await getCustomerOutreach(principal, task.id);
    expect(result).toMatchObject({ taskId: task.id, version: 2, customerId: 'maya', state: 'draft', channel: 'sms',
      analysis: { productId: 'denim', priceCents: 8900, preferredStyles: ['wide-leg'], budgetCents: 15000 },
      delivery: { state: 'not_configured' } });
    expect(result.message).toContain('Hi Maya');
    expect(result.message).toContain('Wide Leg Denim ($89.00)');
    expect(result.message).toContain(task.checkpoint.proposals.proposals[0].rationale);
    expect(mocks.getCatalogWithStockByIds).toHaveBeenCalledExactlyOnceWith(['denim']);
  });

  it('rejects stale analysis and unfinished tasks', async () => {
    for (const change of [{ stale: true }, { brainRevision: 4 }, { state: 'running' }]) {
      mocks.getTask.mockResolvedValue({ ...task, ...change });
      await expect(getCustomerOutreach(principal, task.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    expect(mocks.getCatalogWithStockByIds).not.toHaveBeenCalled();
  });

  it('rechecks consent and current product availability instead of showing obsolete offers', async () => {
    mocks.getCustomer.mockResolvedValue({ ...customer, consented: false });
    await expect(getCustomerOutreach(principal, task.id)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    mocks.getCustomer.mockResolvedValue(customer);
    mocks.getCatalogWithStockByIds.mockResolvedValue([{ product: { id: 'denim', priceCents: 9900 }, onlineQty: 3, storeQty: 3 }]);
    await expect(getCustomerOutreach(principal, task.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    mocks.getCatalogWithStockByIds.mockResolvedValue([{ product: { id: 'denim', priceCents: 8900 }, onlineQty: 0, storeQty: 0 }]);
    await expect(getCustomerOutreach(principal, task.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('shows the exact persisted model message and never falls back after a model request', async () => {
    mocks.reasoning.mockResolvedValue({ status: 'ready', result: { topProductId: 'denim', message: 'Persisted model-backed message.',
      candidateRationales: [{ productId: 'denim', priceCents: 8900, rationale: 'Persisted model fit summary.' }] } });
    expect(await getCustomerOutreach(principal, task.id)).toMatchObject({ message: 'Persisted model-backed message.', analysis: { rationale: 'Persisted model fit summary.' } });
    for (const status of ['generating', 'failed', 'unknown']) {
      mocks.reasoning.mockResolvedValue({ status });
      await expect(getCustomerOutreach(principal, task.id)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
    }
    mocks.reasoning.mockResolvedValue(null);
    vi.stubEnv('OPENAI_API_KEY', 'configured-key-never-used');
    await expect(getCustomerOutreach(principal, task.id)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' });
  });
});
