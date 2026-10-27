import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CustomerAgentBrain, CustomerAgentTask } from '../../src/server/agents/customer-agent';
import { bootstrap } from '../../src/server/agents/customer-agent';
import type { Principal } from '../../src/server/auth';
import { fileURLToPath } from 'node:url';

const database = process.env.AMBASSADORS_IDENTITY_TEST_DATABASE_URL;
const databaseName = 'ambassadors_identity_test';
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const seedSql = readFileSync(fileURLToPath(new URL('../../scripts/seed.sql', import.meta.url)), 'utf8');
if (database) {
  const parsed = new URL(database);
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.replace(/^\[|\]$/g, ''))
    || decodeURIComponent(parsed.pathname.slice(1)) !== databaseName) {
    throw new Error('Customer agent persistence tests require the isolated local ambassadors_identity_test database.');
  }
}

const quote = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${quote(JSON.stringify(value))}::jsonb`;
const idempotencyKey = (prefix: string) => `${prefix}-${randomUUID()}`;

function sql<T = unknown>(statement: string): T {
  try {
    const result = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      input: statement,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    return (result === 't' ? true : result === 'f' ? false : result ? JSON.parse(result) : undefined) as T;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    throw new Error(stderr.match(/ERROR:\s+([A-Z_]+)/)?.[1] || stderr.trim() || 'Customer agent database query failed');
  }
}

function service<T = unknown>(statement: string): T {
  return sql<T>(`set role service_role; ${statement}`);
}

function rpc<T = unknown>(name: string, args: string): T {
  return service<T>(`select public.${name}(${args})::text;`);
}

function count(table: string): number {
  return sql<number>(`select count(*) from public.${table};`);
}

function customerPrincipal(customerId = 'maya'): Principal {
  return {
    actorId: customerId,
    role: 'customer',
    customerId,
    orgId: 'northline',
    expiresAt: Date.now() + 60_000,
  };
}

function bootstrapSql(customerId: string, key = idempotencyKey('bootstrap')) {
  return rpc('ambassadors_bootstrap_customer_agent', `${quote('northline')},${quote(customerId)},${quote(key)}`);
}

function grantConsent(customerId: string, key = idempotencyKey('memory-consent'), expiresInSeconds = 3600) {
  return rpc('ambassadors_grant_memory_consent', `${quote('northline')},${quote(customerId)},${json({
    purpose: 'recommendations', expiresInSeconds, idempotencyKey: key,
  })}`);
}

function saveMemory(
  customerId: string,
  consentId: string,
  key: string,
  value: string[],
  extra: Record<string, unknown> = {},
  requestKey = idempotencyKey('memory-save'),
) {
  return rpc('ambassadors_save_agent_memory', `${quote('northline')},${quote(customerId)},${json({
    consentId, key, value, idempotencyKey: requestKey, ...extra,
  })}`);
}

function createTask(customerId: string, key = idempotencyKey('task-create')): CustomerAgentTask {
  return rpc('ambassadors_create_agent_task', `${quote('northline')},${quote(customerId)},${json({
    kind: 'prepare_recommendations', idempotencyKey: key,
  })}`);
}

function readBrain(customerId: string): CustomerAgentBrain {
  return rpc('ambassadors_get_customer_agent_brain', `${quote('northline')},${quote(customerId)}`);
}

function advanceTask(
  customerId: string,
  taskId: string,
  payload: Record<string, unknown>,
): CustomerAgentTask {
  return rpc('ambassadors_advance_agent_task', `${quote('northline')},${quote(customerId)},${quote(taskId)}::uuid,${json(payload)}`);
}

function readTask(customerId: string, taskId: string): CustomerAgentTask {
  return rpc('ambassadors_get_agent_task', `${quote('northline')},${quote(customerId)},${quote(taskId)}::uuid`);
}

function runSql(statement: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1']);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stdout: stdout.trim(), stderr }));
    child.stdin.end(statement);
  });
}

describe.skipIf(!database)('customer agent persistence', () => {
  beforeEach(() => sql(seedSql));

  it('creates one stable customer agent under concurrent get-or-create calls', async () => {
    const actor = quote('maya');
    const call = `set role service_role; select to_jsonb(public.ambassadors_resolve_customer_agent('northline',${actor}))::text;`;
    const results = await Promise.all([runSql(call), runSql(call)]);
    expect(results.every(result => result.code === 0)).toBe(true);
    const ids = results.map(result => JSON.parse(result.stdout));
    expect(ids[0]).toBe(ids[1]);
    expect(count('customer_agents')).toBe(1);
    expect(sql<number>("select count(*) from public.agent_events where event_type='customer_agent_created';")).toBe(1);
    expect(service<boolean>("select has_table_privilege('service_role','public.customer_agents','select');")).toBe(true);
  });

  it('requires a customer principal, returns only the owner brain, and denies browser table and RPC access', async () => {
    await expect(bootstrap({ ...customerPrincipal(), actorId: 'jordan' }, idempotencyKey('mismatch')))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(bootstrap({ ...customerPrincipal(), role: 'operator', customerId: undefined }, idempotencyKey('staff')))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' });

    const maya = bootstrapSql('maya') as { id: string; customerId: string; status: string };
    const jordan = bootstrapSql('jordan') as { id: string; customerId: string; status: string };
    expect(maya.id).not.toBe(jordan.id);
    const brain = readBrain('maya');
    expect(brain.agent).toMatchObject({ id: maya.id, customerId: 'maya', status: 'active' });
    expect(brain.memories).toEqual([]);

    expect(sql<boolean>("select relrowsecurity from pg_class where oid='public.customer_agents'::regclass;")).toBe(true);
    expect(sql<boolean>("select not has_table_privilege('anon','public.customer_agents','select') and not has_table_privilege('authenticated','public.agent_memories','select') and not has_table_privilege('anon','public.customer_agent_receipts','select') and not has_table_privilege('authenticated','public.customer_agent_receipts','select');")).toBe(true);
    expect(service<boolean>("select has_table_privilege('service_role','public.customer_agent_receipts','insert') and not has_table_privilege('service_role','public.customer_agent_receipts','update') and not has_table_privilege('service_role','public.customer_agent_receipts','delete');")).toBe(true);
    expect(sql<boolean>("select not has_function_privilege('anon','public.ambassadors_get_customer_agent_brain(text,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_advance_agent_task(text,text,uuid,jsonb)','execute');")).toBe(true);
  });

  it('persists explicit memory consent, customer-confirmed provenance, corrections, expiry, and revocation scrubbing', async () => {
    const consent = grantConsent('maya') as { id: string; purpose: string; brainRevision: number };
    expect(consent.purpose).toBe('recommendations');
    expect(() => saveMemory('maya', randomUUID(), 'preferred_styles', ['minimal'])).toThrow('CONSENT_REQUIRED');

    const saveKey = idempotencyKey('memory-save-first');
    const first = saveMemory('maya', consent.id, 'preferred_styles', ['minimal'], {}, saveKey) as {
      id: string; revision: number; value: string[]; consentId: string;
      provenance: { kind: string; actorId: string; receiptId: string };
    };
    expect(first).toMatchObject({ revision: 1, value: ['minimal'], consentId: consent.id,
      provenance: { kind: 'customer_confirmation', actorId: 'maya' } });
    expect(first.provenance.receiptId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(sql<boolean>(`select exists (select 1 from public.customer_agent_receipts where id=${quote(first.provenance.receiptId)}::uuid and customer_id='maya' and memory_consent_id=${quote(consent.id)}::uuid and kind='customer_confirmation' and action='memory_saved' and status='persisted');`)).toBe(true);
    expect(sql<boolean>("select not exists (select 1 from information_schema.columns where table_schema='public' and table_name='customer_agent_receipts' and column_name in ('value','value_json'));" )).toBe(true);
    expect(() => saveMemory('maya', consent.id, 'preferred_styles', ['classic'])).toThrow('CONFLICT');

    const corrected = saveMemory('maya', consent.id, 'preferred_styles', ['classic'], { supersedesId: first.id }) as { id: string; revision: number };
    expect(corrected.revision).toBe(2);
    let brain = readBrain('maya');
    expect(brain.memories).toHaveLength(1);
    expect(brain.memories[0]).toMatchObject({ id: corrected.id, key: 'preferred_styles', value: ['classic'], revision: 2,
      agentId: brain.agent.id, consentId: consent.id,
      provenance: { kind: 'customer_confirmation', actorId: 'maya' } });
    expect(brain.memories[0].provenance.receiptId).toMatch(/^[0-9a-f-]{36}$/i);

    const eventData = sql<string>("select to_json(coalesce(string_agg(redacted_data::text, ' '), ''))::text from public.agent_events where event_type like 'agent_memory_%';");
    expect(eventData).not.toContain('classic');
    expect(eventData).not.toContain('minimal');
    expect(sql<string>(`select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text from public.mutation_receipts where action like 'agent_memory_save:%';`)).toContain('classic');

    const revoke = rpc<{ revoked: boolean; scrubbedMemoryCount: number }>(
      'ambassadors_revoke_memory_consent', `${quote('northline')},${quote('maya')},${quote(consent.id)}::uuid,${quote(idempotencyKey('memory-revoke'))}`,
    );
    expect(revoke).toMatchObject({ revoked: true, scrubbedMemoryCount: 2 });
    const replay = saveMemory('maya', consent.id, 'preferred_styles', ['minimal'], {}, saveKey) as Record<string, unknown>;
    expect(replay).toMatchObject({ id: first.id, provenance: { kind: 'customer_confirmation', actorId: 'maya' } });
    expect(JSON.stringify(replay)).not.toContain('minimal');
    brain = readBrain('maya');
    expect(brain.memories).toEqual([]);
    expect(sql<number>(`select count(*) from public.agent_memories where memory_consent_id=${quote(consent.id)}::uuid and (status <> 'revoked' or value_json <> '[]'::jsonb);`)).toBe(0);
    expect(sql<number>(`select count(*) from public.customer_agent_receipts where memory_consent_id=${quote(consent.id)}::uuid;`)).toBe(2);
    expect(sql<string>(`select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text from public.mutation_receipts where action='agent_memory_save:maya';`)).not.toContain('minimal');
    expect(sql<string>(`select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text from public.mutation_receipts where action='agent_memory_save:maya';`)).not.toContain('classic');

    const expiring = grantConsent('maya', idempotencyKey('expiring-consent'), 60) as { id: string };
    saveMemory('maya', expiring.id, 'preferred_colors', ['navy']);
    sql(`update public.agent_memory_consents set expires_at=clock_timestamp()-interval '1 second' where id=${quote(expiring.id)}::uuid;`);
    brain = readBrain('maya');
    expect(brain.memoryConsentId).toBeNull();
    expect(brain.memories).toEqual([]);
    expect(() => saveMemory('maya', expiring.id, 'preferred_colors', ['navy'])).toThrow('CONSENT_REQUIRED');
  });

  it('persists versioned recommendation checkpoints, replays idempotently, and invalidates after memory changes', () => {
    const created = createTask('maya');
    expect(created).toMatchObject({ kind: 'prepare_recommendations', state: 'queued', version: 0 });
    expect(created.checkpoint).toMatchObject({ step: 'queued', brainRevision: 0, memoryConsentId: null });

    const firstPayload = {
      expectedVersion: 0, brainRevision: 0, memoryConsentId: null,
      state: 'running', checkpoint: { step: 'profile_loaded', brainRevision: 0, memoryConsentId: null },
      idempotencyKey: idempotencyKey('advance-profile'),
    };
    const profileLoaded = advanceTask('maya', created.id, firstPayload);
    expect(profileLoaded).toMatchObject({ state: 'running', version: 1, checkpoint: { step: 'profile_loaded' } });
    expect(advanceTask('maya', created.id, firstPayload)).toEqual(profileLoaded);
    expect(() => advanceTask('maya', created.id, { ...firstPayload, expectedVersion: 9 })).toThrow('CONFLICT');

    const proposalsPayload = {
      expectedVersion: 1, brainRevision: 0, memoryConsentId: null,
      state: 'input_required', checkpoint: {
        step: 'proposals_ready', brainRevision: 0, memoryConsentId: null,
        proposals: { proposals: [{ productId: 'denim-wide-01', priceCents: 8900, rationale: 'Matches a catalog preference.' }],
          requiresCustomerApproval: true, simulated: true },
      }, idempotencyKey: idempotencyKey('advance-proposals'),
    };
    expect(() => advanceTask('maya', created.id, {
      ...proposalsPayload,
      checkpoint: { ...proposalsPayload.checkpoint, proposals: {
        ...proposalsPayload.checkpoint.proposals,
        proposals: [{ productId: 'denim-wide-01', priceCents: 1, rationale: 'Forged price.' }],
      } },
      idempotencyKey: idempotencyKey('advance-forged-price'),
    })).toThrow('INVALID_INPUT');
    const proposalsReady = advanceTask('maya', created.id, proposalsPayload);
    expect(proposalsReady).toMatchObject({ state: 'input_required', version: 2, checkpoint: { step: 'proposals_ready' } });
    expect(proposalsReady.checkpoint?.proposals).toEqual(proposalsPayload.checkpoint.proposals);
    expect(advanceTask('maya', created.id, proposalsPayload)).toEqual(proposalsReady);
    sql("update public.products set price_cents=8899 where org_id='northline' and id='denim-wide-01';");
    expect(readTask('maya', created.id)).toEqual(proposalsReady);

    const consent = grantConsent('maya') as { id: string };
    saveMemory('maya', consent.id, 'preferred_styles', ['minimal']);
    const stale = readTask('maya', created.id);
    expect(stale.stale).toBe(false);
    expect(stale.state).toBe('queued');
    expect(stale.version).toBe(4);
    expect(stale.checkpoint).toMatchObject({ step: 'queued' });

    expect(count('orders')).toBe(0);
    expect(count('action_receipts')).toBe(0);
    expect(count('demo_consents')).toBe(0);
    expect(sql<number>("select count(*) from public.agent_events where event_type='customer_agent_task_checkpointed';")).toBe(2);
  });

  it('scrubs expired memory and resets proposal checkpoints and their replay receipts', () => {
    const consent = grantConsent('maya', idempotencyKey('expiring-task-consent'), 60) as { id: string };
    saveMemory('maya', consent.id, 'preferred_styles', ['technical']);
    const brain = readBrain('maya');
    const task = createTask('maya');
    const profile = advanceTask('maya', task.id, {
      expectedVersion: 0, brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id,
      state: 'running', checkpoint: { step: 'profile_loaded', brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id },
      idempotencyKey: idempotencyKey('expiring-task-profile'),
    });
    const proposalsKey = idempotencyKey('expiring-task-proposals');
    advanceTask('maya', task.id, {
      expectedVersion: profile.version, brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id,
      state: 'input_required', checkpoint: {
        step: 'proposals_ready', brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id,
        proposals: { proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'Matches your technical style.' }],
          requiresCustomerApproval: true, simulated: true },
      }, idempotencyKey: proposalsKey,
    });
    sql(`update public.agent_memory_consents set expires_at=clock_timestamp()-interval '1 second' where id=${quote(consent.id)}::uuid;`);

    const resumed = readTask('maya', task.id);
    expect(resumed).toMatchObject({ state: 'queued', version: 3, checkpoint: { step: 'queued' }, stale: false });
    expect(sql<number>(`select count(*) from public.agent_memories where memory_consent_id=${quote(consent.id)}::uuid and (value_json <> '[]'::jsonb or status <> 'expired');`)).toBe(0);
    expect(sql<string>("select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text from public.mutation_receipts where action='agent_task_advance:maya';")).not.toContain('technical');
    expect(sql<string>("select to_json(coalesce(string_agg(redacted_data::text, ' '), ''))::text from public.agent_events where event_type like 'agent_memory_%' or event_type like 'customer_agent_task_%';")).not.toContain('technical');
    expect(count('orders')).toBe(0);
    expect(count('action_receipts')).toBe(0);
  });

  it('keeps task ownership private, supports cancellation, and does not turn tasks into orders', () => {
    const task = createTask('maya');
    expect(() => readTask('jordan', task.id)).toThrow('NOT_FOUND');
    const advancePayload = {
      expectedVersion: task.version, brainRevision: task.brainRevision, memoryConsentId: task.memoryConsentId,
      state: 'running', checkpoint: { step: 'profile_loaded', brainRevision: task.brainRevision, memoryConsentId: task.memoryConsentId },
      idempotencyKey: idempotencyKey('profile-before-cancel'),
    };
    const profileLoaded = advanceTask('maya', task.id, advancePayload);
    const cancelKey = idempotencyKey('cancel-task');
    const canceled = rpc<CustomerAgentTask>(
      'ambassadors_cancel_agent_task', `${quote('northline')},${quote('maya')},${quote(task.id)}::uuid,${json({ expectedVersion: profileLoaded.version, idempotencyKey: cancelKey })}`,
    );
    expect(canceled).toMatchObject({ state: 'canceled', version: profileLoaded.version + 1, receipt: { action: 'canceled', status: 'persisted' } });
    expect(advanceTask('maya', task.id, advancePayload)).toEqual(profileLoaded);
    expect(rpc<CustomerAgentTask>(
      'ambassadors_cancel_agent_task', `${quote('northline')},${quote('maya')},${quote(task.id)}::uuid,${json({ expectedVersion: profileLoaded.version, idempotencyKey: cancelKey })}`,
    )).toEqual(canceled);
    expect(() => rpc(
      'ambassadors_cancel_agent_task', `${quote('northline')},${quote('maya')},${quote(task.id)}::uuid,${json({ expectedVersion: task.version + 99, idempotencyKey: idempotencyKey('cancel-stale') })}`,
    )).toThrow('CONFLICT');
    expect(() => advanceTask('maya', task.id, {
      expectedVersion: canceled.version, brainRevision: canceled.brainRevision,
      memoryConsentId: canceled.memoryConsentId, state: 'running',
      checkpoint: { step: 'profile_loaded', brainRevision: canceled.brainRevision, memoryConsentId: canceled.memoryConsentId },
      idempotencyKey: idempotencyKey('advance-canceled'),
    })).toThrow('CONFLICT');
    expect(count('orders')).toBe(0);
    expect(count('action_receipts')).toBe(0);
  });
});

describe('customer agent principal guard without a configured database', () => {
  it('rejects non-customer principals before attempting database access', async () => {
    await expect(bootstrap({
      actorId: 'operator_demo', role: 'operator', orgId: 'northline', expiresAt: Date.now() + 60_000,
    }, idempotencyKey('operator-bootstrap'))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});
