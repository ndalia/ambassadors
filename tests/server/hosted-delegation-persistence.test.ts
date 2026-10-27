import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const database = process.env.AMBASSADORS_DELEGATION_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const allowedDatabase = 'ambassadors_delegation_test';
const literal = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;

type Delegation = { id: string; customerId: string; allowPurchases: boolean; expiresAt: string; token: string };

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
    throw new Error(stderr.match(/ERROR:\s+([A-Z_]+)/)?.[1] || 'Delegation database query failed');
  }
}

function service<T = unknown>(statement: string): T {
  return sql<T>(`set role service_role; ${statement}`);
}

function issue(actor: string, key: string, allowPurchases = false, expiresInSeconds = 300): Delegation {
  return service<Delegation>(issueStatement(actor, key, allowPurchases, expiresInSeconds));
}

function issueStatement(actor: string, key: string, allowPurchases = false, expiresInSeconds = 300): string {
  return `select public.ambassadors_issue_agent_delegation(
    'northline', ${literal(actor)}, ${json({ idempotencyKey: key, expiresInSeconds, allowPurchases })}
  );`;
}

function sqlFailure(statement: string) {
  try {
    execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      input: statement,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { code: 'NO_ERROR' };
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    const rawDetail = stderr.match(/DETAIL:\s+([^\n]+)/)?.[1] || '';
    let parsedDetail: Record<string, unknown> | undefined;
    try {
      const value = JSON.parse(rawDetail);
      if (value && typeof value === 'object' && !Array.isArray(value)) parsedDetail = value;
    } catch { /* Keep only the error code if detail is not structured JSON. */ }
    const rawReceipt = parsedDetail?.receipt;
    const receipt = rawReceipt && typeof rawReceipt === 'object' && !Array.isArray(rawReceipt)
      ? Object.fromEntries(Object.entries(rawReceipt).filter(([key]) =>
        ['id', 'customerId', 'productId', 'allowPurchases', 'expiresAt', 'maxPriceCents', 'simulated'].includes(key)))
      : undefined;
    return {
      code: stderr.match(/ERROR:\s+([A-Z_]+)/)?.[1] || 'QUERY_FAILED',
      reason: parsedDetail?.reason,
      receipt,
      detailHasCredentialField: /"(?:token|authorizationToken)"\s*:/.test(rawDetail),
    };
  }
}

function revoke(actor: string, delegationId: string, key: string) {
  return service<{ id: string; revoked: boolean }>(`select public.ambassadors_revoke_agent_delegation(
    'northline', ${literal(actor)}, ${literal(delegationId)}::uuid, ${literal(key)}
  );`);
}

function resolve(token: string) {
  return service<Array<{ id: string; customer_id: string; org_id: string; allow_purchases: boolean }>>(`
    select coalesce(json_agg(json_build_object(
      'id', id, 'customer_id', customer_id, 'org_id', org_id, 'allow_purchases', allow_purchases
    )), '[]'::json)::text
    from public.ambassadors_resolve_agent_delegation(
      encode(extensions.digest(${literal(token)}, 'sha256'), 'hex')
    );
  `);
}

function consent(key: string, productId = 'tee-black-01', customerId = 'maya') {
  return service<{ authorizationToken: string }>(`select public.ambassadors_consent(
    'northline', ${literal(customerId)}, ${json({ customerId, productId, maxPriceCents: 15000, idempotencyKey: key })}
  );`);
}

function orderPayload(token: string, key: string) {
  return {
    customerId: 'maya',
    productId: 'tee-black-01',
    qty: 2,
    authorizationToken: token,
    idempotencyKey: key,
    priceCents: 1,
  };
}

function delegatedOrder(delegationId: string, payload: object) {
  return service<any>(`select public.ambassadors_delegated_agent_order(
    'northline', 'maya', ${literal(delegationId)}::uuid, ${json(payload)}, false
  );`);
}

function count(table: string, where = ''): number {
  return sql<number>(`select count(*) from public.${table} where org_id='northline' ${where};`);
}

