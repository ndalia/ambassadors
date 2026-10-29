import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ rpc: vi.fn(), configured: true, status: vi.fn(), generate: vi.fn(), send: vi.fn(), create: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => m.configured, rpc: m.rpc }));
vi.mock('../../src/server/agents/customer-agent', () => ({ createTask: m.create }));
vi.mock('../../src/server/agents/task-reasoning', () => ({ generateTaskReasoning: m.generate }));
vi.mock('../../src/server/notifications/local-outreach-telegram', () => ({ createLocalOutreachTelegramService: () => ({ getStatus: m.status, send: m.send }) }));
import { issueSession, type Principal } from '../../src/server/auth';
import { AppError } from '../../src/server/errors';
import { enqueueQueuedCampaign, getQueuedCampaign, listQueuedCampaigns } from '../../src/server/queued-campaigns';
import { GET, POST } from '../../src/app/api/v1/queued-campaigns/route';
import { GET as detail } from '../../src/app/api/v1/queued-campaigns/[id]/route';
const origin = 'http://127.0.0.1:3000';
const id = '11111111-1111-4111-8111-111111111111'; const jordan = '22222222-2222-4222-8222-222222222222'; const maya = '33333333-3333-4333-8333-333333333333';
const at = '2026-10-29T20:00:00Z'; const token = 'unit-server-only-token';
const input = { name: '  Weekend edit  ', customerIds: ['maya', 'jordan'], idempotencyKey: 'queued-campaign-001', expectedActorId: 'manager_demo' };
const receipt = { id, name: 'Weekend edit', createdAt: at, recipients: [{ customerId: 'jordan', commandId: jordan }, { customerId: 'maya', commandId: maya }] };
const command = (id: string, customerId: string) => ({ id, customerId, customerName: customerId, state: 'queued', step: 'queued', version: 1, attempt: 0,
  reasonCode: null, effectiveOutcome: null, taskId: null, taskVersion: null, reasoningReceiptId: null, deliveryReceiptId: null, createdAt: at, updatedAt: at, expiresAt: at });
