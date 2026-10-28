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

function cancelTask(customerId: string, taskId: string, expectedVersion: number, key = idempotencyKey('task-cancel')): CustomerAgentTask {
  return rpc('ambassadors_cancel_agent_task', `${quote('northline')},${quote(customerId)},${quote(taskId)}::uuid,${json({ expectedVersion, idempotencyKey: key })}`);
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
    expect(() => saveMemory('maya', consent.id, 'preferred_styles', ['minimal'], {}, saveKey)).toThrow('CONSENT_REQUIRED');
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

  it.each(['revoke', 'expire'] as const)('scrubs proposal replays on canceled tasks after consent %s', (consentTransition) => {
    const consent = grantConsent('maya', idempotencyKey(`canceled-${consentTransition}-consent`)) as { id: string };
    const brain = readBrain('maya');
    const task = createTask('maya');
    const profile = advanceTask('maya', task.id, {
      expectedVersion: 0, brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id,
      state: 'running', checkpoint: { step: 'profile_loaded', brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id },
      idempotencyKey: idempotencyKey('canceled-task-profile'),
    });
    const proposalPayload = {
      expectedVersion: profile.version, brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id,
      state: 'input_required', checkpoint: {
        step: 'proposals_ready', brainRevision: brain.agent.brainRevision, memoryConsentId: consent.id,
        proposals: { proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'PRIVATE_CANCELED_PROPOSAL_MARKER' }],
          requiresCustomerApproval: true, simulated: true },
      }, idempotencyKey: idempotencyKey('canceled-task-proposals'),
    };
    const ready = advanceTask('maya', task.id, proposalPayload);
    expect(ready.state).toBe('input_required');
    const canceled = cancelTask('maya', task.id, ready.version);
    expect(canceled).toMatchObject({ state: 'canceled', version: ready.version + 1, checkpoint: { step: 'queued' } });

    if (consentTransition === 'revoke') {
      rpc('ambassadors_revoke_memory_consent', `${quote('northline')},${quote('maya')},${quote(consent.id)}::uuid,${quote(idempotencyKey('revoke-canceled-task'))}`);
    } else {
      sql(`update public.agent_memory_consents set expires_at=clock_timestamp()-interval '1 second' where id=${quote(consent.id)}::uuid;`);
    }

    const replay = advanceTask('maya', task.id, proposalPayload);
    expect(replay).toMatchObject({ state: 'canceled', version: canceled.version, checkpoint: { step: 'queued' } });
    expect(replay.checkpoint).not.toHaveProperty('proposals');
    expect(JSON.stringify(replay)).not.toContain('PRIVATE_CANCELED_PROPOSAL_MARKER');
    const current = readTask('maya', task.id);
    expect(current).toMatchObject({ state: 'canceled', version: canceled.version, checkpoint: { step: 'queued' } });
    expect(current.checkpoint).not.toHaveProperty('proposals');
    const receipts = sql<string>(`select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text from public.mutation_receipts where org_id='northline' and action='agent_task_advance:maya' and response_json->>'id'=${quote(task.id)};`);
    expect(receipts).not.toContain('PRIVATE_CANCELED_PROPOSAL_MARKER');
    expect(count('orders')).toBe(0);
  });

  it('retires prior consent memory when granting a new memory consent', () => {
    const priorGrantKey = idempotencyKey('prior-memory-consent');
    const prior = grantConsent('maya', priorGrantKey) as { id: string; expiresAt: string };
    const priorMemory = saveMemory('maya', prior.id, 'preferred_styles', ['minimal']) as {
      id: string; value: string[]; provenance: { receiptId: string };
    };

    const current = grantConsent('maya', idempotencyKey('current-memory-consent')) as { id: string };
    expect(current.id).not.toBe(prior.id);
    const brain = readBrain('maya');
    expect(brain.memoryConsentId).toBe(current.id);
    expect(brain.memories).toEqual([]);

    const retired = sql<{ status: string; value: string[]; receiptId: string }>(`select jsonb_build_object(
      'status', status, 'value', value_json, 'receiptId', source_receipt_id
    )::text from public.agent_memories where id=${quote(priorMemory.id)}::uuid;`);
    expect(retired).toMatchObject({ status: 'expired', value: [], receiptId: priorMemory.provenance.receiptId });
    expect(sql<boolean>(`select expires_at <= clock_timestamp() and scrubbed_at is not null and revoked_at is null from public.agent_memory_consents where id=${quote(prior.id)}::uuid;`)).toBe(true);
    expect(sql<string>(`select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text from public.mutation_receipts where org_id='northline' and action='agent_memory_save:maya' and response_json->>'id'=${quote(priorMemory.id)};`)).not.toContain('minimal');
    expect(sql<number>(`select count(*) from public.agent_events where org_id='northline' and event_type='agent_memory_consent_superseded' and redacted_data->>'consentId'=${quote(prior.id)} and redacted_data->>'reason'='consent_replaced';`)).toBe(1);
    const priorReplay = grantConsent('maya', priorGrantKey) as { id: string; expiresAt: string };
    expect(priorReplay.id).toBe(prior.id);
    expect(Date.parse(priorReplay.expiresAt)).toBeLessThanOrEqual(Date.now());

    const replacement = saveMemory('maya', current.id, 'preferred_styles', ['classic']) as {
      id: string; value: string[]; revision: number; supersedesId: string | null; consentId: string;
    };
    expect(replacement).toMatchObject({ value: ['classic'], revision: 2, supersedesId: null, consentId: current.id });
    expect(readBrain('maya').memories).toMatchObject([{ id: replacement.id, value: ['classic'], revision: 2 }]);
    expect(() => saveMemory('maya', prior.id, 'preferred_styles', ['classic'])).toThrow('CONSENT_REQUIRED');
  });

  it('allows owner revocation after profile consent withdrawal, then closes customer-agent access', () => {
    bootstrapSql('maya');
    const consent = grantConsent('maya') as { id: string };
    const memoryKey = idempotencyKey('memory-save-before-withdrawal');
    const memory = saveMemory('maya', consent.id, 'preferred_styles', ['minimal'], {}, memoryKey) as { id: string };
    const task = createTask('maya');
    const profilePayload = {
      expectedVersion: task.version, brainRevision: task.brainRevision, memoryConsentId: consent.id,
      state: 'running', checkpoint: { step: 'profile_loaded', brainRevision: task.brainRevision, memoryConsentId: consent.id },
      idempotencyKey: idempotencyKey('withdrawal-task-profile'),
    };
    const profile = advanceTask('maya', task.id, profilePayload);
    const proposalPayload = {
      expectedVersion: profile.version, brainRevision: profile.brainRevision, memoryConsentId: consent.id,
      state: 'input_required', checkpoint: {
        step: 'proposals_ready', brainRevision: profile.brainRevision, memoryConsentId: consent.id,
        proposals: { proposals: [{ productId: 'tee-black-01', priceCents: 3200, rationale: 'PRIVATE_WITHDRAWAL_PROPOSAL_MARKER' }],
          requiresCustomerApproval: true, simulated: true },
      }, idempotencyKey: idempotencyKey('withdrawal-task-proposals'),
    };
    advanceTask('maya', task.id, proposalPayload);
    sql("update public.customers set consented=false where org_id='northline' and id='maya';");

    const args = `${quote('northline')},${quote('maya')},${quote(consent.id)}::uuid,${quote(idempotencyKey('revoke-withdrawal'))}`;
    const first = rpc<{ revoked: boolean; scrubbedMemoryCount: number }>('ambassadors_revoke_memory_consent', args);
    expect(first).toMatchObject({ revoked: true, scrubbedMemoryCount: 1 });
    expect(rpc('ambassadors_revoke_memory_consent', args)).toEqual(first);
    expect(sql<boolean>(`select c.revoked_at is not null and m.status='revoked' and m.value_json='[]'::jsonb
      from public.agent_memory_consents c join public.agent_memories m on m.memory_consent_id=c.id
      where c.id=${quote(consent.id)}::uuid and c.org_id='northline';`)).toBe(true);
    expect(sql<boolean>(`select not (response_json ? 'value') from public.mutation_receipts
      where org_id='northline' and action='agent_memory_save:maya' and idempotency_key=${quote(memoryKey)}
        and response_json->>'id'=${quote(memory.id)};`)).toBe(true);
    expect(sql<boolean>(`select state='queued' and not (checkpoint_json ? 'proposals') from public.agent_tasks
      where org_id='northline' and id=${quote(task.id)}::uuid;`)).toBe(true);
    expect(sql<number>(`select count(*) from public.mutation_receipts where org_id='northline'
      and action='agent_task_advance:maya' and response_json->>'id'=${quote(task.id)}
      and response_json->'checkpoint' ? 'proposals';`)).toBe(0);
    expect(sql<string>(`select to_json(coalesce(string_agg(response_json::text, ' '), ''))::text
      from public.mutation_receipts where org_id='northline' and action='agent_task_advance:maya'
        and response_json->>'id'=${quote(task.id)};`)).not.toContain('PRIVATE_WITHDRAWAL_PROPOSAL_MARKER');
    expect(() => readBrain('maya')).toThrow('UNAUTHORIZED');
    expect(() => readTask('maya', task.id)).toThrow('UNAUTHORIZED');
    expect(() => advanceTask('maya', task.id, profilePayload)).toThrow('UNAUTHORIZED');
    expect(() => grantConsent('maya')).toThrow('UNAUTHORIZED');
    expect(() => saveMemory('maya', consent.id, 'preferred_styles', ['minimal'])).toThrow('UNAUTHORIZED');
    expect(() => createTask('maya')).toThrow('UNAUTHORIZED');
    expect(sql<number>(`select count(*) from public.agent_memory_consents where org_id='northline' and customer_id='maya';`)).toBe(1);
  });

  it('does not reveal or revoke another customer consent', () => {
    bootstrapSql('maya');
    bootstrapSql('jordan');
    const foreignConsent = grantConsent('jordan') as { id: string };
    const foreignMemory = saveMemory('jordan', foreignConsent.id, 'preferred_styles', ['technical']) as { id: string };
    const args = `${quote('northline')},${quote('maya')},${quote(foreignConsent.id)}::uuid,${quote(idempotencyKey('revoke-foreign'))}`;
    expect(() => rpc('ambassadors_revoke_memory_consent', args)).toThrow('NOT_FOUND');
    expect(sql<boolean>(`select c.revoked_at is null and m.value_json='["technical"]'::jsonb
      from public.agent_memory_consents c join public.agent_memories m on m.memory_consent_id=c.id
      where c.id=${quote(foreignConsent.id)}::uuid and m.id=${quote(foreignMemory.id)}::uuid;`)).toBe(true);
  });

  it('rejects wrong-organization memory and task RPCs without changing customer rows, receipts, or events', () => {
    bootstrapSql('maya');
    const consent = grantConsent('maya') as { id: string };
    saveMemory('maya', consent.id, 'preferred_styles', ['minimal']);
    const task = createTask('maya');
    const queuedPayload = {
      expectedVersion: task.version, brainRevision: task.brainRevision, memoryConsentId: task.memoryConsentId,
      state: 'running', checkpoint: {
        step: 'profile_loaded', brainRevision: task.brainRevision, memoryConsentId: task.memoryConsentId,
      }, idempotencyKey: idempotencyKey('wrong-org-advance'),
    };
    const before = sql<Record<string, number>>(`select jsonb_build_object(
      'customers',(select count(*) from public.customers where org_id in ('northline','other-org')),
      'agents',(select count(*) from public.customer_agents where org_id in ('northline','other-org')),
      'consents',(select count(*) from public.agent_memory_consents where org_id in ('northline','other-org')),
      'memories',(select count(*) from public.agent_memories where org_id in ('northline','other-org')),
      'tasks',(select count(*) from public.agent_tasks where org_id in ('northline','other-org')),
      'confirmationReceipts',(select count(*) from public.customer_agent_receipts where org_id in ('northline','other-org')),
      'mutationReceipts',(select count(*) from public.mutation_receipts where org_id in ('northline','other-org')),
      'events',(select count(*) from public.agent_events where org_id in ('northline','other-org'))
    );`);

    expect(() => rpc('ambassadors_get_customer_agent_brain', `${quote('other-org')},${quote('maya')}`))
      .toThrow('UNAUTHORIZED');
    expect(() => rpc('ambassadors_save_agent_memory', `${quote('other-org')},${quote('maya')},${json({
      consentId: consent.id, key: 'preferred_styles', value: ['classic'], idempotencyKey: idempotencyKey('wrong-org-memory'),
    })}`)).toThrow('INVALID_INPUT');
    expect(() => rpc('ambassadors_get_agent_task', `${quote('other-org')},${quote('maya')},${quote(task.id)}::uuid`))
      .toThrow('INVALID_INPUT');
    expect(() => rpc('ambassadors_advance_agent_task', `${quote('other-org')},${quote('maya')},${quote(task.id)}::uuid,${json(queuedPayload)}`))
      .toThrow('INVALID_INPUT');
    expect(() => rpc('ambassadors_cancel_agent_task', `${quote('other-org')},${quote('maya')},${quote(task.id)}::uuid,${json({
      expectedVersion: task.version, idempotencyKey: idempotencyKey('wrong-org-cancel'),
    })}`)).toThrow('INVALID_INPUT');

    const after = sql<Record<string, number>>(`select jsonb_build_object(
      'customers',(select count(*) from public.customers where org_id in ('northline','other-org')),
      'agents',(select count(*) from public.customer_agents where org_id in ('northline','other-org')),
      'consents',(select count(*) from public.agent_memory_consents where org_id in ('northline','other-org')),
      'memories',(select count(*) from public.agent_memories where org_id in ('northline','other-org')),
      'tasks',(select count(*) from public.agent_tasks where org_id in ('northline','other-org')),
      'confirmationReceipts',(select count(*) from public.customer_agent_receipts where org_id in ('northline','other-org')),
      'mutationReceipts',(select count(*) from public.mutation_receipts where org_id in ('northline','other-org')),
      'events',(select count(*) from public.agent_events where org_id in ('northline','other-org'))
    );`);
    expect(after).toEqual(before);
    expect(sql<number>(`select (select count(*) from public.customers where org_id='other-org')
      + (select count(*) from public.customer_agents where org_id='other-org')
      + (select count(*) from public.agent_memory_consents where org_id='other-org')
      + (select count(*) from public.agent_memories where org_id='other-org')
      + (select count(*) from public.agent_tasks where org_id='other-org')
      + (select count(*) from public.customer_agent_receipts where org_id='other-org')
      + (select count(*) from public.mutation_receipts where org_id='other-org')
      + (select count(*) from public.agent_events where org_id='other-org');`)).toBe(0);
  });

  it('does not let a foreign customer advance or cancel the owner’s queued task', () => {
    bootstrapSql('maya');
    bootstrapSql('jordan');
    const task = createTask('maya');
    const before = sql<Record<string, unknown>>(`select jsonb_build_object(
      'state',state,'version',version,'brainRevision',brain_revision,'memoryConsentId',memory_consent_id,
      'checkpoint',checkpoint_json,'receipt',receipt_json,'updatedAt',updated_at
    ) from public.agent_tasks where org_id='northline' and customer_id='maya' and id=${quote(task.id)}::uuid;`);
    const queuedPayload = {
      expectedVersion: task.version, brainRevision: task.brainRevision, memoryConsentId: task.memoryConsentId,
      state: 'running', checkpoint: {
        step: 'profile_loaded', brainRevision: task.brainRevision, memoryConsentId: task.memoryConsentId,
      }, idempotencyKey: idempotencyKey('foreign-task-advance'),
    };

    expect(() => advanceTask('jordan', task.id, queuedPayload)).toThrow('NOT_FOUND');
    expect(() => cancelTask('jordan', task.id, task.version, idempotencyKey('foreign-task-cancel'))).toThrow('NOT_FOUND');

    const after = sql<Record<string, unknown>>(`select jsonb_build_object(
      'state',state,'version',version,'brainRevision',brain_revision,'memoryConsentId',memory_consent_id,
      'checkpoint',checkpoint_json,'receipt',receipt_json,'updatedAt',updated_at
    ) from public.agent_tasks where org_id='northline' and customer_id='maya' and id=${quote(task.id)}::uuid;`);
    expect(after).toEqual(before);
    expect(sql<number>(`select count(*) from public.mutation_receipts
      where org_id='northline' and action in ('agent_task_advance:jordan','agent_task_cancel:jordan')
        and response_json->>'id'=${quote(task.id)};`)).toBe(0);
    expect(sql<number>(`select count(*) from public.agent_events
      where org_id='northline' and redacted_data->>'taskId'=${quote(task.id)}
        and event_type in ('customer_agent_task_checkpointed','customer_agent_task_canceled');`)).toBe(0);
  });

  it('scrubs expired memory and its replay value while preserving content-free provenance', () => {
    bootstrapSql('maya');
    const consent = grantConsent('maya', idempotencyKey('expired-memory-consent'), 60) as { id: string };
    const saveKey = idempotencyKey('expired-memory-save');
    const saved = saveMemory('maya', consent.id, 'preferred_colors', ['navy'], {}, saveKey) as {
      id: string; value: string[]; revision: number; provenance: { receiptId: string };
    };
    sql(`update public.agent_memory_consents set expires_at=clock_timestamp()-interval '1 second'
      where org_id='northline' and customer_id='maya' and id=${quote(consent.id)}::uuid;`);

    const brain = readBrain('maya');
    expect(brain.memoryConsentId).toBeNull();
    expect(brain.memories).toEqual([]);
    const persisted = sql<Record<string, unknown>>(`select jsonb_build_object(
      'status',m.status,'value',m.value_json,'key',m.memory_key,'revision',m.revision,
      'consentId',m.memory_consent_id,'sourceType',m.source_type,'sourceActorId',m.source_actor_id,
      'sourceReceiptId',m.source_receipt_id,'receiptKind',r.kind,'receiptAction',r.action,'receiptStatus',r.status
    ) from public.agent_memories m join public.customer_agent_receipts r on r.id=m.source_receipt_id
      where m.org_id='northline' and m.customer_id='maya' and m.id=${quote(saved.id)}::uuid;`);
    expect(persisted).toMatchObject({
      status: 'expired', value: [], key: 'preferred_colors', revision: saved.revision,
      consentId: consent.id, sourceType: 'customer_confirmation', sourceActorId: 'maya',
      sourceReceiptId: saved.provenance.receiptId, receiptKind: 'customer_confirmation',
      receiptAction: 'memory_saved', receiptStatus: 'persisted',
    });
    expect(sql<boolean>(`select not (response_json ? 'value') from public.mutation_receipts
      where org_id='northline' and action='agent_memory_save:maya' and idempotency_key=${quote(saveKey)}
        and response_json->>'id'=${quote(saved.id)};`)).toBe(true);
    expect(sql<number>(`select count(*) from public.agent_events where org_id='northline'
      and event_type='agent_memory_consent_expired' and redacted_data->>'expiredConsentCount'='1'
        and redacted_data->>'scrubbedMemoryCount'='1';`)).toBe(1);
    expect(sql<string>(`select to_json(coalesce(string_agg(redacted_data::text, ' '), ''))::text
      from public.agent_events where org_id='northline' and event_type like 'agent_memory_%';`)).not.toContain('navy');

    expect(() => saveMemory('maya', consent.id, 'preferred_colors', ['navy'], {}, saveKey)).toThrow('CONSENT_REQUIRED');
    expect(sql<boolean>(`select not (response_json ? 'value') from public.mutation_receipts
      where org_id='northline' and action='agent_memory_save:maya' and idempotency_key=${quote(saveKey)}
        and response_json->>'id'=${quote(saved.id)};`)).toBe(true);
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