function bindingsFixture() {
  const people = [
    { actor: 'maya', role: 'customer', customerId: 'maya' },
    { actor: 'jordan', role: 'customer', customerId: 'jordan' },
    { actor: 'priya', role: 'customer', customerId: 'priya' },
    { actor: 'operator_demo', role: 'operator', customerId: null },
    { actor: 'manager_demo', role: 'manager', customerId: null },
  ].map(person => ({ ...person, userId: randomUUID(), sessionId: randomUUID() }));
  const users = people.map(person => `(${literal(person.userId)}::uuid)`).join(',');
  const sessions = people.map(person => `(${literal(person.sessionId)}::uuid,${literal(person.userId)}::uuid)`).join(',');
  const bindings = people.map(person => `(
    ${literal(person.userId)}::uuid,'northline',${literal(person.actor)},${literal(person.role)},
    ${person.customerId === null ? 'null' : literal(person.customerId)},true
  )`).join(',');
  sql(`
    insert into auth.users(id) values ${users};
    insert into auth.sessions(id,user_id) values ${sessions};
    insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id,enabled) values ${bindings};
  `);
  return people;
}

function runSql(statement: string, applicationName: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(resolveResult => {
    const child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      env: { ...process.env, PGAPPNAME: applicationName },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolveResult({ code, stdout, stderr }));
    child.stdin.end(statement);
  });
}

async function waitForSql(statement: string, message: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (sql<boolean>(statement)) return;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 25));
  }
  throw new Error(message);
}

function holdOnlineInventoryLock(applicationName: string) {
  const query = runSql(`begin;
    select qty from public.inventory
    where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE' for update;
    select pg_sleep(30);
    commit;`, applicationName);
  return {
    query,
    waitUntilHolding: () => waitForSql(
      `select exists(select 1 from pg_stat_activity where datname=current_database()
        and application_name=${literal(applicationName)} and wait_event='PgSleep')`,
      'The inventory lock fixture did not acquire its row lock.',
    ),
    async release() {
      sql(`select coalesce(bool_or(pg_terminate_backend(pid)),false) from pg_stat_activity
        where datname=current_database() and application_name=${literal(applicationName)} and pid<>pg_backend_pid();`);
      return query;
    },
  };
}

