import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
import { issueSession } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { GET, POST } from '../../src/app/api/v1/customer-replies/[id]/context/route';
import { applyCustomerReplyContext, getCustomerReplyContext } from '../../src/server/agents/customer-reply-context';

const origin = 'http://127.0.0.1:3000';
const replyId = '11111111-1111-4111-8111-111111111111';
const context = { params: Promise.resolve({ id: replyId }) };
const principal = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const input = { expectedReplyVersion: 2, expectedContextRevision: 3, patch: { preferredStyles: [' RELAXED '], preferredColors: [' Cream '], size: ' L ', budgetCents: 18000, notes: '  Prefers relaxed fits.  ' }, idempotencyKey: 'reply-context-001' };
const normalized = { preferredStyles: ['relaxed'], preferredColors: ['cream'], size: 'L', budgetCents: 18000, notes: 'Prefers relaxed fits.' };
const previous = { preferredStyles: ['technical'], preferredColors: ['navy'], size: 'M', budgetCents: 20000, notes: 'Original note.' };
const receipt = { id: '22222222-2222-4222-8222-222222222222', replyId, replyVersion: 2, customerId: 'jordan', previousContextRevision: 3, contextRevision: 4,
  appliedFields: ['preferredStyles', 'preferredColors', 'size', 'budgetCents', 'notes'], previousValues: previous, patch: normalized,
  appliedBy: 'operator_demo', appliedAt: '2026-10-29T18:00:00Z', contactId: 'private-contact', fingerprint: 'private-fingerprint' };
const workspace = { replyId, replyVersion: 2, customerId: 'jordan', current: { ...previous, revision: 3 }, receipt: null, canApply: true, blockedReason: null,
  chatId: 'private-chat', replyText: 'Private message evidence' };
