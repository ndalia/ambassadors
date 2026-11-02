import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
const m = vi.hoisted(() => ({ rpc: vi.fn(), context: vi.fn(), proof: vi.fn(), intake: vi.fn(), privateBrain: vi.fn(), ready: vi.fn(), wake: vi.fn() }));
vi.mock('../../src/server/hosted-worker-wake', () => ({ consumeHostedWorkerWake: m.wake }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', rpc: m.rpc, isDbConfigured: () => true }));
vi.mock('../../src/server/runtime', () => ({ hostedPilotEnabled: () => process.env.AMBASSADORS_AUTH_MODE === 'supabase' && process.env.AMBASSADORS_HOSTED_PILOT_ENABLED === 'true', operationalRuntimeEnabled: () => true, assertHostedRuntimeReady: m.ready }));
vi.mock('../../src/server/agents/customer-context', async original => ({ ...await original<typeof import('../../src/server/agents/customer-context')>(), getCustomerContext: m.context }));
vi.mock('../../src/server/agents/customer-replies', async original => ({ ...await original<typeof import('../../src/server/agents/customer-replies')>(), intakeCustomerReply: m.intake }));
vi.mock('../../src/server/notifications/telegram-contacts', async original => ({ ...await original<typeof import('../../src/server/notifications/telegram-contacts')>(), verifyTelegramLinkProof: m.proof }));
vi.mock('../../src/server/agents/customer-agent', async original => ({ ...await original<typeof import('../../src/server/agents/customer-agent')>(), getBrain: m.privateBrain }));
import { hostedTelegramConfiguration } from '../../src/server/notifications/hosted-telegram-config';
import { enqueueHostedTelegramExperience, ingestHostedTelegram, processHostedTelegram } from '../../src/server/notifications/hosted-telegram';
import { listWorkflowJobs } from '../../src/server/workflow-jobs';
const origin = 'https://fixture.example'; const worker = 'w'.repeat(40); const webhook = 'h'.repeat(40); const botToken = '12345678:' + 'a'.repeat(32);
const principal = { actorId: 'operator_demo', role: 'operator' as const, orgId: 'northline' as const, expiresAt: Date.now() + 60000 };
const request = (kind: 'webhook' | 'worker', extra: Record<string, string> = {}, value?: unknown) => new Request(origin + (kind === 'webhook' ? '/api/telegram/webhook' : '/api/internal/telegram/run'), { method: kind === 'webhook' ? 'POST' : 'GET', headers: { ...(kind === 'webhook' ? { 'x-telegram-bot-api-secret-token': webhook, 'content-type': 'application/json' } : { authorization: `Bearer ${worker}` }), ...extra }, ...(kind === 'webhook' ? { body: JSON.stringify(value ?? { update_id: 7 }) } : {}) });
beforeEach(() => {
  vi.resetAllMocks(); m.wake.mockResolvedValue(null); vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase'); vi.stubEnv('AMBASSADORS_HOSTED_PILOT_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_APP_ORIGIN', origin);
  vi.stubEnv('TELEGRAM_BOT_TOKEN', botToken); vi.stubEnv('TELEGRAM_BOT_USERNAME', 'fixture_bot'); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', webhook); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN', worker);
  vi.stubEnv('CRON_SECRET', 'c'.repeat(40)); vi.stubEnv('AMBASSADORS_HOSTED_RELATIONSHIP_WORKER_TOKEN', 'r'.repeat(40));
  vi.stubEnv('OPENAI_API_KEY', 'FAKE_CANARY_NEVER_SENT');
});
afterEach(() => vi.unstubAllEnvs());
describe('hosted Telegram authenticated transport', () => {
  it('accepts only the winning consumed wake and exits replay before manual auth or any work', async () => {
    const scheduled = new Request(origin + '/api/internal/telegram/run', { headers: { 'x-ambassadors-wake-id': randomUUID(), 'x-ambassadors-wake-token': 'n'.repeat(43) } });
    m.wake.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    m.rpc.mockImplementation(async (name: string) => name.endsWith('_claim') ? null : 0);
    const send = vi.fn(); expect(await processHostedTelegram(scheduled, send)).toEqual({ processed: false });
    expect(m.wake).toHaveBeenCalledWith(scheduled, 'telegram'); expect(m.rpc).toHaveBeenCalled();
    m.rpc.mockClear(); m.ready.mockClear(); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'false');
    expect(await processHostedTelegram(scheduled, send)).toEqual({ processed: false }); expect(m.rpc).not.toHaveBeenCalled(); expect(m.ready).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  });
  it('does not fall back to a manual bearer when the one-shot wake boundary rejects the request', async () => {
    m.wake.mockRejectedValue({ code: 'UNAUTHORIZED' }); const send = vi.fn();
    await expect(processHostedTelegram(request('worker'), send)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.rpc).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  });
  it('checks managed runtime readiness before claiming work or starting provider effects', async () => {
    m.ready.mockRejectedValue({ code: 'NOT_CONFIGURED' }); const send = vi.fn();
    await expect(processHostedTelegram(request('worker'), send)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled(); expect(send).not.toHaveBeenCalled();
  });
  it.each([{ cookie: 'forged-session' }, { origin }, { 'x-forwarded-host': 'foreign.example' }, { 'x-forwarded-proto': 'http' }, { 'x-telegram-bot-api-secret-token': 'wrong' }] as Record<string, string>[])('rejects webhook authority confusion before persistence: %j', async extra => {
    await expect(ingestHostedTelegram(request('webhook', extra))).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.rpc).not.toHaveBeenCalled();
  });
  it.each([{ cookie: 'forged-session' }, { origin }, { authorization: worker }, { authorization: `Bearer ${webhook}` }, { 'x-forwarded-host': 'foreign.example' }, { 'x-forwarded-proto': 'http' }] as Record<string, string>[])('rejects worker authority confusion before any work: %j', async extra => {
    await expect(processHostedTelegram(request('worker', extra))).rejects.toMatchObject({ code: 'UNAUTHORIZED' }); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('rejects disabled, shared worker credentials and HTTP configurations', () => {
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'false'); expect(hostedTelegramConfiguration).toThrow('not ready');
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'true'); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', worker); expect(hostedTelegramConfiguration).toThrow('not ready');
    vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_WEBHOOK_SECRET', webhook); vi.stubEnv('AMBASSADORS_APP_ORIGIN', 'http://127.0.0.1:3000'); expect(hostedTelegramConfiguration).toThrow('HTTPS');
  });
  it('persists exactly one bounded update before acknowledging with no model, message or private memory work', async () => {
    m.rpc.mockResolvedValue({ id: randomUUID(), disposition: 'queued' }); const incoming = { update_id: 7, message: { text: 'Untrusted fictional reply' } };
    expect((await ingestHostedTelegram(request('webhook', {}, incoming)) as any).disposition).toBe('queued');
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_hosted_telegram_ingest', { p_bot_digest: hostedTelegramConfiguration().botDigest, p_update_id: 7, p_payload: incoming }); expect(m.context).not.toHaveBeenCalled(); expect(m.privateBrain).not.toHaveBeenCalled();
  });
  it('rejects malformed and oversized updates without saving raw private input', async () => {
    await expect(ingestHostedTelegram(request('webhook', {}, { update_id: -1 }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(ingestHostedTelegram(request('webhook', {}, { update_id: 1, text: 'x'.repeat(32769) }))).rejects.toMatchObject({ code: 'INVALID_INPUT' }); expect(m.rpc).not.toHaveBeenCalled();
  });
});
describe('hosted brand delivery from canonical shared context', () => {
  it('preserves workflow customer/order scope and honours existing state/limit filters', async () => {
    const orderId = randomUUID(); m.rpc.mockResolvedValue({ jobs: [{ id: 'queued', state: 'queued' }, { id: 'accepted-first', state: 'accepted' }, { id: 'accepted-second', state: 'accepted' }] });
    expect(await listWorkflowJobs(principal, { customerId: 'maya', orderId, state: 'accepted', limit: 1 })).toEqual({ jobs: [{ id: 'accepted-first', state: 'accepted' }] });
    expect(m.rpc).toHaveBeenCalledWith('ambassadors_hosted_telegram_workflow_jobs', { p_org: 'northline', p_actor: 'operator_demo', p_customer: 'maya', p_order: orderId });
    m.rpc.mockClear(); expect(() => listWorkflowJobs({ ...principal, actorId: 'maya', customerId: 'maya', role: 'customer' }, { customerId: 'jordan' })).toThrow('another customer'); expect(m.rpc).not.toHaveBeenCalled();
  });
  it('recovers a saved command before disabled transport or source/private reads', async () => {
    const saved = { id: randomUUID(), state: 'accepted' }; m.rpc.mockResolvedValue(saved); vi.stubEnv('AMBASSADORS_HOSTED_TELEGRAM_ENABLED', 'false');
    expect(await enqueueHostedTelegramExperience(principal, { customerId: 'maya', expectedActorId: 'operator_demo', idempotencyKey: 'fixed-replay-key' })).toEqual(saved);
    expect(m.rpc).toHaveBeenCalledTimes(1); expect(m.context).not.toHaveBeenCalled();
  });
  it('builds independent canonical cards with exact current prices and owned HTTPS links without a legacy task/model', async () => {
    m.rpc.mockImplementation(async (name: string) => name.endsWith('_replay') ? null : name.endsWith('_source') ? 'e'.repeat(64) : { id: randomUUID(), state: 'queued' });
    m.context.mockResolvedValue({ customer: { name: 'Maya Fictional', beauty: { vipEarlyAccess: true } }, recommendations: [{ product: { id: 'dew-lip-drop', name: 'Cushion Lip Veil', priceCents: 2400 }, reason: 'Saved lip-care interest and current VIP early access.' }] });
    await enqueueHostedTelegramExperience(principal, { customerId: 'maya', expectedActorId: 'operator_demo', idempotencyKey: 'brand-canonical-key' });
    expect(m.context).toHaveBeenCalledWith(principal, 'maya'); const payload = m.rpc.mock.calls.find(([name]) => name.endsWith('_enqueue'))![1];
    expect(payload.p_snapshot.parts).toHaveLength(2); expect(payload.p_snapshot.parts[1]).toMatchObject({ method: 'sendPhoto', photo: origin + '/ui/dew-edit/dew-lip-drop.png', url: origin + '/shop/maya' });
    expect(payload.p_snapshot.parts[1].text).toContain('$24.00'); expect(JSON.stringify(payload)).not.toMatch(/FAKE_CANARY|authorizationToken|callback_data/); expect(m.privateBrain).not.toHaveBeenCalled();
  });
  it('processes private start proof and stop through canonical mutations without any immediate send', async () => {
    for (const text of ['/start ' + 'z'.repeat(43), '/stop']) {
      m.rpc.mockReset(); m.proof.mockResolvedValue({ verified: true });
      m.rpc.mockImplementation(async (name: string, args: any) => name.endsWith('_inbox_claim') ? { id: randomUUID(), owner: args.p_owner, fence: 1, botDigest: args.p_bot_digest, updateId: 8, payload: { update_id: 8, message: { message_id: 1, text, from: { id: 55500001, is_bot: false }, chat: { id: 55500001, type: 'private' } } } } : name.endsWith('_outbox_claim') ? null : {});
      const send = vi.fn(); expect(await processHostedTelegram(request('worker'), send)).toEqual({ processed: true }); expect(send).not.toHaveBeenCalled();
      expect(m.rpc.mock.calls.some(([name]) => name.endsWith('_inbox_finish'))).toBe(true);
    }
  });
  it.each(['accepted', 'unknown', 'failed'])('reserves every provider part first and keeps %s outcomes without automatic retries', async outcome => {
    const workId = randomUUID(); const partId = randomUUID(); let partReserved = false; let claimed = false;
    m.rpc.mockImplementation(async (name: string, args: any) => {
      if (name.endsWith('_inbox_claim')) return null;
      if (name.endsWith('_outbox_claim')) { if (claimed) return null; claimed = true; return { id: workId, owner: args.p_owner, fence: 1, customerId: 'maya', kind: 'experience', contactId: randomUUID(), contactRevision: 1, contactPurpose: 'transactional_and_proactive', parts: [{ id: partId, ordinal: 0, status: 'queued', payload: { method: 'sendMessage', text: 'A fictional edit.', url: origin + '/shop/maya', label: 'Review' } }] }; }
      if (name.endsWith('_part_start')) { partReserved = true; return { send: true, chatId: '55500001', payload: { method: 'sendMessage', text: 'A fictional edit.', url: origin + '/shop/maya', label: 'Review' } }; }
      return {};
    });
    const send = vi.fn(async (_url: any, init: any) => { expect(partReserved).toBe(true); expect(JSON.parse(init.body)).toMatchObject({ chat_id: '55500001', text: 'A fictional edit.' }); if (outcome === 'unknown') throw new Error('Uncertain private provider response'); return Response.json(outcome === 'accepted' ? { ok: true, result: { message_id: 99, chat: { id: 55500001 } } } : { ok: false }, { status: outcome === 'accepted' ? 200 : 403 }); });
    await processHostedTelegram(request('worker'), send); await processHostedTelegram(request('worker'), send); expect(send).toHaveBeenCalledTimes(1);
    expect(m.rpc.mock.calls.find(([name]) => name.endsWith('_part_settle'))![1]).toMatchObject({ p_status: outcome, p_message_id: outcome === 'accepted' ? '99' : null });
  });
});
