import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), create: vi.fn(), advance: vi.fn(), task: vi.fn(), reasoning: vi.fn(), generate: vi.fn(), preview: vi.fn(), send: vi.fn(), contact: vi.fn(), status: vi.fn(), factories: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: m.rpc }));
vi.mock('../../src/server/agents/customer-agent', () => ({ createTask: m.create, advanceTask: m.advance, getTask: m.task }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getOptionalTaskReasoning: m.reasoning, generateTaskReasoning: m.generate }));
vi.mock('../../src/server/notifications/telegram-contacts', () => ({ resolveTelegramContact: m.contact }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: (options?: unknown) => { m.factories(options); return { getStatus: m.status, getPreview: m.preview, send: m.send }; } }));
import { AppError } from '../../src/server/errors';
import { issueSession } from '../../src/server/auth';
import { processNextCustomerExperience } from '../../src/server/customer-experiences';
import { GET as list, POST as enqueue } from '../../src/app/api/v1/customer-experiences/route';
import { GET as detail } from '../../src/app/api/v1/customer-experiences/[id]/route';
import { POST as legacy } from '../../src/app/api/v1/workflows/promotion_recommendations/run/route';

const origin = 'http://127.0.0.1:3000';
const id = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const reasoningId = '33333333-3333-4333-8333-333333333333';
const contactId = '44444444-4444-4444-8444-444444444444';
const deliveryId = '55555555-5555-4555-8555-555555555555';
const digest = createHash('sha256').update('unit-telegram-token').digest('hex');
const command = { id, customerId: 'maya', customerName: 'Maya', state: 'running', step: 'preparing', version: 2, attempt: 1, reasonCode: null,
  effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null,
  createdAt: '2026-10-29T10:00:00Z', updatedAt: '2026-10-29T10:00:00Z', expiresAt: '2026-10-29T10:15:00Z' };
