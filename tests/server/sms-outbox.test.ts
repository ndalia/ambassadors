import { afterEach, describe, expect, it, vi } from 'vitest';
import { customers } from '../../src/fixtures/demo-data';
import { AppError } from '../../src/server/errors';
import { createSmsOutbox } from '../../src/server/notifications/outbox';
import type { SmsEnqueue, SmsReceipt, SmsOutboxStore, SmsServerPorts } from '../../src/server/notifications/contracts';
import type { ProviderResult } from '../../src/server/notifications/twilio';

const uuid = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const request = new Request('https://demo.example/internal', { method: 'POST', headers: { origin: 'https://demo.example' } });
// Mock durable-port contract tests only. This store is not exported or used as a persistence fallback.
function fixture() {
  const state = { now: 1000, status: 'ready' as SmsReceipt['state'], fingerprint: '', notBefore: 0,
    principal: { actorId: 'maya', customerId: 'maya', role: 'customer' as const, orgId: 'northline' as const, expiresAt: 100_000 },
    profile: structuredClone(customers.find(c => c.id === 'maya')!),
    task: { id: uuid(1), customerId: 'maya', kind: 'prepare_recommendations', state: 'queued', version: 0, stale: false } as any,
    contact: { id: uuid(2), orgId: 'northline' as const, customerId: 'maya', revision: 1, phone: '+12025550123', verified: true,
      consentId: uuid(3), purpose: 'demo_notification' as const, expiresAtMs: 90_000, revoked: false, optedOut: false },
    attempt: 1, binding: undefined as SmsEnqueue | undefined,
  };
  const receipt = (): SmsReceipt => ({ id: uuid(4), taskId: state.task.id, channel: 'sms', state: state.status });
  const ports: SmsServerPorts = {
    resolvePrincipal: vi.fn(async () => ({ ...state.principal })), assertSameOrigin: vi.fn(),
    getCustomer: vi.fn(async () => structuredClone(state.profile)), getTask: vi.fn(async () => structuredClone(state.task)),
    loadSmsContact: vi.fn(async () => structuredClone(state.contact)),
  };
  const store: SmsOutboxStore = {
    enqueue: vi.fn(async input => { if (state.fingerprint && state.fingerprint !== input.fingerprint) throw new AppError('CONFLICT', 'Changed notification replay.');
      state.fingerprint = input.fingerprint; state.binding ??= structuredClone(input); return receipt(); }),
    claim: vi.fn(async (_principal, id) => {
      if (id !== uuid(4) || !['ready', 'retry'].includes(state.status) || state.notBefore > state.now) return null;
      state.status = 'claimed'; const { idempotencyKey: _key, fingerprint: _fingerprint, ...binding } = state.binding!;
      return { ...binding, id, revision: 1, attempt: state.attempt, attemptId: uuid(5) };
    }),
    beginSend: vi.fn(async () => { if (state.status !== 'claimed') return false; state.status = 'sending'; return true; }),
    suppress: vi.fn(async () => { state.status = 'suppressed'; return receipt(); }),
    settle: vi.fn(async (_claim, result, retryAt) => {
      state.status = result.kind === 'accepted' ? 'accepted' : result.kind === 'unknown' ? 'unknown'
        : result.kind === 'retry_safe' ? retryAt === null ? 'failed' : 'retry' : result.optedOut ? 'suppressed' : 'failed';
      state.notBefore = retryAt ?? 0; return receipt();
    }),
  };
  const provider = { assertCustomSmsCapability: vi.fn(async () => {}), send: vi.fn(async (_input: unknown): Promise<ProviderResult> => ({ kind: 'accepted', sid: 'SM' + 'a'.repeat(32), status: 'accepted' })) };
  const options = { enabled: true, now: () => state.now, appOrigin: 'https://demo.example', ports, store, provider };
  const service = () => createSmsOutbox(options)!;
  const enqueue = { taskId: state.task.id, idempotencyKey: 'demo-enqueue-key' };
  const dispatch = { notificationId: uuid(4), idempotencyKey: 'demo-dispatch-key' };
  return { state, ports, store, provider, options, service, enqueue, dispatch };
}
afterEach(() => vi.unstubAllEnvs());

