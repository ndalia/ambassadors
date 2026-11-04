import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/server/errors';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), task: vi.fn(), brain: vi.fn(), customer: vi.fn(), catalogByIds: vi.fn(), generate: vi.fn() }));
vi.mock('../../src/server/db', () => ({ rpc: mocks.rpc, ORG_ID: 'northline' }));
vi.mock('../../src/server/agents/customer-agent', () => ({ getTask: mocks.task, getBrain: mocks.brain }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.customer, getCatalogWithStockByIds: mocks.catalogByIds }));
vi.mock('../../src/server/agents/openai-reasoning', () => ({ generateOpenAIReasoning: mocks.generate }));
import { generateTaskReasoning } from '../../src/server/agents/task-reasoning';
const taskId = 'decefd59-cc45-4e27-9175-d0f43339b9f3';
const principal = { actorId: 'maya', customerId: 'maya', orgId: 'northline' as const, role: 'customer' as const, expiresAt: Date.now() + 60000 };
const task = { id: taskId, customerId: 'maya', version: 2, state: 'input_required', stale: false, brainRevision: 0, memoryConsentId: null,
  checkpoint: { step: 'proposals_ready', proposals: { proposals: [{ productId: 'denim', priceCents: 8900, rationale: 'A saved style match.' }] } } };
const result = { summary: 'Selected using the consented style preference.', topProductId: 'denim', message: 'Maya, review Wide Leg Denim at $89.00. Separate purchase approval is required.',
  candidateRationales: [{ productId: 'denim', priceCents: 8900, rationale: 'Matches wide-leg preferences.' }],
  metadata: { model: 'gpt-5.4-mini', responseId: 'resp_test', inputTokens: 100, outputTokens: 50 } };
const receipt = { id: '6a55ec13-33db-427b-b39f-611ed9368669', taskId, taskVersion: 2, customerId: 'maya',
  status: 'generating', createdAt: '2026-10-28T00:00:00Z', updatedAt: '2026-10-28T00:00:00Z', newlyReserved: true };
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('OPENAI_API_KEY', 'test-key-never-used');
  mocks.task.mockResolvedValue(task);
  mocks.brain.mockResolvedValue({ agent: { brainRevision: 0 }, memoryConsentId: null, memories: [] });
  mocks.customer.mockResolvedValue({ id: 'maya', name: 'Maya Chen', consented: true, preferredStyles: ['wide-leg'], preferredColors: ['navy'], budgetCents: 15000 });
  mocks.catalogByIds.mockResolvedValue([{ product: { id: 'denim', name: 'Wide Leg Denim', priceCents: 8900, color: 'navy', tags: ['wide-leg'] }, onlineQty: 0, storeQty: 3 }]);
  mocks.generate.mockResolvedValue(result);
  mocks.rpc.mockImplementation(async (name, args) => name.endsWith('_reserve') ? receipt : { ...receipt, status: args.p_status,
    ...(args.p_result ? { result: args.p_result } : {}), ...(args.p_error_code ? { errorCode: args.p_error_code } : {}), newlyReserved: false });
});
afterEach(() => vi.unstubAllEnvs());
const input = { expectedVersion: 2, idempotencyKey: 'model-task-test-001' };

describe('bounded persisted task reasoning', () => {
  it('reserves before the model call and commits a current validated result', async () => {
    const saved = await generateTaskReasoning(principal, taskId, input);
    expect(saved).toMatchObject({ status: 'ready', result });
    expect(saved).not.toHaveProperty('newlyReserved');
    expect(mocks.rpc.mock.invocationCallOrder[0]).toBeLessThan(mocks.generate.mock.invocationCallOrder[0]);
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ candidates: [expect.objectContaining({ productId: 'denim', priceCents: 8900 })] }));
    expect(mocks.catalogByIds.mock.calls.map(([ids]) => ids)).toEqual([['denim'], ['denim']]);
  });
  it('preserves a ready provider receipt before a lost workflow lease halts continuation', async () => {
    const afterEffect = vi.fn(async () => { throw new AppError('CONFLICT', 'Workflow lease lost.'); });
    await expect(generateTaskReasoning(principal, taskId, input, { afterEffect })).rejects.toMatchObject({ code: 'CONFLICT' });
    const settlements = mocks.rpc.mock.calls.filter(call => call[0] === 'ambassadors_local_reasoning_settle');
    expect(settlements).toHaveLength(1); expect(settlements[0]?.[1]).toMatchObject({ p_status: 'ready', p_result: result });
    expect(mocks.rpc.mock.invocationCallOrder.at(-1)).toBeLessThan(afterEffect.mock.invocationCallOrder[0]!);
  });
  it('replays persisted outcomes without another provider request', async () => {
    mocks.rpc.mockResolvedValue({ ...receipt, status: 'ready', result, newlyReserved: false });
    expect((await generateTaskReasoning(principal, taskId, input)).status).toBe('ready');
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it('fails visibly when the model changes authoritative prices', async () => {
    mocks.generate.mockResolvedValue({ ...result, candidateRationales: [{ ...result.candidateRationales[0], priceCents: 1 }] });
    expect((await generateTaskReasoning(principal, taskId, input)).status).toBe('failed');
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_reasoning_settle', expect.objectContaining({ p_result: null, p_status: 'failed' }));
  });
  it('settles known unsafe model output as failed with its safe category', async () => {
    mocks.generate.mockRejectedValue(new AppError('INVALID_INPUT', 'OpenAI reasoning could not be completed.', { reason: 'unsafe_generated_prose' }));
    const outcome = await generateTaskReasoning(principal, taskId, input);
    expect(outcome).toMatchObject({ status: 'failed', errorCode: 'OPENAI_UNSAFE_GENERATED_PROSE' });
    expect(mocks.rpc).toHaveBeenLastCalledWith('ambassadors_local_reasoning_settle', expect.objectContaining({ p_status: 'failed',
      p_error_code: 'OPENAI_UNSAFE_GENERATED_PROSE', p_result: null }));
  });
  it('keeps a provider transport failure unknown', async () => {
    mocks.generate.mockRejectedValue(new AppError('INTERNAL_ERROR', 'OpenAI reasoning could not be completed.', { reason: 'provider_request_failed' }));
    const outcome = await generateTaskReasoning(principal, taskId, input);
    expect(outcome).toMatchObject({ status: 'unknown', errorCode: 'OPENAI_RESULT_UNKNOWN' });
  });
  it('records a candidate reference mismatch as known invalid model output', async () => {
    mocks.generate.mockRejectedValue(new AppError('INVALID_INPUT', 'Invalid output.', { reason: 'candidate_reference_mismatch' }));
    expect(await generateTaskReasoning(principal, taskId, input)).toMatchObject({ status: 'failed', errorCode: 'OPENAI_CANDIDATE_REFERENCE_MISMATCH' });
  });
  it('rechecks the task before commit and performs no fallback on changed state', async () => {
    mocks.task.mockResolvedValueOnce(task).mockResolvedValue({ ...task, version: 3 });
    const outcome = await generateTaskReasoning(principal, taskId, input);
    expect(outcome).toMatchObject({ status: 'failed', errorCode: 'TASK_CHANGED' });
  });
  it('requires configuration and rejects a stale requested version before model I/O', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    await expect(generateTaskReasoning(principal, taskId, input)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    vi.stubEnv('OPENAI_API_KEY', 'test-key-never-used');
    await expect(generateTaskReasoning(principal, taskId, { ...input, expectedVersion: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(mocks.generate).not.toHaveBeenCalled();
  });
});
