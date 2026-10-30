import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: m.rpc, isDbConfigured: m.configured }));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { resolveTelegramFreshRecommendations, requestTelegramFreshRecommendations } from '../../src/server/notifications/telegram-fresh-recommendations';
import { listTelegramFeedbackRefreshes, releaseTelegramRecommendationRequest } from '../../src/server/agents/telegram-feedback';
import { POST } from '../../src/app/api/v1/customers/[id]/telegram-feedback-refreshes/[commandId]/release/route';

const origin = 'http://127.0.0.1:3000';
const commandId = '11111111-1111-4111-8111-111111111111'; const childId = '22222222-2222-4222-8222-222222222222';
const taskId = '33333333-3333-4333-8333-333333333333'; const dispositionId = '44444444-4444-4444-8444-444444444444';
const command = { id: commandId, customerId: 'maya', sourceTaskId: taskId, sourceProductId: 'denim', sourceReceiptId: childId,
  feedbackRevision: 8, brainRevision: 12, state: 'needs_attention', step: 'delivery', version: 5, reasonCode: 'PROVIDER_OUTCOME_UNKNOWN',
  taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: '2026-10-29T00:00:00Z', updatedAt: '2026-10-29T00:01:00Z',
  origin: 'fresh_request', expiresAt: '2026-10-29T00:15:00Z', disposition: null };
const disposition = { id: dispositionId, commandId, customerId: 'maya', actorId: 'manager_demo', originalReasonCode: 'PROVIDER_OUTCOME_UNKNOWN',
  originalStep: 'delivery', originalVersion: 5, createdAt: '2026-10-29T00:20:00Z' };
const released = { command: { ...command, version: 6, disposition }, disposition };
const manager = { actorId: 'manager_demo', role: 'manager' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const callback = { botDigest: 'a'.repeat(64), chatHash: 'b'.repeat(64), handleHash: 'c'.repeat(64), messageId: '42', callbackId: 'fresh-callback-1', updateId: 7 };
const binding = { botDigest: callback.botDigest, chatHash: callback.chatHash, handleHash: callback.handleHash };
const requestResult = { outcome: 'requested', customerId: 'maya', childReceiptId: childId, command };
const payload = { expectedVersion: 5, idempotencyKey: 'release-fresh-request-001' };
function request(persona: string | null = 'manager_demo', value: unknown = payload, query = '', headers: Record<string, string> = {}, urlOrigin = origin) {
  return new Request(`${urlOrigin}/api/v1/customers/maya/telegram-feedback-refreshes/${commandId}/release${query}`, { method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...(persona ? { cookie: issueSession(persona).cookie.split(';')[0] } : {}), ...headers }, body: JSON.stringify(value) });
}
const route = (req = request(), customerId = 'maya', id = commandId) => POST(req, { params: Promise.resolve({ id: customerId, commandId: id }) });
beforeEach(() => {
  vi.resetAllMocks(); m.configured.mockReturnValue(true); m.rpc.mockResolvedValue(released);
  vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); vi.stubEnv('AMBASSADORS_LOCAL_DEMO', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('AMBASSADORS_SESSION_SECRET', 'fresh-recommendation-fixture-session-secret-32-characters');
});
afterEach(() => vi.unstubAllEnvs());