describe.skipIf(!database)('hosted customer delegation persistence', () => {
  beforeEach(() => {
    const currentDatabase = sql<string>('select to_json(current_database());');
    if (currentDatabase !== allowedDatabase) {
      throw new Error(`Refusing to reset outside ${allowedDatabase}.`);
    }
    sql('truncate auth.users cascade;');
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
    sql('grant usage on schema extensions to service_role;');
    bindingsFixture();
  });

  it('returns a customer-scoped grant once and does not persist or replay its token', () => {
    const first = issue('maya', 'delegation-issue-replay-001', true);
    expect(first.customerId).toBe('maya');
    expect(first.allowPurchases).toBe(true);
    expect(typeof first.token === 'string' && resolve(first.token).length === 1).toBe(true);
    expect(count('agent_delegations')).toBe(1);

    const replay = sqlFailure(`set role service_role; ${issueStatement('maya', 'delegation-issue-replay-001', true)}`);
    expect(replay).toMatchObject({
      code: 'CONFLICT',
      reason: 'CREDENTIAL_ALREADY_ISSUED',
      receipt: { id: first.id, customerId: 'maya', allowPurchases: true },
      detailHasCredentialField: false,
    });
    expect(() => issue('maya', 'delegation-issue-replay-001', false)).toThrow('CONFLICT');

    const issueTrace = sql<boolean>(`select to_json(
      exists(select 1 from public.agent_events e where e.org_id='northline'
        and e.event_type='agent_delegation_issued'
        and e.redacted_data->>'delegationId'=${literal(first.id)})
      and not exists(select 1 from public.agent_events e where e.org_id='northline'
        and e.redacted_data::text like '%'||${literal(first.token)}||'%')
      and not exists(select 1 from public.mutation_receipts mr where mr.org_id='northline'
        and mr.action='agent_delegation_issue' and mr.idempotency_key='delegation-issue-replay-001'
        and (jsonb_path_exists(mr.response_json,'$.**.token')
          or jsonb_path_exists(mr.response_json,'$.**.authorizationToken')
          or position(${literal(first.token)} in mr.response_json::text)>0))
    );`);
    expect(issueTrace).toBe(true);
  });

  it('does not redisclose a delegation token after the grant expires or is revoked', () => {
    const first = issue('maya', 'delegation-replay-expiry-001', true);
    const replay = () => sqlFailure(`set role service_role; ${issueStatement('maya', 'delegation-replay-expiry-001', true)}`);
    sql(`update public.agent_delegations set expires_at=clock_timestamp()-interval '1 second'
      where org_id='northline' and id=${literal(first.id)}::uuid;`);
    expect(replay()).toMatchObject({ code: 'CONFLICT', reason: 'CREDENTIAL_ALREADY_ISSUED', detailHasCredentialField: false });

    revoke('maya', first.id, 'delegation-replay-expiry-revoke-001');
    expect(replay()).toMatchObject({ code: 'CONFLICT', reason: 'CREDENTIAL_ALREADY_ISSUED', detailHasCredentialField: false });
    expect(() => issue('maya', 'delegation-replay-expiry-001', false)).toThrow('CONFLICT');
  });

  it('scrubs nested credential fields across legacy receipts before enforcing the table guard', () => {
    const migration = readFileSync(new URL('../../supabase/migrations/20261027004341_one_time_credential_receipts.sql', import.meta.url), 'utf8');
    const result = sql<boolean>(`begin;
      alter table public.mutation_receipts drop constraint if exists mutation_receipts_no_raw_credential_fields;
      insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json)
      values
        ('northline','agent_delegation_issue','legacy-credential-receipt-001',repeat('a',64),
          '{"id":"legacy-grant","customerId":"maya","allowPurchases":false,"expiresAt":"2030-01-01T00:00:00Z","token":"legacy-canary"}'::jsonb),
        ('northline','ordinary_order','legacy-nested-credential-001',repeat('b',64),
          '{"status":"completed","receipt":{"steps":[{"token":"nested-canary","safe":"preserve-one"},{"authorizationToken":"array-canary","safe":"preserve-two"}]}}'::jsonb);
      ${migration}
      select
        (select count(*) = 2 and bool_and(
          not jsonb_path_exists(response_json,'$.**.token')
          and not jsonb_path_exists(response_json,'$.**.authorizationToken')
        ) from public.mutation_receipts where org_id='northline'
          and idempotency_key in ('legacy-credential-receipt-001','legacy-nested-credential-001'))
        and (select response_json->>'id' = 'legacy-grant'
          from public.mutation_receipts where org_id='northline'
            and idempotency_key='legacy-credential-receipt-001')
        and (select response_json->>'status' = 'completed'
          and response_json->'receipt'->'steps'->0->>'safe' = 'preserve-one'
          and response_json->'receipt'->'steps'->1->>'safe' = 'preserve-two'
          from public.mutation_receipts where org_id='northline'
            and idempotency_key='legacy-nested-credential-001');
      rollback;`);
    expect(result).toBe(true);
  });

  it('denies operator issuance and cross-customer revocation', () => {
    const grant = issue('maya', 'delegation-cross-customer-001', true);
    expect(() => issue('operator_demo', 'delegation-operator-issue-001', true)).toThrow('UNAUTHORIZED');
    expect(() => revoke('jordan', grant.id, 'delegation-wrong-owner-001')).toThrow('UNAUTHORIZED');
    expect(sql<boolean>(`select to_json(revoked_at is null) from public.agent_delegations
      where org_id='northline' and id=${literal(grant.id)}::uuid;`)).toBe(true);
    expect(count('agent_delegations')).toBe(1);
  });

  it('keeps read-only grants from ordering and purchase grants do not replace product consent', () => {
    const readOnly = issue('maya', 'delegation-read-only-001');
    const productConsent = consent('delegation-read-only-consent-001');
    expect(() => delegatedOrder(readOnly.id, orderPayload(productConsent.authorizationToken, 'delegation-read-only-order-001')))
      .toThrow('UNAUTHORIZED');
    expect(count('orders')).toBe(0);

    const purchase = issue('maya', 'delegation-purchase-needs-consent-001', true);
    const missingProductConsent = `amb_${'f'.repeat(64)}`;
    expect(() => delegatedOrder(purchase.id, orderPayload(missingProductConsent, 'delegation-no-product-consent-001')))
      .toThrow('CONSENT_REQUIRED');
    expect(count('orders')).toBe(0);
    expect(count('agent_runs')).toBe(0);
  });

  it('rejects expired delegations', () => {
    const grant = issue('maya', 'delegation-expired-001', true);
    sql(`update public.agent_delegations set expires_at=clock_timestamp()-interval '1 second'
      where org_id='northline' and id=${literal(grant.id)}::uuid;`);

    expect(resolve(grant.token)).toEqual([]);
    expect(() => delegatedOrder(grant.id, orderPayload('amb_' + 'a'.repeat(64), 'delegation-expired-order-001')))
      .toThrow('UNAUTHORIZED');
  });

  it('rejects revoked delegations', () => {
    const grant = issue('maya', 'delegation-revoked-001', true);
    expect(revoke('maya', grant.id, 'delegation-revoke-001')).toMatchObject({ id: grant.id, revoked: true });

    expect(resolve(grant.token)).toEqual([]);
    expect(() => delegatedOrder(grant.id, orderPayload('amb_' + 'b'.repeat(64), 'delegation-revoked-order-001')))
      .toThrow('UNAUTHORIZED');
  });

  it('rejects delegations after the customer binding is disabled', () => {
    const grant = issue('maya', 'delegation-disabled-binding-001', true);
    sql("update public.auth_bindings set enabled=false where org_id='northline' and actor_id='maya';");

    expect(resolve(grant.token)).toEqual([]);
    expect(() => delegatedOrder(grant.id, orderPayload('amb_' + 'c'.repeat(64), 'delegation-disabled-order-001')))
      .toThrow('UNAUTHORIZED');
  });

  it('executes a server-priced agent purchase once and records the grant ID without its token', () => {
    const grant = issue('maya', 'delegation-order-001', true);
    const approval = consent('delegation-order-consent-001');
    const payload = orderPayload(approval.authorizationToken, 'delegation-order-key-001');
    const first = delegatedOrder(grant.id, payload);
    const replay = delegatedOrder(grant.id, payload);

    expect(first.run.state).toBe('completed');
    expect(first.receipt).toMatchObject({ kind: 'simulated_order', totalCents: 6400, status: 'completed', simulated: true });
    expect(replay.run.id).toBe(first.run.id);
    expect(replay.receipt.id).toBe(first.receipt.id);
    expect(count('orders', "and idempotency_key='delegation-order-key-001' and quantity=2 and unit_price_cents=3200 and total_cents=6400 and status='simulated_completed'"))
      .toBe(1);
    expect(sql<number>(`select qty from public.inventory where org_id='northline'
      and product_id='tee-black-01' and location_id='ONLINE';`)).toBe(10);
    expect(count('agent_runs')).toBe(1);

    const grantEvent = sql<boolean>(`select to_json(count(*)=1 and bool_and(
      e.redacted_data->>'delegationId'=${literal(grant.id)}
      and position(${literal(grant.token)} in e.redacted_data::text)=0
    )) from public.agent_events e where e.org_id='northline' and e.run_id=${literal(first.run.id)}::uuid
      and e.event_type='tool_called' and e.actor_type='personal_agent' and e.tool_name='validate_agent_delegation';`);
    expect(grantEvent).toBe(true);
    expect(sql<number>(`select count(*) from public.agent_events where org_id='northline'
      and redacted_data::text like '%'||${literal(grant.token)}||'%';`)).toBe(0);
  });

  it('serializes an in-flight delegated order before revocation and denies a later order', async () => {
    const grant = issue('maya', 'delegation-revoke-race-issue-001', true);
    const approval = consent('delegation-revoke-race-consent-001');
    const inventoryApp = `inv-race-${randomUUID()}`;
    const orderApp = `order-race-${randomUUID()}`;
    const revokeApp = `revoke-race-${randomUUID()}`;
    const lock = holdOnlineInventoryLock(inventoryApp);
    let orderQuery: Promise<{ code: number | null; stdout: string; stderr: string }> | undefined;
    let revokeQuery: Promise<{ code: number | null; stdout: string; stderr: string }> | undefined;
    let fixtureError: unknown;

    try {
      await lock.waitUntilHolding();
      orderQuery = runSql(`set role service_role;
        select public.ambassadors_delegated_agent_order('northline','maya',${literal(grant.id)}::uuid,
          ${json(orderPayload(approval.authorizationToken, 'delegation-revoke-race-order-001'))},false);`, orderApp);
      await waitForSql(`select exists(select 1 from pg_stat_activity where datname=current_database()
        and application_name=${literal(orderApp)} and wait_event_type='Lock')`,
      'The delegated order did not wait on inventory.', 7000);

      revokeQuery = runSql(`set role service_role;
        select public.ambassadors_revoke_agent_delegation('northline','maya',${literal(grant.id)}::uuid,
          'delegation-revoke-race-key-001');`, revokeApp);
      await waitForSql(`select exists(select 1 from pg_stat_activity where datname=current_database()
        and application_name=${literal(revokeApp)} and wait_event_type='Lock')`,
      'Revocation did not wait on the in-flight grant lock.', 7000);
    } catch (error) {
      fixtureError = error;
    } finally {
      await lock.release();
    }

    const orderResult = orderQuery ? await orderQuery : undefined;
    const revokeResult = revokeQuery ? await revokeQuery : undefined;
    if (fixtureError) throw fixtureError;

    expect(orderResult?.code).toBe(0);
    expect(revokeResult?.code).toBe(0);
    expect(sql<boolean>(`select to_json(revoked_at is not null) from public.agent_delegations
      where org_id='northline' and id=${literal(grant.id)}::uuid;`)).toBe(true);
    expect(resolve(grant.token)).toEqual([]);
    expect(count('orders', "and idempotency_key='delegation-revoke-race-order-001' and status='simulated_completed'")).toBe(1);
    expect(count('action_receipts')).toBe(1);
    expect(count('agent_runs')).toBe(1);
    expect(sql<number>(`select qty from public.inventory where org_id='northline'
      and product_id='tee-black-01' and location_id='ONLINE';`)).toBe(10);

    const laterConsent = consent('delegation-revoke-race-later-consent-001');
    expect(() => delegatedOrder(grant.id, orderPayload(laterConsent.authorizationToken, 'delegation-revoke-race-later-order-001')))
      .toThrow('UNAUTHORIZED');
    expect(count('orders')).toBe(1);
    expect(count('agent_runs')).toBe(1);
    expect(count('action_receipts')).toBe(1);
    expect(sql<number>(`select qty from public.inventory where org_id='northline'
      and product_id='tee-black-01' and location_id='ONLINE';`)).toBe(10);
  }, 20000);

  it('rolls back the full order when the delegation expires waiting for inventory', async () => {
    const grant = issue('maya', 'delegation-lock-expiry-001', true);
    const approval = consent('delegation-lock-expiry-consent-001');
    const inventoryApp = `delegation-inventory-lock-${randomUUID()}`;
    const orderApp = `delegated-order-lock-${randomUUID()}`;
    const lock = holdOnlineInventoryLock(inventoryApp);
    const orderQuery = (async () => {
      await lock.waitUntilHolding();
      sql(`update public.agent_delegations set expires_at=clock_timestamp()+interval '5 seconds'
        where org_id='northline' and id=${literal(grant.id)}::uuid;`);
      return runSql(`set role service_role;
        select public.ambassadors_delegated_agent_order('northline','maya',${literal(grant.id)}::uuid,
          ${json(orderPayload(approval.authorizationToken, 'delegation-lock-order-001'))},false);`, orderApp);
    })();

    try {
      await waitForSql(`select exists(select 1 from pg_stat_activity where datname=current_database()
        and application_name=${literal(orderApp)} and wait_event_type='Lock')`,
      'The delegated purchase did not wait for the inventory lock.', 7000);
      await waitForSql(`select to_json(expires_at<=clock_timestamp()) from public.agent_delegations
        where org_id='northline' and id=${literal(grant.id)}::uuid`,
      'The delegation did not expire while the purchase was blocked.', 5000);
    } finally {
      await lock.release();
    }

    const failedOrder = await orderQuery;
    expect(failedOrder.code).not.toBe(0);
    expect(failedOrder.stderr).toContain('UNAUTHORIZED');
    expect(count('orders')).toBe(0);
    expect(count('agent_runs')).toBe(0);
    expect(count('action_receipts')).toBe(0);
    expect(sql<number>(`select qty from public.inventory where org_id='northline'
      and product_id='tee-black-01' and location_id='ONLINE';`)).toBe(12);
    expect(sql<boolean>(`select to_json(used_run_id is null) from public.demo_consents
      where org_id='northline'
        and token_hash=encode(extensions.digest(${literal(approval.authorizationToken)},'sha256'),'hex');`)).toBe(true);
    expect(count('mutation_receipts', "and action='delegated_agent_order' and idempotency_key='delegation-lock-order-001'"))
      .toBe(0);
  }, 15000);

  it('keeps delegation grants and issue RPC inaccessible to anon and authenticated', () => {
    const privileges = sql<Record<string, boolean>>(`select json_build_object(
      'rlsEnabled', (select relrowsecurity from pg_class where oid='public.agent_delegations'::regclass),
      'anonTableDenied', not has_table_privilege('anon','public.agent_delegations','select'),
      'authenticatedTableDenied', not has_table_privilege('authenticated','public.agent_delegations','select'),
      'anonIssueDenied', not has_function_privilege('anon','public.ambassadors_issue_agent_delegation(text,text,jsonb)','execute'),
      'authenticatedIssueDenied', not has_function_privilege('authenticated','public.ambassadors_issue_agent_delegation(text,text,jsonb)','execute'),
      'serviceRoleIssueAllowed', has_function_privilege('service_role','public.ambassadors_issue_agent_delegation(text,text,jsonb)','execute')
    );`);
    expect(privileges).toEqual({
      rlsEnabled: true,
      anonTableDenied: true,
      authenticatedTableDenied: true,
      anonIssueDenied: true,
      authenticatedIssueDenied: true,
      serviceRoleIssueAllowed: true,
    });

    for (const role of ['anon', 'authenticated']) {
      expect(() => sql(`set role ${role}; select count(*) from public.agent_delegations;`)).toThrow();
      expect(() => sql(`set role ${role}; select public.ambassadors_issue_agent_delegation(
        'northline','maya',${json({ idempotencyKey: 'delegation-role-denial-001', expiresInSeconds: 300 })}
      );`)).toThrow();
    }
  });

  it('preserves the fixed auth binding IDs and roles across a commerce seed reset', () => {
    const before = sql<Array<{ auth_user_id: string; actor_id: string; role: string }>>(`
      select coalesce(json_agg(json_build_object('auth_user_id',auth_user_id,'actor_id',actor_id,'role',role)
        order by actor_id),'[]'::json)::text from public.auth_bindings;
    `);
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
    const after = sql<Array<{ auth_user_id: string; actor_id: string; role: string }>>(`
      select coalesce(json_agg(json_build_object('auth_user_id',auth_user_id,'actor_id',actor_id,'role',role)
        order by actor_id),'[]'::json)::text from public.auth_bindings;
    `);
    expect(after).toEqual(before);
    expect(after.map(binding => binding.actor_id)).toEqual(['jordan', 'manager_demo', 'maya', 'operator_demo', 'priya']);
  });
});