const ready = { id: reasoningId, status: 'ready', taskVersion: 2, result: { candidateRationales: [{ productId: 'one' }] } };
const task = { id: taskId, state: 'input_required', version: 2, stale: false, checkpoint: { step: 'proposals_ready' } };
function req(path: string, persona = 'manager_demo', method = 'GET', payload?: unknown, headers: Record<string, string> = {}) {
  return new Request(origin + path, { method, headers: { cookie: issueSession(persona).cookie.split(';')[0]!, ...(method === 'POST' ? { origin, 'content-type': 'application/json' } : {}), ...headers },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
}
beforeEach(() => {
  vi.resetAllMocks(); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true');
  vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin); vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'a'.repeat(48));
  vi.stubEnv('OPENAI_API_KEY', 'unit-test-key'); vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit-telegram-token');
  m.status.mockReturnValue({ enabled: true, configured: true });
  m.contact.mockResolvedValue({ id: contactId, revision: 1, purpose: 'transactional_and_proactive', botDigest: digest });
  m.create.mockResolvedValue(task); m.task.mockResolvedValue(task); m.reasoning.mockResolvedValue(ready);
  m.preview.mockResolvedValue({ productCards: [{ productId: 'one' }] }); m.send.mockResolvedValue({ id: deliveryId, status: 'accepted' });
});
afterEach(() => vi.unstubAllEnvs());
function setupWorker(checkpoint: Record<string, unknown> = {}, guardStates: string[] = []) {
  let claim: any;
  m.rpc.mockImplementation(async (name: string, args: any) => {
    if (name.endsWith('_claim')) return claim = { command: { ...command }, owner: args.p_owner, fence: 1, leaseExpiresAt: '2026-10-29T10:02:00Z',
      contactId, contactRevision: 1, contactPurpose: 'transactional_and_proactive', botDigest: digest,
      taskKey: `customer-experience-task-${id}`, reasoningKey: `customer-experience-model-${id}`, deliveryKey: `customer-experience-send-${id}`, checkpoint: { ...checkpoint } };
    if (name.endsWith('_guard')) { const state = guardStates.shift(); if (state) claim = { ...claim, command: { ...claim.command, state }, leaseExpiresAt: null }; return claim; }
    if (name.endsWith('_checkpoint')) { claim = { ...claim, checkpoint: { ...claim.checkpoint, ...args.p_checkpoint } }; return claim; }
    if (name.endsWith('_finish')) return { ...command, state: args.p_state, reasonCode: args.p_reason, step: 'done' };
    throw new Error(name);
  });
}
describe('durable customer experience API', () => {
  it('enqueues only a persisted command with server-derived actor and transport identity', async () => {
    m.rpc.mockResolvedValue({ ...command, state: 'queued' });
    const response = await enqueue(req('/api/v1/customer-experiences', 'operator_demo', 'POST', { customerId: 'maya', idempotencyKey: 'experience-key-001', expectedActorId: 'operator_demo' }));
    expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_experience_enqueue', { p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya', p_key: 'experience-key-001', p_transport_enabled: true, p_bot_digest: digest });
    expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('persists disabled decisions and keeps metadata readable while transport is off', async () => {
    m.status.mockReturnValue({ enabled: false, configured: false }); vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    m.rpc.mockResolvedValueOnce({ ...command, state: 'skipped', reasonCode: 'TRANSPORT_DISABLED' });
    expect((await enqueue(req('/api/v1/customer-experiences', 'manager_demo', 'POST', { customerId: 'maya', idempotencyKey: 'disabled-key-001', expectedActorId: 'manager_demo' }))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_experience_enqueue', expect.objectContaining({ p_transport_enabled: false, p_bot_digest: null }));
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', commands: [{ ...command, chatId: 'private', botToken: 'private' }], total: 51, limit: 50, owner: 'private' });
    const response = await list(req('/api/v1/customer-experiences?customerId=maya'));
    expect(response.status).toBe(200); const result = await response.json(); expect(result.data.total).toBe(51); expect(JSON.stringify(result)).not.toContain('private');
  });
  it('enforces staff, same-origin and strict input before persistence', async () => {
    for (const payload of [{ customerId: 'maya', idempotencyKey: 'valid-key', expectedActorId: 'manager_demo', entryPoint: 'agent_lab' }, { customerId: 'maya', idempotencyKey: 'valid-key', expectedActorId: 'manager_demo', actorId: 'manager_demo' }, { customerId: '', idempotencyKey: 'valid-key', expectedActorId: 'manager_demo' }, { customerId: 'maya', idempotencyKey: 'valid-key' }, { customerId: 'maya', idempotencyKey: 'valid-key', expectedActorId: 'maya' }]) {
      expect((await enqueue(req('/api/v1/customer-experiences', 'manager_demo', 'POST', payload))).status).toBe(400);
    }
    const body = { customerId: 'maya', idempotencyKey: 'experience-key-001', expectedActorId: 'manager_demo' };
    expect((await enqueue(req('/api/v1/customer-experiences', 'maya', 'POST', body))).status).toBe(403);
    expect((await enqueue(req('/api/v1/customer-experiences', 'manager_demo', 'POST', body, { origin: 'https://evil.invalid' }))).status).toBe(403);
    expect((await list(req('/api/v1/customer-experiences', 'maya'))).status).toBe(403);
    for (const query of ['?customerId=maya&customerId=maya', '?limit=50', '?customerId=', '?entryPoint=agent_lab']) expect((await list(req('/api/v1/customer-experiences' + query))).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([['operator_demo', 'manager_demo'], ['manager_demo', 'operator_demo']] as const)('rejects expected %s with signed-in %s before inspecting transport or persisting', async (expectedActorId, signedInActor) => {
    const response = await enqueue(req('/api/v1/customer-experiences', signedInActor, 'POST', { customerId: 'maya', idempotencyKey: 'actor-bound-key', expectedActorId }));
    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatchObject({ code: 'UNAUTHORIZED', details: { reason: 'WORKSPACE_ACTOR_CHANGED' } });
    expect(m.factories).not.toHaveBeenCalled(); expect(m.status).not.toHaveBeenCalled(); expect(m.rpc).not.toHaveBeenCalled();
    expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('validates persisted scope, finite reasons and detail identity', async () => {
    const params = { params: Promise.resolve({ id }) };
    for (const bad of [{ ...command, id: taskId }, { ...command, reasonCode: 'UNRECOGNIZED' }, { ...command, attempt: -1 }]) {
      m.rpc.mockResolvedValueOnce(bad); expect((await detail(req(`/api/v1/customer-experiences/${id}`), params)).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', commands: [{ ...command, customerId: 'jordan' }], total: 1, limit: 50 });
    expect((await list(req('/api/v1/customer-experiences?customerId=maya'))).status).toBe(500);
  });
  it('retires the old terminal promotion route with an explicit migration error', async () => {
    const response = await legacy(req('/api/v1/workflows/promotion_recommendations/run', 'manager_demo', 'POST', { customerId: 'maya', idempotencyKey: 'experience-key-001' }));
    expect(response.status).toBe(503); expect((await response.json()).error).toMatchObject({ code: 'NOT_CONFIGURED', message: expect.stringContaining('/api/v1/customer-experiences') });
    expect(m.rpc).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('returns only the active command identity from an active-key conflict', async () => {
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', JSON.stringify({ reason: 'CUSTOMER_EXPERIENCE_ACTIVE', commandId: id, privateContact: 'hidden' })));
    const response = await enqueue(req('/api/v1/customer-experiences', 'manager_demo', 'POST', { customerId: 'maya', idempotencyKey: 'new-key-001', expectedActorId: 'manager_demo' }));
    expect(response.status).toBe(409); expect((await response.json()).error).toEqual({ code: 'CONFLICT', message: 'This customer already has an active or unresolved experience.', details: { reason: 'CUSTOMER_EXPERIENCE_ACTIVE', commandId: id } });
  });
});
describe('durable customer experience worker', () => {
  it('prepares canonical work with stable keys and checkpoints before provider effects', async () => {
    setupWorker(); m.reasoning.mockResolvedValue(null); m.generate.mockResolvedValue(ready);
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'accepted' });
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'maya' }), { kind: 'prepare_recommendations', idempotencyKey: `customer-experience-task-${id}` });
    expect(m.generate).toHaveBeenCalledWith(expect.anything(), taskId, { expectedVersion: 2, idempotencyKey: `customer-experience-model-${id}` }, expect.objectContaining({ beforeEffect: expect.any(Function), afterEffect: expect.any(Function) }));
    const checkpoints = m.rpc.mock.calls.filter(call => call[0].endsWith('_checkpoint')).map(call => call[1].p_checkpoint);
    expect(checkpoints).toContainEqual({ modelStarted: true }); expect(checkpoints).toContainEqual({ deliveryStarted: true, requiredProductIds: ['one'] });
    expect(m.send).toHaveBeenCalledWith(expect.any(Request), taskId, { expectedVersion: 2, idempotencyKey: `customer-experience-send-${id}` });
  });
  it('resumes safe preparation and reuses genuine ready reasoning without a new model call', async () => {
    setupWorker({ taskId, taskVersion: 2, modelStarted: true, reasoningReceiptId: reasoningId });
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'accepted' });
    expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).toHaveBeenCalledOnce();
  });
  it.each([null, { ...ready, status: 'generating', result: undefined }, { ...ready, status: 'unknown', result: undefined }])('never repeats an uncertain model effect: %j', async receipt => {
    setupWorker({ taskId, taskVersion: 2, modelStarted: true }); m.reasoning.mockResolvedValue(receipt);
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'needs_attention' });
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('uses stable version keys when recovering task preparation', async () => {
    setupWorker(); m.create.mockResolvedValue({ ...task, state: 'queued', version: 0 }); m.task.mockResolvedValue({ ...task, state: 'queued', version: 0 });
    m.advance.mockResolvedValueOnce({ ...task, state: 'running', version: 1 }).mockResolvedValueOnce(task);
    await processNextCustomerExperience();
    expect(m.advance.mock.calls.map(call => call[2].idempotencyKey)).toEqual([`customer-experience-task-${id}-advance-0`, `customer-experience-task-${id}-advance-1`]);
  });
  it('reads current canonical work after interruption before saving the task checkpoint', async () => {
    setupWorker(); m.create.mockResolvedValue({ ...task, state: 'queued', version: 0 });
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'accepted' });
    expect(m.task).toHaveBeenCalledWith(expect.anything(), taskId); expect(m.advance).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_experience_checkpoint', expect.objectContaining({ p_checkpoint: { taskId, taskVersion: 2 } }));
  });
  it('keeps a late-ready model eligible for exact recovery after an after-effect interruption', async () => {
    setupWorker(); m.reasoning.mockResolvedValue(null); m.generate.mockRejectedValueOnce(new Error('Guard failed after ready receipt was saved'));
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'needs_attention' });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_experience_finish', expect.objectContaining({ p_reason: 'PROVIDER_OUTCOME_UNKNOWN' }));
    setupWorker({ taskId, taskVersion: 2, modelStarted: true, reasoningReceiptId: reasoningId }); m.reasoning.mockResolvedValue(ready);
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'accepted' });
    expect(m.generate).toHaveBeenCalledOnce(); expect(m.send).toHaveBeenCalledOnce();
  });
  it('reconciles completed historical delivery without requiring current task or transport', async () => {
    setupWorker({ deliveryStarted: true, taskId, taskVersion: 2, reasoningReceiptId: reasoningId, requiredProductIds: ['one'] });
    m.status.mockReturnValue({ enabled: false, configured: false });
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'accepted' });
    expect(m.task).not.toHaveBeenCalled(); expect(m.reasoning).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('leaves partial card ambiguity for investigation without resending', async () => {
    setupWorker({ deliveryStarted: true, taskId, taskVersion: 2, reasoningReceiptId: reasoningId, requiredProductIds: ['one'] });
    const normal = m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation((name, args) => name.endsWith('_finish') && args.p_state === 'accepted' ? Promise.reject(new AppError('CONFLICT', 'Partial proof')) : normal(name, args));
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'needs_attention' });
    expect(m.send).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled();
  });
  it.each(['skipped', 'needs_attention', 'accepted'])('stops when SQL settles the command as %s', async state => {
    setupWorker({}, [state]);
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state });
    expect(m.create).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'rotated', 'contact'] as const)('blocks new effects after a transport or contact change: %s', async change => {
    setupWorker(); m.reasoning.mockResolvedValue(null);
    if (change === 'disabled') m.status.mockReturnValue({ enabled: false, configured: false });
    if (change === 'rotated') vi.stubEnv('TELEGRAM_BOT_TOKEN', 'rotated');
    if (change === 'contact') m.contact.mockResolvedValue(null);
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'skipped' });
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('guards again after contact resolution and at every Telegram effect', async () => {
    setupWorker();
    m.send.mockImplementation(async () => {
      const options = m.factories.mock.calls.map(call => call[0]).find(value => value?.beforeEffect);
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'rotated-between-cards');
      await options.beforeEffect();
      throw new Error('A changed transport must not reach provider I/O');
    });
    expect(await processNextCustomerExperience()).toEqual({ processed: true, state: 'needs_attention' });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_customer_experience_finish', expect.objectContaining({ p_reason: 'TRANSPORT_DISABLED' }));
  });
  it('does not deliver reasoning rejected by the exact SQL checkpoint binding', async () => {
    setupWorker(); const normal = m.rpc.getMockImplementation()!;
    m.rpc.mockImplementation((name, args) => name.endsWith('_checkpoint') && args.p_checkpoint.reasoningReceiptId ? Promise.reject(new AppError('CONFLICT', 'Wrong reasoning key')) : normal(name, args));
    await processNextCustomerExperience(); expect(m.send).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled();
  });
});