function request(payload?: unknown, role = 'operator_demo', headers: Record<string, string> = {}, path = `/api/v1/customer-replies/${replyId}/context`) {
  return new Request(origin + path, { method: payload === undefined ? 'GET' : 'POST', headers: { origin,
    cookie: issueSession(role).cookie.split(';')[0]!, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
}
beforeEach(() => {
  vi.resetAllMocks(); m.configured = true;
  for (const [key, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_CUSTOMER_REPLIES_ENABLED: 'true',
    AMBASSADORS_CONTEXT_LAYER_ENABLED: 'true', AMBASSADORS_APP_ORIGIN: origin, AMBASSADORS_SESSION_SECRET: 'reply-context-unit-session-secret-at-least-32-chars',
    AMBASSADORS_LOCAL_TELEGRAM_ENABLED: 'false', AMBASSADORS_OPERATOR_REPLIES_ENABLED: 'false', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'false', TELEGRAM_BOT_TOKEN: '' })) vi.stubEnv(key, value);
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_get') ? workspace : receipt);
});
afterEach(() => vi.unstubAllEnvs());

describe('reply-linked context HTTP and service boundary', () => {
  it('permits hosted shared-context review with Operator CAS and keeps Manager/customer writes denied', async () => {
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'https://invited.example.test');
    expect((await getCustomerReplyContext(principal, replyId)).canApply).toBe(true);
    expect((await applyCustomerReplyContext(principal, replyId, input)).contextRevision).toBe(4);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_reply_context_apply', expect.objectContaining({ p_actor: 'operator_demo', p_reply: replyId, p_expected_reply_version: 2, p_expected_context_revision: 3, p_patch: normalized, p_enabled: true }));
    m.rpc.mockClear();
    await expect(applyCustomerReplyContext({ ...principal, actorId: 'manager_demo', role: 'manager' }, replyId, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(applyCustomerReplyContext({ ...principal, actorId: 'maya', customerId: 'maya', role: 'customer' }, replyId, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(getCustomerReplyContext({ ...principal, orgId: 'foreign' as 'northline' }, replyId)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('normalizes the five allowed fields and derives actor/source scope without any transport configuration', async () => {
    const response = await POST(request(input), context); expect(response.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_reply_context_apply', {
      p_org: 'northline', p_actor: 'operator_demo', p_reply: replyId, p_expected_reply_version: 2, p_expected_context_revision: 3,
      p_patch: normalized, p_key: input.idempotencyKey, p_enabled: true,
    });
    const data = (await response.json()).data;
    expect(data).toMatchObject({ replyId, customerId: 'jordan', contextRevision: 4, patch: normalized });
    expect(JSON.stringify(data)).not.toMatch(/private-|contactId|fingerprint|chatId/);
  });

  it('denies Manager/customer/missing sessions, bearer access and cross-origin mutations before storage', async () => {
    for (const role of ['manager_demo', 'jordan']) expect((await POST(request(input, role), context)).status).toBe(403);
    expect((await POST(request(input, 'operator_demo', { cookie: '' }), context)).status).toBe(403);
    expect((await POST(request(input, 'operator_demo', { authorization: 'Bearer external' }), context)).status).toBe(403);
    const boundaryHeaders: Record<string, string>[] = [{ origin: 'https://evil.invalid' }, { origin: '' }, { 'sec-fetch-site': 'same-site' }, { host: 'remote.invalid' }];
    for (const headers of boundaryHeaders) {
      expect((await POST(request(input, 'operator_demo', headers), context)).status).toBe(403);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('rejects identity, consent, messaging, unknown fields and empty or invalid partial patches', async () => {
    for (const patch of [{}, { name: 'New name' }, { consented: true }, { messagePreference: 'proactive' }, { customerId: 'maya' }, { contactId: replyId },
      { preferredStyles: [' '] }, { preferredColors: Array(13).fill('blue') }, { preferredStyles: ['x'.repeat(41)] }, { size: ' ' }, { size: 'x'.repeat(13) },
      { budgetCents: -1 }, { budgetCents: 1000001 }, { budgetCents: 1.5 }, { notes: 'x'.repeat(2001) }]) {
      expect((await POST(request({ ...input, patch }), context)).status).toBe(400);
    }
    for (const change of [{ customerId: 'maya' }, { actorId: 'operator_demo' }, { enabled: true }, { expectedReplyVersion: 0 },
      { expectedReplyVersion: 2147483648 }, { expectedContextRevision: -1 }, { expectedContextRevision: 1.5 }, { idempotencyKey: 'short' }]) {
      expect((await POST(request({ ...input, ...change }), context)).status).toBe(400);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('sends partial replacements only and accepts receipts limited to effective changes', async () => {
    m.rpc.mockResolvedValueOnce({ ...receipt, appliedFields: ['size'], previousValues: { size: 'M' }, patch: { size: 'L' } });
    const response = await POST(request({ ...input, patch: { size: ' L ', budgetCents: 20000 } }), context);
    expect(response.status).toBe(200);
    expect(m.rpc.mock.calls[0]![1].p_patch).toEqual({ size: 'L', budgetCents: 20000 });
    expect((await response.json()).data.appliedFields).toEqual(['size']);
  });

  it('passes the disabled flag to atomic replay and returns the exact historical receipt without a current-policy read', async () => {
    const first = (await (await POST(request(input), context)).json()).data;
    vi.stubEnv('AMBASSADORS_CUSTOMER_REPLIES_ENABLED', 'false');
    const replay = await POST(request(input), context); expect(replay.status).toBe(200);
    expect((await replay.json()).data).toEqual(first);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_reply_context_apply', expect.objectContaining({ p_enabled: false }));
    expect(m.rpc.mock.calls.every(call => call[0] === 'ambassadors_local_reply_context_apply')).toBe(true);
  });

  it('propagates stale revisions and changed/fresh-key duplicate denials without retrying', async () => {
    for (const message of ['Reply version changed.', 'Context revision changed.', 'A reply application already exists.', 'Command payload changed.']) {
      m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', message));
      const response = await POST(request(input), context); expect(response.status).toBe(409);
      expect((await response.json()).error.message).toBe(message);
    }
    m.rpc.mockRejectedValueOnce(new AppError('INVALID_INPUT', 'NO_CONTEXT_CHANGE'));
    const noOp = await POST(request(input), context); expect(noOp.status).toBe(400);
    expect((await noOp.json()).error.message).toBe('NO_CONTEXT_CHANGE');
    expect(m.rpc).toHaveBeenCalledTimes(5);
  });

  it('fails closed on mismatched or contradictory private application receipts', async () => {
    for (const change of [{ replyId: '33333333-3333-4333-8333-333333333333' }, { replyVersion: 1 }, { previousContextRevision: 2 }, { contextRevision: 3 },
      { appliedBy: 'manager_demo' }, { appliedFields: [] }, { appliedFields: ['size', 'size'] }, { patch: { ...normalized, name: 'Forged' } },
      { previousValues: { ...previous, customerId: 'maya' } }, { patch: { ...normalized, size: 'S' } }, { previousValues: normalized },
      { appliedFields: ['size'], patch: { size: 'L' }, previousValues: {} }]) {
      m.rpc.mockResolvedValueOnce({ ...receipt, ...change });
      expect((await POST(request(input), context)).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({ ...receipt, appliedFields: ['notes'], previousValues: { notes: 'Old note' }, patch: { notes: 'A new note' } });
    expect((await POST(request({ ...input, patch: { size: 'L' } }), context)).status).toBe(500);
    m.rpc.mockRejectedValueOnce(new Error('private storage failed'));
    const response = await POST(request(input), context); expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private storage');
  });

  it('reads current values and historical proof separately without truncating legacy notes', async () => {
    const longNotes = 'Legacy note '.repeat(300);
    m.rpc.mockResolvedValueOnce({ ...workspace, replyVersion: 4, current: { ...normalized, notes: longNotes, revision: 8 },
      receipt: { ...receipt, previousValues: { ...previous, notes: longNotes } }, canApply: false, blockedReason: 'ALREADY_APPLIED' });
    const response = await GET(request(), context); expect(response.status).toBe(200);
    const data = (await response.json()).data;
    expect(data.current.notes).toBe(longNotes); expect(data.receipt.previousValues.notes).toBe(longNotes);
    expect(data.receipt.contextRevision).toBe(4); expect(data.current.revision).toBe(8);
    expect(JSON.stringify(data)).not.toMatch(/private-|Private message evidence|chatId|contactId|fingerprint/);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_reply_context_get', { p_org: 'northline', p_actor: 'operator_demo', p_reply: replyId });
  });

  it('projects Manager read-only and disabled-feature eligibility while preserving prior blocking truth', async () => {
    vi.stubEnv('AMBASSADORS_CUSTOMER_REPLIES_ENABLED', 'false');
    expect((await (await GET(request(), context)).json()).data).toMatchObject({ canApply: false, blockedReason: 'FEATURE_DISABLED' });
    expect((await (await GET(request(undefined, 'manager_demo'), context)).json()).data).toMatchObject({ canApply: false, blockedReason: 'OPERATOR_REQUIRED' });
    for (const blockedReason of ['CONTACT_CHANGED', 'CONSENT_WITHDRAWN', 'ALREADY_APPLIED']) {
      m.rpc.mockResolvedValueOnce({ ...workspace, canApply: false, blockedReason });
      expect((await (await GET(request(), context)).json()).data.blockedReason).toBe(blockedReason);
    }
  });

  it('rejects customer/source-query/invalid-ID reads and direct service role or hosted bypasses', async () => {
    expect((await GET(request(undefined, 'jordan'), context)).status).toBe(403);
    expect((await GET(request(undefined, 'operator_demo', {}, `/api/v1/customer-replies/${replyId}/context?customerId=maya`), context)).status).toBe(400);
    expect((await POST(request(input, 'operator_demo', {}, `/api/v1/customer-replies/${replyId}/context?customerId=maya`), context)).status).toBe(400);
    expect((await GET(request(), { params: Promise.resolve({ id: 'not-a-uuid' }) })).status).toBe(400);
    await expect(getCustomerReplyContext({ ...principal, orgId: 'other' as 'northline' }, replyId)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(applyCustomerReplyContext({ ...principal, role: 'manager' }, replyId, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    await expect(getCustomerReplyContext(principal, replyId)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'local'); m.configured = false;
    await expect(applyCustomerReplyContext(principal, replyId, input)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('fails reads closed on mismatched source, receipt scope, malformed values or inconsistent eligibility', async () => {
    for (const change of [{ replyId: '33333333-3333-4333-8333-333333333333' }, { current: { ...previous, revision: -1 } }, { blockedReason: 'UNKNOWN' },
      { canApply: false }, { receipt }, { receipt: { ...receipt, customerId: 'maya' }, canApply: false, blockedReason: 'ALREADY_APPLIED' },
      { receipt: { ...receipt, replyVersion: 3 }, current: { ...normalized, revision: 4 }, canApply: false, blockedReason: 'ALREADY_APPLIED' },
      { receipt: { ...receipt, replyId: '33333333-3333-4333-8333-333333333333' }, current: { ...normalized, revision: 4 }, canApply: false, blockedReason: 'ALREADY_APPLIED' },
      { receipt, current: { ...normalized, revision: 3 }, canApply: false, blockedReason: 'ALREADY_APPLIED' }]) {
      m.rpc.mockResolvedValueOnce({ ...workspace, ...change });
      expect((await GET(request(), context)).status).toBe(500);
    }
    m.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND', 'Reply not found.'));
    expect((await GET(request(), context)).status).toBe(404);
  });
});
