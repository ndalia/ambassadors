import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), create: vi.fn(), advance: vi.fn(), task: vi.fn(), reasoning: vi.fn(), generate: vi.fn(), preview: vi.fn(), send: vi.fn(), contact: vi.fn(), status: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: m.rpc }));
vi.mock('../../src/server/agents/customer-agent', () => ({ createTask: m.create, advanceTask: m.advance, getTask: m.task }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ getOptionalTaskReasoning: m.reasoning, generateTaskReasoning: m.generate }));
vi.mock('../../src/server/notifications/telegram-contacts', () => ({ resolveTelegramContact: m.contact }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus: m.status, getPreview: m.preview, send: m.send }) }));
import { processNextTelegramFeedbackRefresh } from '../../src/server/agents/telegram-feedback-refresh';
const id = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const reasoningId = '33333333-3333-4333-8333-333333333333';
const contactId = '44444444-4444-4444-8444-444444444444';
const ready = { id: reasoningId, status: 'ready', taskVersion: 2, result: { candidateRationales: [{ productId: 'one' }] } };
const task = { id: taskId, state: 'input_required', version: 2, stale: false, checkpoint: { step: 'proposals_ready' } };
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
function setup(checkpoint: Record<string, unknown> = {}, guardStates: string[] = []) {
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://localhost:3000');
  vi.stubEnv('OPENAI_API_KEY', 'unit-test-key');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'unit-telegram-token');
  const digest = createHash('sha256').update('unit-telegram-token').digest('hex');
  m.status.mockReturnValue({ enabled: true, configured: true });
  m.contact.mockResolvedValue({ id: contactId, revision: 1, purpose: 'transactional_and_proactive', botDigest: digest });
  let claim: any;
  m.rpc.mockImplementation(async (name: string, args: any) => {
    if (name.endsWith('_claim')) return claim = { command: { id, customerId: 'maya', state: 'running' }, owner: args.p_owner, fence: 1, leaseExpiresAt: '2026-01-01T00:00:00Z', contactId, contactRevision: 1, contactPurpose: 'transactional_and_proactive', botDigest: digest, taskKey: 'task-key', reasoningKey: 'reason-key', deliveryKey: 'delivery-key', checkpoint: { ...checkpoint } };
    if (name.endsWith('_guard')) { const state = guardStates.shift(); if (state) claim = { ...claim, command: { ...claim.command, state }, leaseExpiresAt: null }; return claim; }
    if (name.endsWith('_checkpoint')) { claim = { ...claim, checkpoint: { ...claim.checkpoint, ...args.p_checkpoint } }; return claim; }
    if (name.endsWith('_finish')) return { state: args.p_state };
    throw new Error(name);
  });
  m.create.mockResolvedValue(task); m.task.mockResolvedValue(task); m.reasoning.mockResolvedValue(ready);
  m.preview.mockResolvedValue({ productCards: [{ productId: 'one' }] }); m.send.mockResolvedValue({ id: '55555555-5555-4555-8555-555555555555', status: 'accepted' });
}
describe('Telegram feedback refresh worker', () => {
  it('creates a new task and records model and required cards before delivery', async () => {
    setup(); m.reasoning.mockResolvedValueOnce(null); m.generate.mockResolvedValue(ready);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'accepted' });
    const calls = m.rpc.mock.calls.filter(call => call[0].endsWith('_checkpoint')).map(call => call[1].p_checkpoint);
    expect(calls).toContainEqual({ modelStarted: true });
    expect(calls).toContainEqual({ deliveryStarted: true, requiredProductIds: ['one'] });
    expect(m.generate).toHaveBeenCalledOnce(); expect(m.send).toHaveBeenCalledOnce();
  });
  it('never repeats an unverified model reservation', async () => {
    setup({ taskId, taskVersion: 2, modelStarted: true }); m.reasoning.mockResolvedValue(null);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'needs_attention' });
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('stops before model and Telegram when the captured policy changes', async () => {
    setup({}, ['skipped']);
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'skipped' });
    expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('does not claim while Telegram is disabled or call the model after token rotation', async () => {
    setup(); m.status.mockReturnValueOnce({ enabled: false, configured: true });
    await expect(processNextTelegramFeedbackRefresh()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    m.status.mockReturnValueOnce({ enabled: true, configured: false });
    await expect(processNextTelegramFeedbackRefresh()).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
    m.reasoning.mockResolvedValueOnce(null);
    m.status.mockImplementationOnce(() => ({ enabled: true, configured: true })).mockImplementationOnce(() => { process.env.TELEGRAM_BOT_TOKEN = 'rotated'; return { enabled: true, configured: true }; });
    await processNextTelegramFeedbackRefresh();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('does not call the model when the bound proactive contact no longer resolves', async () => {
    setup(); m.reasoning.mockResolvedValueOnce(null); m.contact.mockResolvedValueOnce(null);
    await processNextTelegramFeedbackRefresh();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it.each(['rotate', 'disable'] as const)('stops model work if transport changes during contact resolution: %s', async change => {
    setup(); m.reasoning.mockResolvedValueOnce(null);
    const contact = await m.contact(); m.contact.mockClear();
    m.contact.mockImplementationOnce(async () => { await Promise.resolve(); if (change === 'rotate') process.env.TELEGRAM_BOT_TOKEN = 'rotated'; else m.status.mockReturnValue({ enabled:false, configured:false }); return contact; });
    await processNextTelegramFeedbackRefresh();
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('reconciles an interrupted delivery without sending again', async () => {
    setup({ taskId, taskVersion: 2, modelStarted: true, reasoningReceiptId: reasoningId, deliveryStarted: true, requiredProductIds: ['one'] });
    expect(await processNextTelegramFeedbackRefresh()).toEqual({ processed: true, state: 'accepted' });
    expect(m.send).not.toHaveBeenCalled();
  });
});