describe('manual SMS outbox policy: mocked provider/storage contracts', () => {
  it('is inert by default and in production', () => {
    const f = fixture(); expect(createSmsOutbox({ ...f.options, enabled: false })).toBeNull();
    vi.stubEnv('NODE_ENV', 'production'); expect(f.service()).toBeNull();
    expect(f.ports.resolvePrincipal).not.toHaveBeenCalled(); expect(f.provider.send).not.toHaveBeenCalled();
  });
  it('enqueues an exact replay without a phone/body/token in the durable intent', async () => {
    const f = fixture(); const s = f.service(); const first = await s.enqueue(request, f.enqueue);
    expect(await s.enqueue(request, f.enqueue)).toEqual(first);
    const stored = (f.store.enqueue as any).mock.calls[0][0];
    expect(stored).toMatchObject({ orgId: 'northline', customerId: 'maya', taskId: uuid(1), taskVersion: 0,
      contactId: uuid(2), contactRevision: 1, consentId: uuid(3), expiresAtMs: 90_000 });
    expect(JSON.stringify(stored)).not.toMatch(/phone|Body|body|Authorization|preferredStyles/);
    f.state.task.version++; await expect(s.enqueue(request, f.enqueue)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.provider.send).not.toHaveBeenCalled();
  });
  it('performs one bounded send to a current verified contact after beginSend, with a login-required link', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    const result = await s.dispatch(request, f.dispatch); expect(result.state).toBe('accepted');
    expect(f.store.claim).toHaveBeenCalledWith(f.state.principal, uuid(4), f.dispatch.idempotencyKey, 1000);
    expect(f.store.beginSend).toHaveBeenCalledTimes(1); expect(f.provider.send).toHaveBeenCalledTimes(1);
    const sent = f.provider.send.mock.calls[0][0] as any;
    expect(sent).toMatchObject({ to: '+12025550123', notificationId: uuid(4), attemptId: uuid(5), validitySeconds: 89 });
    expect(sent.body).toContain(`https://demo.example/customers/maya?taskId=${uuid(1)}`);
    expect(sent.body).toContain('Maya'); expect(sent.body).toContain('Reply STOP');
    expect(sent.body).not.toMatch(/token|consentId|delegation|grant|authorization|purchase/i);
    await expect(s.dispatch(request, f.dispatch)).rejects.toMatchObject({ code: 'CONFLICT' }); expect(f.provider.send).toHaveBeenCalledTimes(1);
  });
  it('fails closed before claiming work when custom-link capability is trial or unverified', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    f.provider.assertCustomSmsCapability.mockRejectedValue(new AppError('NOT_CONFIGURED', 'Custom SMS is unsupported.'));
    await expect(s.dispatch(request, f.dispatch)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(f.store.claim).not.toHaveBeenCalled(); expect(f.provider.send).not.toHaveBeenCalled();
  });
  it('does not accept an adapter with no capability verifier', async () => {
    const f = fixture(); const s = createSmsOutbox({ ...f.options, provider: { send: f.provider.send } as any })!;
    await s.enqueue(request, f.enqueue); await expect(s.dispatch(request, f.dispatch)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(f.store.claim).not.toHaveBeenCalled(); expect(f.provider.send).not.toHaveBeenCalled();
  });
  it('relies on atomic claim so concurrent calls cannot both reach the provider', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    const outcomes = await Promise.allSettled([s.dispatch(request, f.dispatch), s.dispatch(request, { ...f.dispatch, idempotencyKey: 'other-dispatch-key' })]);
    expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1); expect(f.provider.send).toHaveBeenCalledTimes(1);
  });
  it.each(['profile', 'revoked', 'expired', 'opt-out', 'unverified', 'purpose', 'foreign contact'])('denies enqueue with %s consent/contact', async kind => {
    const f = fixture();
    if (kind === 'profile') f.state.profile.consented = false;
    if (kind === 'revoked') f.state.contact.revoked = true;
    if (kind === 'expired') f.state.contact.expiresAtMs = 1000;
    if (kind === 'opt-out') f.state.contact.optedOut = true;
    if (kind === 'unverified') f.state.contact.verified = false;
    if (kind === 'purpose') (f.state.contact as any).purpose = 'recommendations';
    if (kind === 'foreign contact') f.state.contact.customerId = 'jordan';
    await expect(f.service().enqueue(request, f.enqueue)).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(f.store.enqueue).not.toHaveBeenCalled(); expect(f.provider.send).not.toHaveBeenCalled();
  });
  it.each(['opt-out', 'contact revision', 'task version', 'canceled', 'stale task', 'expired intent'])('suppresses a claimed intent after %s changes', async kind => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    if (kind === 'opt-out') f.state.contact.optedOut = true;
    if (kind === 'contact revision') f.state.contact.revision++;
    if (kind === 'task version') f.state.task.version++;
    if (kind === 'canceled') f.state.task.state = 'canceled';
    if (kind === 'stale task') f.state.task.stale = true;
    if (kind === 'expired intent') f.state.now = 89_000;
    expect((await s.dispatch(request, f.dispatch)).state).toBe('suppressed'); expect(f.provider.send).not.toHaveBeenCalled();
  });
  it.each(['session', 'staff', 'tenant', 'actor', 'origin'])('rejects invalid %s authority', async kind => {
    const f = fixture();
    if (kind === 'session') f.state.principal.expiresAt = 1000;
    if (kind === 'staff') (f.state.principal as any).role = 'manager';
    if (kind === 'tenant') (f.state.principal as any).orgId = 'foreign';
    if (kind === 'actor') f.state.principal.actorId = 'jordan';
    if (kind === 'origin') f.ports.assertSameOrigin = () => { throw new AppError('UNAUTHORIZED', 'Origin denied.'); };
    await expect(f.service().enqueue(request, f.enqueue)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(f.store.enqueue).not.toHaveBeenCalled();
  });
  it.each([{ to: '+12025550123' }, { body: 'unapproved message' }, { sender: 'forged' }, { role: 'manager' }, { priceCents: 1 }])('rejects caller-controlled send additions %j', async extra => {
    const f = fixture(); await expect(f.service().enqueue(request, { ...f.enqueue, ...extra })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.provider.send).not.toHaveBeenCalled();
  });
  it('does not send if atomic final consent/CAS authorization fails', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue); f.store.beginSend = vi.fn(async () => false);
    await expect(s.dispatch(request, f.dispatch)).rejects.toMatchObject({ code: 'CONFLICT' }); expect(f.provider.send).not.toHaveBeenCalled();
  });
  it('rechecks session authority after beginSend and never transmits with expired auth', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    f.store.beginSend = vi.fn(async () => { f.state.status = 'sending'; f.state.principal.expiresAt = 1000; return true; });
    await expect(s.dispatch(request, f.dispatch)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.provider.send).not.toHaveBeenCalled(); expect(f.state.status).toBe('sending');
  });
  it('queues a bounded manual retry only for a definitive 20429 rejection', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    f.provider.send.mockResolvedValue({ kind: 'retry_safe', code: 'TWILIO_20429' });
    expect((await s.dispatch(request, f.dispatch)).state).toBe('retry'); expect(f.state.notBefore).toBe(2000);
    await expect(s.dispatch(request, f.dispatch)).rejects.toThrow(); expect(f.provider.send).toHaveBeenCalledTimes(1);
    f.state.now = 2000; f.state.attempt = 3;
    expect((await s.dispatch(request, { ...f.dispatch, idempotencyKey: 'explicit-third-attempt' })).state).toBe('failed');
    expect(f.state.notBefore).toBe(0);
  });
  it('quarantines network ambiguity without a retry or fabricated delivery', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue); f.provider.send.mockRejectedValue(new Error('untrusted transport detail'));
    expect((await s.dispatch(request, f.dispatch)).state).toBe('unknown');
    await expect(s.dispatch(request, f.dispatch)).rejects.toThrow(); expect(f.provider.send).toHaveBeenCalledTimes(1);
  });
  it('does not treat a lost settle acknowledgement as permission to resend', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue); f.store.settle = vi.fn(async () => { throw new Error('commit result unknown'); });
    await expect(s.dispatch(request, f.dispatch)).rejects.toThrow(); expect(f.state.status).toBe('sending');
    await expect(s.dispatch(request, f.dispatch)).rejects.toThrow(); expect(f.provider.send).toHaveBeenCalledTimes(1);
  });
  it('refuses foreign/malformed store claims and fabricated receipt IDs', async () => {
    const f = fixture(); const s = f.service(); await s.enqueue(request, f.enqueue);
    const original = f.store.claim; f.store.claim = async (...args) => ({ ...(await original(...args))!, customerId: 'jordan' });
    await expect(s.dispatch(request, f.dispatch)).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(f.provider.send).not.toHaveBeenCalled();
    const g = fixture(); g.store.enqueue = vi.fn(async () => ({ id: 'fake', taskId: uuid(1), channel: 'sms' as const, state: 'ready' as const }));
    await expect(g.service().enqueue(request, g.enqueue)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});