describe('dedicated fresh recommendation callback adapter', () => {
  it('resolves exact private transport evidence without accepting a shopping principal or customer target', async () => {
    m.rpc.mockResolvedValueOnce({ source: 'fixture-binding' });
    expect(await resolveTelegramFreshRecommendations(binding)).toEqual({ source: 'fixture-binding' });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_feedback_fresh_resolve', { p_org: 'northline',
      p_bot_digest: callback.botDigest, p_chat_hash: callback.chatHash, p_handle_hash: callback.handleHash });
  });
  it.each(['requested', 'already_requested'])('verifies a %s result and exact captured command source', async outcome => {
    m.rpc.mockResolvedValueOnce({ ...requestResult, outcome });
    expect((await requestTelegramFreshRecommendations(callback)).outcome).toBe(outcome);
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_feedback_fresh_request', { p_org: 'northline',
      p_bot_digest: callback.botDigest, p_chat_hash: callback.chatHash, p_handle_hash: callback.handleHash, p_message_id: '42', p_callback_id: callback.callbackId, p_update_id: 7 });
  });
  it('accepts in-progress with no new command and rejects a borrowed existing command in that outcome', async () => {
    m.rpc.mockResolvedValueOnce({ ...requestResult, outcome: 'request_in_progress', command: null });
    expect((await requestTelegramFreshRecommendations(callback)).command).toBeNull();
    m.rpc.mockResolvedValueOnce({ ...requestResult, outcome: 'request_in_progress' });
    await expect(requestTelegramFreshRecommendations(callback)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it.each([{ customerId: 'maya' }, { expectedFeedbackRevision: 8 }, { taskId }, { messageId: '0' }, { callbackId: '' }, { updateId: -1 }])('rejects injected authority or malformed callback input before RPC: %j', async extra => {
    await expect(requestTelegramFreshRecommendations({ ...callback, ...extra })).rejects.toBeDefined(); expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each(['missing command', 'wrong customer', 'wrong source child', 'legacy origin', 'missing deadline'])('rejects malformed fresh results: %s', async invalid => {
    const result = { ...requestResult, command: { ...command } };
    if (invalid === 'missing command') Object.assign(result, { command: null });
    if (invalid === 'wrong customer') result.command.customerId = 'jordan';
    if (invalid === 'wrong source child') result.command.sourceReceiptId = taskId;
    if (invalid === 'legacy origin') result.command.origin = 'feedback_refresh';
    if (invalid === 'missing deadline') delete (result.command as { expiresAt?: string }).expiresAt;
    m.rpc.mockResolvedValueOnce(result); await expect(requestTelegramFreshRecommendations(callback)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});

describe('Manager release of an unresolved fresh request', () => {
  it('passes only actor/customer/command/version/key and returns the immutable disposition', async () => {
    const response = await route(); expect(response.status).toBe(200); expect((await response.json()).data).toEqual(released);
    expect(m.rpc).toHaveBeenCalledOnce(); expect(m.rpc).toHaveBeenCalledWith('ambassadors_local_telegram_feedback_refresh_release',
      { p_org: 'northline', p_actor: 'manager_demo', p_customer: 'maya', p_id: commandId, p_expected_version: 5, p_key: payload.idempotencyKey });
  });
  it.each([null, 'operator_demo', 'maya'])('denies persona %s before RPC', async persona => {
    expect((await route(request(persona))).status).toBe(403); expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([{ expectedVersion: -1, idempotencyKey: payload.idempotencyKey }, { ...payload, preference: 'proactive' },
    { ...payload, customerId: 'jordan' }, { ...payload, actorId: 'manager_demo' }, { idempotencyKey: payload.idempotencyKey }])('rejects forged or incomplete release bodies: %j', async value => {
    expect((await route(request('manager_demo', value))).status).toBe(400); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects query, wrong origin, a public URL and malformed command IDs before persistence', async () => {
    expect((await route(request('manager_demo', payload, '?extra=1'))).status).toBe(400);
    expect((await route(request('manager_demo', payload, '', { origin: 'https://other.invalid' }))).status).toBe(403);
    expect((await route(request('manager_demo', payload, '', { host: '127.0.0.1:3000' }, 'http://public.invalid'))).status).toBe(403);
    expect((await route(request(), 'maya', 'not-a-uuid')).status).toBe(400); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('preserves version conflicts and exact-key recovery after a lost release response without retrying delivery', async () => {
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'The request changed.'));
    expect((await route()).status).toBe(409);
    m.rpc.mockRejectedValueOnce(new Error('Lost response after commit.'));
    expect((await route()).status).toBe(500); expect((await route()).status).toBe(200);
    expect(m.rpc.mock.calls[1][1]).toEqual(m.rpc.mock.calls[2][1]);
    expect(m.rpc.mock.calls.every(([name]) => name === 'ambassadors_local_telegram_feedback_refresh_release')).toBe(true);
  });
  it('accepts later accepted proof while preserving the original review disposition', async () => {
    m.rpc.mockResolvedValueOnce({ command: { ...released.command, state: 'accepted', version: 7 }, disposition });
    expect((await route()).status).toBe(200);
  });
  it.each(['command customer', 'command id', 'legacy origin', 'disposition customer', 'disposition command', 'disposition version', 'disposition actor', 'missing mirror'])('rejects a mismatched release result: %s', async invalid => {
    const value = structuredClone(released);
    if (invalid === 'command customer') value.command.customerId = 'jordan';
    if (invalid === 'command id') value.command.id = taskId;
    if (invalid === 'legacy origin') value.command.origin = 'feedback_refresh';
    if (invalid === 'disposition customer') value.disposition.customerId = 'jordan';
    if (invalid === 'disposition command') value.disposition.commandId = taskId;
    if (invalid === 'disposition version') value.disposition.originalVersion = 4;
    if (invalid === 'disposition actor') value.disposition.actorId = 'operator_demo';
    if (invalid === 'missing mirror') Object.assign(value.command, { disposition: null });
    m.rpc.mockResolvedValueOnce(value); expect((await route()).status).toBe(500);
  });
});

describe('bounded recommendation request list', () => {
  it('retains old command compatibility and verified optional fresh request/disposition fields', async () => {
    const { origin: _origin, expiresAt: _expiresAt, disposition: _disposition, ...legacy } = command;
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', commands: [legacy, released.command] });
    const result = await listTelegramFeedbackRefreshes(manager, 'maya');
    expect(result.commands[0]).not.toHaveProperty('origin'); expect(result.commands[1]).toEqual(released.command);
  });
  it.each(['foreign command', 'foreign disposition', 'missing fresh expiry', 'too many commands', 'unknown field'])('rejects invalid list evidence: %s', async invalid => {
    const row = structuredClone(released.command);
    if (invalid === 'foreign command') row.customerId = 'jordan';
    if (invalid === 'foreign disposition') row.disposition.customerId = 'jordan';
    if (invalid === 'missing fresh expiry') delete (row as { expiresAt?: string }).expiresAt;
    if (invalid === 'unknown field') Object.assign(row, { callbackToken: 'private' });
    m.rpc.mockResolvedValueOnce({ customerId: 'maya', commands: invalid === 'too many commands' ? Array.from({ length: 21 }, () => row) : [row] });
    await expect(listTelegramFeedbackRefreshes(manager, 'maya')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
  it('rejects a synthesized Manager actor before release RPC', async () => {
    await expect(releaseTelegramRecommendationRequest({ ...manager, actorId: 'other_manager' }, 'maya', commandId, payload)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
