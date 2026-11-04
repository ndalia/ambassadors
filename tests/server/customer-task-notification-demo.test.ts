import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppError } from '../../src/server/errors';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), principal: vi.fn(), customer: vi.fn(), catalog: vi.fn() }));
vi.mock('../../src/server/db', () => ({ ORG_ID: 'northline', isDbConfigured: () => true, rpc: mocks.rpc }));
vi.mock('../../src/server/auth', async original => ({ ...await original<typeof import('../../src/server/auth')>(), resolvePrincipal: mocks.principal }));
vi.mock('../../src/server/repositories/reads', () => ({ getCustomer: mocks.customer, getCatalogWithStock: mocks.catalog }));
import * as agents from '../../src/server/agents/customer-agent';
import { createTaskNotificationHandler, createTaskNotificationService } from '../../src/server/notifications/customer-task';
import { buildTaskSurface, validateTaskAction } from '../../src/server/protocols/a2ui/task-surface';
import { POST as unconfiguredNotification } from '../../src/app/api/v1/customer-agent/tasks/[id]/notifications/sms/route';
import { products } from '../../src/fixtures/demo-data';
import { fixture as smsFixture, request, uuid } from './helpers/sms-demo-fixture';

// Explicit contract fixture. These ports are not installed in the app or used as a production fallback.
function demo() {
  const f = smsFixture(); const ledger = new Map<string, unknown>(); let created = false; let writes = 0; let schema = true; let lastClaim: any; let replayReceipt: unknown = null;
  const brain = { agent: { id: uuid(10), customerId: 'maya', status: 'active', brainRevision: 1, createdAt: new Date(1000).toISOString() },
    memoryConsentId: uuid(11), memoryConsentExpiresAt: new Date(90_000).toISOString(), memories: [] };
  mocks.principal.mockImplementation(async () => {
    if (f.state.principal.expiresAt <= Date.now()) throw new AppError('UNAUTHORIZED', 'Expired fixture session');
    return structuredClone(f.state.principal);
  });
  mocks.customer.mockImplementation(async () => structuredClone(f.state.profile));
  mocks.catalog.mockResolvedValue(products.slice(0, 4).map(product => ({ product, onlineQty: 3, storeQty: 3 })));
  mocks.rpc.mockImplementation(async (name: string, args: any) => {
    if (args.p_org !== 'northline' || args.p_actor !== 'maya') throw new AppError('UNAUTHORIZED', 'Fixture scope');
    if (name === 'ambassadors_get_customer_agent_brain') return structuredClone(brain);
    if (name === 'ambassadors_create_agent_task') {
      const key = args.p_payload.idempotencyKey;
      if (ledger.has(key)) return structuredClone(ledger.get(key));
      if (!brain.memoryConsentId || Date.parse(brain.memoryConsentExpiresAt) <= Date.now()) throw new AppError('CONSENT_REQUIRED', 'Current memory consent required');
      created = true; writes++;
      f.state.task = { id: uuid(1), agentId: uuid(10), customerId: 'maya', kind: 'prepare_recommendations', state: 'queued', version: 0,
        brainRevision: 1, memoryConsentId: brain.memoryConsentId, checkpoint: { step: 'queued', brainRevision: 1, memoryConsentId: brain.memoryConsentId }, stale: false,
        receipt: { id: uuid(12), taskId: uuid(1), kind: 'customer_agent_task', action: 'created', status: 'persisted', createdAt: new Date(1000).toISOString() },
        createdAt: new Date(1000).toISOString(), updatedAt: new Date(1000).toISOString() };
      ledger.set(key, structuredClone(f.state.task)); return structuredClone(f.state.task);
    }
    if (name === 'ambassadors_get_agent_task') {
      if (!created || args.p_task_id !== f.state.task.id) throw new AppError('NOT_FOUND', 'Owned task unavailable');
      return structuredClone(f.state.task);
    }
    if (name === 'ambassadors_advance_agent_task') {
      const p = args.p_payload; if (ledger.has(p.idempotencyKey)) return structuredClone(ledger.get(p.idempotencyKey));
      if (p.expectedVersion !== f.state.task.version) throw new AppError('CONFLICT', 'Task version changed');
      writes++; Object.assign(f.state.task, { state: p.state, version: f.state.task.version + 1, checkpoint: p.checkpoint });
      ledger.set(p.idempotencyKey, structuredClone(f.state.task)); return structuredClone(f.state.task);
    }
    if (name === 'ambassadors_sms_load_contact') {
      if (!schema) throw new AppError('INTERNAL_ERROR', 'Candidate RPC absent');
      if (f.state.contact.optedOut || f.state.contact.revoked) return null;
      return structuredClone(f.state.contact);
    }
    if (name === 'ambassadors_sms_enqueue_replay') return replayReceipt ? structuredClone(replayReceipt) : null;
    if (name === 'ambassadors_sms_enqueue') {
      writes++; replayReceipt = await f.store.enqueue({ orgId: 'northline', customerId: 'maya', ...args.p_payload }); return structuredClone(replayReceipt);
    }
    if (name === 'ambassadors_sms_claim') { lastClaim = await f.store.claim(f.state.principal, args.p_id, args.p_key, Date.now()); return lastClaim; }
    if (name === 'ambassadors_sms_begin_send') return f.store.beginSend(lastClaim, Date.now());
    if (name === 'ambassadors_sms_suppress') return f.store.suppress(lastClaim, 'CONSENT_OR_TASK_CHANGED');
    if (name === 'ambassadors_sms_settle') return f.store.settle(lastClaim, args.p_result, null);
    throw new Error('Unexpected fixture RPC: ' + name);
  });
  const options = { provider: f.provider, deliveryScope: { accountSid: 'AC' + 'a'.repeat(32), messagingServiceSid: 'MG' + 'b'.repeat(32) }, appOrigin: 'https://demo.example' };
  const create = async () => {
    const principal = await mocks.principal(request);
    const input = { kind: 'prepare_recommendations' as const, idempotencyKey: 'bounded-demo-task' };
    const task = await agents.createTask(principal, input); expect(await agents.createTask(principal, input)).toEqual(task);
    await agents.advanceTask(principal, task.id, { expectedVersion: 0, idempotencyKey: 'bounded-demo-profile' });
    return agents.advanceTask(principal, task.id, { expectedVersion: 1, idempotencyKey: 'bounded-demo-proposals' });
  };
  const notify = (id = uuid(1), extra = {}) => createTaskNotificationHandler(options)(new Request('https://demo.example/internal', {
    method: 'POST', headers: { origin: 'https://demo.example', 'content-type': 'application/json' }, body: JSON.stringify({ idempotencyKey: 'bounded-demo-notification', ...extra }),
  }), { params: Promise.resolve({ id }) });
  return { f, brain, create, notify, options, writes: () => writes, absentSchema: () => { schema = false; } };
}
beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers(); vi.setSystemTime(1000); vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', 'true'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('bounded first-party task notification demo: fixture auth/RPC and mocked delivery', () => {
  async function run() {
    const d = demo(); const task = await d.create(); const surface = buildTaskSurface(task);
    const actionProjection = validateTaskAction({ idempotencyKey: 'bounded-demo-action', message: { version: 'v0.9.1', action: {
      name: 'cancel_task', surfaceId: surface.messages[0].createSurface.surfaceId, sourceComponentId: 'cancel-task',
      timestamp: new Date(1000).toISOString(), context: { taskId: task.id, expectedVersion: task.version },
    } } }, task).message.action;
    expect(actionProjection.context).toEqual({ taskId: task.id, expectedVersion: 2 });
    const queued = await d.notify(uuid(1), { expectedConsentId: uuid(3) }); expect(queued.status).toBe(200); const receipt = (await queued.json()).data;
    expect((await d.notify(uuid(1), { expectedConsentId: uuid(3) })).status).toBe(200); // Exact notification replay uses the same canonical task and grant.
    const service = createTaskNotificationService(request, d.options);
    const accepted = await service.dispatch(request, { notificationId: receipt.id, idempotencyKey: 'bounded-demo-dispatch' });
    await expect(service.dispatch(request, { notificationId: receipt.id, idempotencyKey: 'bounded-demo-dispatch' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(d.f.provider.send).toHaveBeenCalledTimes(1);
    expect(d.f.provider.send.mock.calls[0][0]).toMatchObject({ notificationId: receipt.id });
    expect(d.f.provider.send.mock.calls[0][0]).toHaveProperty('body', expect.stringMatching(new RegExp(`https://demo\\.example/shop/maya\\?taskId=${task.id}`)));
    expect(d.f.state.task.state).toBe('input_required'); expect(accepted.state).toBe('accepted');
    expect(mocks.rpc.mock.calls.some(([name]) => /order|purchase|issue.*delegation/.test(name))).toBe(false);
    return { proof: 'FIXTURE_AUTH_AND_RPC_TRANSPORT_MOCK_PROVIDER_NOT_APP_AUTH_OR_SQL_PROOF',
      taskId: task.id, taskVersion: task.version, taskState: task.state, taskReceipt: task.receipt,
      surface, actionProjection, notificationReceipt: accepted, storage: 'IN_MEMORY_TEST_PORTS_BEHIND_REAL_REPOSITORY',
      effects: { mockedProviderCalls: 1, actualSms: 0, purchases: 0, credentialsIssued: 0 },
      a2aTransport: 'NOT_USED; transport IDs are not first-party task authority', trialSms: 'NOT_RUN; custom link requires separate full-account capability' };
  }
  it('creates through the customer-agent service and replays one visible same-task notification outcome twice', async () => {
    const outcome = await run(); expect(await run()).toEqual(outcome);
    const file = process.env.AMBASSADORS_LOCAL_DEMO_EVIDENCE_FILE;
    if (file) { const target = resolve(file); if (!target.startsWith('/private/tmp/') || !target.endsWith('/demo-outcome.json')) throw new Error('PRIVATE_EVIDENCE_TARGET_REQUIRED');
      writeFileSync(target, JSON.stringify(outcome, null, 2) + '\n', { mode: 0o600 }); }
  });
  it('returns 503 after the authenticated replay read without admission or provider access', async () => {
    const d = demo();
    const response = await unconfiguredNotification(new Request('https://demo.example/internal', {
      method: 'POST', headers: { origin: 'https://demo.example', 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: 'bounded-demo-notification' }),
    }), { params: Promise.resolve({ id: uuid(1) }) });
    expect(response.status).toBe(503); expect((await response.json()).error.code).toBe('NOT_CONFIGURED');
    expect(mocks.principal).toHaveBeenCalledTimes(1); expect(mocks.rpc).toHaveBeenCalledWith('ambassadors_sms_enqueue_replay', expect.anything());
    expect(mocks.customer).not.toHaveBeenCalled(); expect(d.f.provider.send).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'revoked', 'expired'] as const)('returns an exact replay when SMS is %s after the original enqueue', async kind => {
    const d = demo(); await d.create();
    expect((await d.notify(uuid(1), { expectedConsentId: uuid(3) })).status).toBe(200);
    if (kind === 'disabled') vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', undefined);
    if (kind === 'revoked') d.f.state.contact.revoked = true;
    if (kind === 'expired') d.f.state.contact.expiresAtMs = 999;
    const response = await unconfiguredNotification(new Request('https://demo.example/internal', {
      method: 'POST', headers: { origin: 'https://demo.example', 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: 'bounded-demo-notification', expectedConsentId: uuid(3) }),
    }), { params: Promise.resolve({ id: uuid(1) }) });
    expect(response.status).toBe(200); expect((await response.json()).data).toMatchObject({ taskId: uuid(1), state: 'ready' });
    expect(d.f.store.enqueue).toHaveBeenCalledTimes(1); expect(d.f.provider.send).not.toHaveBeenCalled();
  });
  it('supports the explicitly bound production service without a NODE_ENV test bypass', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const d = demo(); await d.create(); expect((await d.notify()).status).toBe(200);
    expect(d.f.provider.send).not.toHaveBeenCalled(); // HTTP request enqueues only.
  });
  it('rejects a stale pinned grant instead of admitting a replacement grant', async () => {
    const d = demo(); await d.create(); d.f.state.contact.consentId = uuid(6);
    const response = await d.notify(uuid(1), { expectedConsentId: uuid(3) });
    expect(response.status).toBe(409); expect((await response.json()).error.code).toBe('CONFLICT');
    expect(d.f.store.enqueue).not.toHaveBeenCalled(); expect(d.f.provider.send).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'missing_provider', 'missing_schema', 'trial', 'expired_session', 'foreign_customer', 'no_sms_consent', 'foreign_task', 'caller_authority'] as const)('refuses %s before a notification write or provider send', async kind => {
    const d = demo(); await d.create(); const before = d.writes();
    if (kind === 'disabled') vi.stubEnv('AMBASSADORS_SMS_NOTIFICATIONS_ENABLED', undefined);
    if (kind === 'missing_schema') d.absentSchema();
    if (kind === 'trial') d.f.provider.assertCustomSmsCapability.mockRejectedValue(new AppError('NOT_CONFIGURED', 'Trial capability'));
    if (kind === 'expired_session') d.f.state.principal.expiresAt = 999;
    if (kind === 'foreign_customer') mocks.principal.mockResolvedValue({ ...d.f.state.principal, actorId: 'jordan', customerId: 'jordan' });
    if (kind === 'no_sms_consent') d.f.state.contact.optedOut = true;
    const response = kind === 'missing_provider'
      ? await createTaskNotificationHandler()(new Request('https://demo.example/internal', {
        method: 'POST', headers: { origin: 'https://demo.example', 'content-type': 'application/json' },
        body: JSON.stringify({ idempotencyKey: 'bounded-demo-notification' }),
      }), { params: Promise.resolve({ id: uuid(1) }) })
      : await d.notify(kind === 'foreign_task' ? uuid(99) : uuid(1), kind === 'caller_authority' ? { customerId: 'jordan', priceCents: 1 } : {});
    expect(response.status).toBe({ disabled: 503, missing_provider: 503, missing_schema: 503, trial: 503, expired_session: 403, foreign_customer: 403, no_sms_consent: 403, foreign_task: 404, caller_authority: 400 }[kind]); expect(d.writes()).toBe(before);
    expect(d.f.store.enqueue).not.toHaveBeenCalled(); expect(d.f.provider.send).not.toHaveBeenCalled();
  });
});