const snapshot = { receipt, members: [command(jordan, 'jordan'), command(maya, 'maya')] };
const principal: Principal = { actorId: 'manager_demo', role: 'manager', orgId: 'northline', expiresAt: Date.now() + 60000 };
const context = { params: Promise.resolve({ id }) };
function request(body?: unknown, persona = 'manager_demo', path = '/api/v1/queued-campaigns', headers: Record<string, string> = {}) {
  return new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: issueSession(persona).cookie.split(';')[0]!,
    ...(body === undefined ? {} : { origin, 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
beforeEach(() => {
  vi.resetAllMocks(); m.configured = true;
  for (const [key, value] of Object.entries({ AMBASSADORS_AUTH_MODE: 'local', AMBASSADORS_LOCAL_DEMO: 'true', AMBASSADORS_DURABLE_WORKFLOWS_ENABLED: 'true',
    AMBASSADORS_APP_ORIGIN: origin, AMBASSADORS_SESSION_SECRET: 'queued-campaign-test-secret-at-least-32-characters', TELEGRAM_BOT_TOKEN: token })) vi.stubEnv(key, value);
  m.status.mockReturnValue({ enabled: true, configured: true });
  m.rpc.mockImplementation(async (name: string) => name.endsWith('_enqueue') ? { ...receipt, fingerprint: 'private', members: ['private'] }
    : name.endsWith('_list') ? { asOf: at, campaigns: [snapshot], total: 1, limit: 20 } : { ...snapshot, asOf: at });
});
afterEach(() => vi.unstubAllEnvs());

describe('queued campaign boundary and immutable receipts', () => {
  it('checks the intended actor against the signed session before transport or enqueue', async () => {
    const mismatch = await POST(request({ ...input, expectedActorId: 'operator_demo' }));
    expect(mismatch.status).toBe(403);
    expect((await mismatch.json()).error).toMatchObject({ code: 'UNAUTHORIZED', details: { reason: 'WORKSPACE_ACTOR_CHANGED' } });
    expect(m.status).not.toHaveBeenCalled(); expect(m.rpc).not.toHaveBeenCalled();
    expect((await POST(request({ ...input, expectedActorId: 'manager_demo' }))).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_queued_campaign_enqueue', expect.objectContaining({ p_actor: 'manager_demo' }));
  });
  it('uses real staff scope, sorted audience and server transport metadata and returns creation proof only', async () => {
    const response = await POST(request(input)); expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(receipt);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('ambassadors_local_queued_campaign_enqueue', { p_org: 'northline', p_actor: 'manager_demo',
      p_name: 'Weekend edit', p_customers: ['jordan', 'maya'], p_key: input.idempotencyKey, p_transport_enabled: true, p_bot_digest: createHash('sha256').update(token).digest('hex') });
    expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled(); expect(m.create).not.toHaveBeenCalled();
  });
  it('normalizes reordered replay and passes disabled transport through for immutable SQL replay', async () => {
    const first = (await (await POST(request(input))).json()).data;
    m.status.mockReturnValue({ enabled: false, configured: false }); vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'false'); vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    const replay = await POST(request({ ...input, name: 'Weekend edit', customerIds: ['jordan', 'maya'] }));
    expect(replay.status).toBe(200); expect((await replay.json()).data).toEqual(first);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_queued_campaign_enqueue', expect.objectContaining({ p_customers: ['jordan', 'maya'], p_transport_enabled: false, p_bot_digest: null }));
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'Campaign payload changed.'));
    expect((await POST(request({ ...input, name: 'Another name' }))).status).toBe(409);
  });
  it('rejects empty, duplicate, oversized, control and caller authority fields before enqueue', async () => {
    for (const changes of [{ name: '' }, { name: ' ' }, { name: 'x'.repeat(121) }, { name: 'Edit\n' }, { name: 'Edit\u0085' }, { customerIds: [] },
      { customerIds: ['maya', 'maya'] }, { customerIds: Array.from({ length: 11 }, (_, index) => `customer-${index}`) },
      { customerIds: [''] }, { customerIds: [' maya'] }, { customerIds: ['maya\n'] }, { customerIds: ['x'.repeat(121)] },
      { actorId: 'operator_demo' }, { expectedActorId: 'maya' }, { expectedActorId: undefined }, { orgId: 'other' }, { botDigest: 'forged' }, { transportEnabled: true }, { prompt: 'arbitrary instructions' }, { idempotencyKey: 'short' }]) {
      expect((await POST(request({ ...input, ...changes }))).status).toBe(400);
    }
    expect(m.rpc).not.toHaveBeenCalled(); expect(m.status).not.toHaveBeenCalled();
  });
  it('requires local real staff, same-origin writes and exact query-free paths', async () => {
    expect((await POST(request(input, 'maya'))).status).toBe(403);
    expect((await GET(request(undefined, 'maya'))).status).toBe(403);
    const badHeaders: Record<string, string>[] = [{ origin: 'https://evil.invalid' }, { cookie: '' }, { authorization: 'Bearer external' }, { host: 'remote.invalid' }];
    for (const headers of badHeaders) {
      expect((await POST(request(input, 'manager_demo', '/api/v1/queued-campaigns', headers))).status).toBe(403);
    }
    expect((await POST(request(input, 'manager_demo', '/api/v1/queued-campaigns?customerId=maya'))).status).toBe(400);
    expect((await GET(request(undefined, 'manager_demo', '/api/v1/queued-campaigns?page=2'))).status).toBe(400);
    expect((await detail(request(undefined, 'manager_demo', `/api/v1/queued-campaigns/${id}?customerId=maya`), context)).status).toBe(400);
    await expect(enqueueQueuedCampaign(request(input), { ...principal, orgId: 'other' } as unknown as Principal, input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    vi.stubEnv('AMBASSADORS_AUTH_MODE', 'supabase');
    await expect(listQueuedCampaigns(principal)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('permits Operators and fails closed when database storage is unavailable', async () => {
    expect((await POST(request({ ...input, expectedActorId: 'operator_demo' }, 'operator_demo'))).status).toBe(200);
    expect(m.rpc).toHaveBeenLastCalledWith('ambassadors_local_queued_campaign_enqueue', expect.objectContaining({ p_actor: 'operator_demo' }));
    m.rpc.mockClear(); m.configured = false;
    expect((await GET(request())).status).toBe(503); expect((await POST(request(input))).status).toBe(503);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it('keeps disabled history readable and preserves unproven recorded acceptance as unproven', async () => {
    vi.stubEnv('AMBASSADORS_DURABLE_WORKFLOWS_ENABLED', 'false'); vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    m.rpc.mockResolvedValueOnce({ ...snapshot, asOf: at, members: [{ ...snapshot.members[0], state: 'accepted', effectiveOutcome: null }, snapshot.members[1]] });
    const response = await detail(request(), context); expect(response.status).toBe(200);
    expect((await response.json()).data.members[0]).toMatchObject({ state: 'accepted', effectiveOutcome: null });
    expect((await GET(request())).status).toBe(200);
    expect(m.status).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
    expect(m.rpc.mock.calls.map(call => call[0])).toEqual(['ambassadors_local_queued_campaign_get', 'ambassadors_local_queued_campaign_list']);
  });
  it('fails whole snapshots on missing, foreign, reordered or malformed membership', async () => {
    for (const changes of [{ members: [] }, { members: [snapshot.members[0]] }, { members: [...snapshot.members].reverse() },
      { members: [{ ...snapshot.members[0], customerId: 'priya' }, snapshot.members[1]] },
      { receipt: { ...receipt, recipients: [{ customerId: 'jordan', commandId: maya }, { customerId: 'maya', commandId: maya }] } },
      { receipt: { ...receipt, id: maya } }, { members: [{ ...snapshot.members[0], effectiveOutcome: 'unproven' }, snapshot.members[1]] }]) {
      m.rpc.mockResolvedValueOnce({ ...snapshot, asOf: at, ...changes });
      expect((await detail(request(), context)).status).toBe(500);
    }
  });
  it('validates creation audience/name bindings and bounded lists without hiding corrupt members', async () => {
    for (const changes of [{ name: 'Different name' }, { recipients: [receipt.recipients[0]] }, { recipients: [...receipt.recipients].reverse() },
      { recipients: [{ ...receipt.recipients[0], customerId: 'priya' }, receipt.recipients[1]] }]) {
      m.rpc.mockResolvedValueOnce({ ...receipt, ...changes }); expect((await POST(request(input))).status).toBe(500);
    }
    for (const value of [{ asOf: at, campaigns: [snapshot], total: 2, limit: 20 }, { asOf: at, campaigns: [snapshot, snapshot], total: 2, limit: 20 },
      { asOf: at, campaigns: Array(21).fill(snapshot), total: 21, limit: 20 }, { asOf: at, campaigns: [{ ...snapshot, members: [] }], total: 1, limit: 20 }]) {
      m.rpc.mockResolvedValueOnce(value); expect((await GET(request())).status).toBe(500);
    }
    m.rpc.mockResolvedValueOnce({ asOf: at, campaigns: [], total: 0, limit: 20 });
    expect((await (await GET(request())).json()).data.campaigns).toEqual([]);
  });
  it('propagates canonical atomic rollback and storage errors without local fan-out or retry', async () => {
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', 'An audience member has active work.'));
    expect((await POST(request(input))).status).toBe(409);
    m.rpc.mockRejectedValueOnce(new AppError('NOT_FOUND', 'An audience member is unavailable.'));
    expect((await POST(request(input))).status).toBe(404);
    m.rpc.mockRejectedValueOnce(new Error('private database error'));
    const response = await GET(request()); expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('private database');
    expect(m.rpc).toHaveBeenCalledTimes(3); expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
  it('explains canonical active-member conflicts without exposing raw JSON or retrying', async () => {
    const active = { reason: 'CUSTOMER_EXPERIENCE_ACTIVE', commandId: maya };
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', JSON.stringify(active)));
    const response = await POST(request(input)); expect(response.status).toBe(409);
    expect((await response.json()).error).toEqual({ code: 'CONFLICT',
      message: 'This audience includes an active or unresolved customer experience. Review that work before recovering this campaign.', details: active });
    const other = 'The saved campaign payload changed.';
    m.rpc.mockRejectedValueOnce(new AppError('CONFLICT', other));
    expect((await (await POST(request(input))).json()).error).toEqual({ code: 'CONFLICT', message: other });
    expect(m.rpc).toHaveBeenCalledTimes(2); expect(m.create).not.toHaveBeenCalled(); expect(m.generate).not.toHaveBeenCalled(); expect(m.send).not.toHaveBeenCalled();
  });
});
