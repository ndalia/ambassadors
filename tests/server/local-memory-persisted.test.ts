import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPersistedLocalMemoryQueueFlow, type LocalMemoryPersistenceAdapters } from '../../src/server/agents/local-memory-persistence';
import { createLocalMemoryProjectionHandler } from '../../src/server/agents/local-memory-handler';
import { getDb, rpc, isDbConfigured } from '../../src/server/db';
import { getCustomer, getCatalogWithStock } from '../../src/server/repositories/reads';
import { getBrain } from '../../src/server/agents/customer-agent';
import type { Principal } from '../../src/server/auth';
import { auditSql, assertMemoryBaseline, literal, MEMORY_DATABASE, openMemoryDatabase } from './helpers/local-memory-database';

const target = process.env.AMBASSADORS_MEMORY_DB_TEST_URL;
const uuid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const request = new Request('http://127.0.0.1/internal-memory-projection');
const grantId = uuid(2); const messageIdHash = 'd'.repeat(64);

// This suite executes real repository/client mappings and canonical SQL in one
// rollback-only connection. Customer-session identity is an explicit injected
// test boundary; it is NOT provider Auth proof or a synthetic grant/queue model.
describe.skipIf(!target)('real local memory adapter: rollback-scoped SQL', () => {
  let db: Awaited<ReturnType<typeof openMemoryDatabase>>;
  let claim: any; let consent: any; let reference: any; let ports: LocalMemoryPersistenceAdapters;
  let principal: Principal; let baseline: unknown; let active = false;
  const outcomes: { case: string; taskId: string; version?: number; status?: string }[] = [];
  const evidenceRoot = process.env.AMBASSADORS_MEMORY_DB_EVIDENCE_DIR;
  function evidence(name: string, value: unknown) {
    if (!evidenceRoot) return;
    const dir = resolve(evidenceRoot); if (!dir.startsWith('/private/tmp/')) throw new Error('PRIVATE_EVIDENCE_DIRECTORY_REQUIRED');
    mkdirSync(dir, { recursive: true }); writeFileSync(resolve(dir, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  }
  const call = (name: string, args: Record<string, unknown>) => db.sql(`select coalesce(to_jsonb(public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${literal(v)}`).join(',')})),'null'::jsonb);`);
  const flow = () => createPersistedLocalMemoryQueueFlow({ enabled: true, request, now: Date.now, adapters: ports })!;
  async function canonical() {
    return db.sql(`select jsonb_build_object('version',version,'fence',lease_fence,'step',checkpoint_step,'state',status_state,'input',job_input,'snapshot',snapshot) from public.a2a_task_snapshots where task_id=${literal(reference.taskId)};`);
  }
  beforeAll(async () => {
    if (target !== MEMORY_DATABASE) throw new Error('EXACT_TARGET_REQUIRED');
    db = await openMemoryDatabase(target); baseline = db.baseline; evidence('baseline.json', baseline);
    // The placeholder is unusable outside the in-process SQL transport; no bearer is minted.
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:1'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'unusable-sql-test-placeholder');
    vi.stubGlobal('fetch', db.fetchSql);
  });
  beforeEach(async () => {
    expect(await db.raw(`begin read only;${auditSql}rollback;`)).toEqual(baseline);
    await db.begin(); active = true;
    await db.sql(`insert into auth.users(id) values(${literal(uuid(1))});
      insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values(${literal(uuid(1))},'northline','maya','customer','maya');
      insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,expires_at)
      values(${literal(grantId)},'northline','maya',${literal(uuid(1))},repeat('7',64),clock_timestamp()+interval '15 minutes');
      set local role service_role;`);
    principal = { actorId: 'maya', customerId: 'maya', role: 'customer', orgId: 'northline', expiresAt: Date.now() + 900_000 };
    ports = { db: getDb(), rpc, isDbConfigured, getCustomer, getCatalogWithStock, getBrain,
      resolvePrincipal: async () => ({ ...principal }) };
    await call('ambassadors_bootstrap_customer_agent', { p_org: 'northline', p_actor: 'maya', p_key: 'memory-db-bootstrap' });
    consent = await call('ambassadors_grant_memory_consent', { p_org: 'northline', p_actor: 'maya',
      p_payload: { purpose: 'recommendations', expiresInSeconds: 900, idempotencyKey: 'memory-db-consent' } });
    await call('ambassadors_save_agent_memory', { p_org: 'northline', p_actor: 'maya',
      p_payload: { consentId: consent.id, key: 'preferred_styles', value: ['minimal'], idempotencyKey: 'memory-db-save' } });
    claim = await call('ambassadors_a2a_claim_with_delegation', { p_org: 'northline', p_customer: 'maya', p_principal: 'personal_agent_demo',
      p_delegation_id: grantId, p_message_id_hash: messageIdHash, p_mode: 'sync',
      p_input: { intent: 'recommend_and_prepare_cart', budgetCents: 15000, preferredStyles: ['minimal'] },
      p_request_task_id: null, p_request_context_id: null, p_expected_version: null, p_lease_seconds: 10 });
    reference = { principal: { actorId: 'personal_agent_demo', orgId: 'northline', customerId: 'maya', delegationId: grantId, allowPurchases: false },
      taskId: claim.task.id, messageIdHash };
  });
  afterEach(async context => {
    if (!active) return;
    outcomes.push({ case: context.task.name, taskId: reference?.taskId ?? 'setup-failed' });
    await db.rollback(); active = false;
    const current = await db.raw(`begin read only;${auditSql}rollback;`); assertMemoryBaseline(current); expect(current).toEqual(baseline);
  });
  afterAll(async () => {
    if (!db) return;
    if (active) { await db.rollback(); active = false; }
    const final = await db.raw(`begin read only;${auditSql}rollback;`); assertMemoryBaseline(final); expect(final).toEqual(baseline);
    evidence('after-rollback.json', final); evidence('cases.json', outcomes);
    await db.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  it('persists an authorized canonical queue journey, projects bounded options and replays enrollment', async () => {
    const service = flow(); const now = Date.now(); const limits = { dueAtMs: now, deadlineAtMs: now + 120_000 };
    const ack = await service.enroll(reference, limits); expect(await service.enroll(reference, limits)).toEqual(ack);
    await expect(service.enroll(reference, { ...limits, deadlineAtMs: limits.deadlineAtMs + 1 })).rejects.toThrow();
    expect(await service.project(reference)).toMatchObject({ status: 'working', version: 0, actions: [] });
    // Observe real SQL lease expiry; never edit clocks/lease timestamps.
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      if (await db.sql(`select clock_timestamp()>=${literal(claim.leaseExpiresAt)}::timestamptz;`)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(await db.sql(`select clock_timestamp()>=${literal(claim.leaseExpiresAt)}::timestamptz;`)).toBe(true);
    const tick = await service.tick(); expect(tick.advanced).toBe(2);
    const projected = await service.project(reference);
    expect(projected.status).toBe('review_required'); expect(projected.result?.proposals.length).toBeGreaterThan(0);
    expect(projected.result?.proposals.length).toBeLessThanOrEqual(3); expect(projected.result?.requiresCustomerApproval).toBe(true);
    const stored = await canonical(); expect(stored).toMatchObject({ version: 2, step: 'proposals_ready', state: 3 });
    expect(stored.input).toEqual({ budgetCents: 15000, preferredStyles: ['minimal'] });
    expect(await db.sql(`select jsonb_build_object('state',state,'revision',revision,'attempt',attempt) from ambassadors_worker_private.jobs where id=${literal(ack.jobId)};`)).toMatchObject({ state: 'completed', attempt: 1 });
    expect(await db.sql(`select count(*) from public.agent_events where event_type='a2a_completed';`)).toBe(5);
    expect((await service.tick()).claimed).toBe(0);
    const handler = createLocalMemoryProjectionHandler({ enabled: true, now: Date.now, adapters: ports })!;
    expect(await handler(request, reference, { taskId: reference.taskId, expectedVersion: 2 })).toEqual(projected);
    await expect(handler(request, reference, { taskId: reference.taskId, expectedVersion: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.sql("select jsonb_build_object('orders',(select count(*) from public.orders),'receipts',(select count(*) from public.action_receipts),'stock',(select md5(string_agg(id||':'||qty,',' order by id)) from public.inventory));")).toEqual({ orders: 0, receipts: 0, stock: 'cce3dc244bf13565535567ed3b27913f' });
    const serialized = JSON.stringify(projected); expect(serialized).not.toMatch(/delegationId|memoryConsentId|leaseToken|provenance|brainRevision/);
    evidence('authorized-journey.json', { taskId: reference.taskId, jobId: ack.jobId, version: stored.version,
      state: stored.state, status: projected.status, proposals: projected.result?.proposals.length, simulated: true, rolledBack: true });
  }, 25_000);

  it.each(['base', 'memory', 'memory expired'])('denies %s consent withdrawal using existing real SQL transitions', async kind => {
    if (kind === 'base') await db.sql("update public.customers set consented=false where org_id='northline' and id='maya';");
    else if (kind === 'memory expired') await db.sql(`update public.agent_memory_consents set expires_at=clock_timestamp()-interval '1 second' where id=${literal(consent.id)};`);
    else await call('ambassadors_revoke_memory_consent', { p_org: 'northline', p_actor: 'maya', p_consent_id: consent.id, p_key: 'memory-db-revoke' });
    await expect(flow().project(reference)).rejects.toThrow();
    expect(await db.sql('select count(*) from ambassadors_worker_private.jobs;')).toBe(0);
    if (kind === 'base') expect(await canonical()).toMatchObject({ step: 'scrubbed', state: 5, input: null });
  });

  it.each(['revoked', 'expired', 'issuer disabled'])('denies existing grant %s', async reason => {
    if (reason === 'revoked') await call('ambassadors_revoke_agent_delegation', { p_org: 'northline', p_actor: 'maya', p_id: grantId, p_key: 'memory-db-revoke-grant' });
    if (reason === 'expired') await db.sql(`update public.agent_delegations set expires_at=clock_timestamp()-interval '1 second' where id=${literal(grantId)};`);
    if (reason === 'issuer disabled') await db.sql(`update public.auth_bindings set enabled=false where auth_user_id=${literal(uuid(1))};`);
    await expect(flow().project(reference)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await db.sql('select count(*) from ambassadors_worker_private.jobs;')).toBe(0);
  });

  it.each(['tenant', 'customer', 'message', 'grant'])('refuses a forged %s binding before memory output', async field => {
    const forged = structuredClone(reference);
    if (field === 'tenant') forged.principal.orgId = 'foreign';
    if (field === 'customer') forged.principal.customerId = 'jordan';
    if (field === 'message') forged.messageIdHash = 'f'.repeat(64);
    if (field === 'grant') forged.principal.delegationId = uuid(10);
    await expect(flow().project(forged)).rejects.toThrow();
    expect(await canonical()).toMatchObject({ version: 0, step: 'queued', state: 2 });
  });

  it('reads canonical cancellation and prevents enrollment or completion', async () => {
    await call('ambassadors_a2a_cancel_with_delegation', { p_org: 'northline', p_customer: 'maya', p_principal: 'personal_agent_demo', p_delegation_id: grantId, p_task_id: reference.taskId });
    expect(await flow().project(reference)).toMatchObject({ status: 'canceled', actions: [] });
    const now = Date.now(); await expect(flow().enroll(reference, { dueAtMs: now, deadlineAtMs: now + 60_000 })).rejects.toThrow();
    expect(await db.sql('select count(*) from ambassadors_worker_private.jobs;')).toBe(0);
  });

  it('rejects stale canonical version and fence through existing SQL with no duplicate advance', async () => {
    const args = { p_org: 'northline', p_customer: 'maya', p_principal: 'personal_agent_demo', p_delegation_id: grantId,
      p_message_id_hash: messageIdHash, p_task_id: reference.taskId, p_expected_version: claim.version,
      p_lease_token: claim.leaseToken, p_lease_fence: claim.leaseFence, p_step: 'profile_loaded', p_response: null };
    await call('ambassadors_a2a_advance_with_delegation', args);
    await expect(call('ambassadors_a2a_advance_with_delegation', args)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(call('ambassadors_a2a_advance_with_delegation', { ...args, p_expected_version: 1, p_lease_fence: claim.leaseFence + 1, p_step: 'proposals_ready' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await canonical()).toMatchObject({ version: 1, step: 'profile_loaded', state: 2 });
  });
});
