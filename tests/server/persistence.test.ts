import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';

const database = process.env.AMBASSADORS_TEST_DATABASE_URL;
const psql = process.env.AMBASSADORS_PSQL || 'psql';
const safeTestDatabases = new Set(['ambassadors_backend_test', 'ambassadors_audit_test']);
const literal = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;
function sql<T = unknown>(statement: string): T {
  try {
    const result = execFileSync(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], { input: statement, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    return (result === 't' ? true : result === 'f' ? false : result ? JSON.parse(result) : undefined) as T;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr || '';
    throw new Error(stderr.match(/ERROR:\s+([^\n]+)/)?.[1] || 'Database test query failed');
  }
}
function call<T = any>(name: string, actor: string, payload: object, extra = ''): T {
  return sql<T>(`select public.${name}('northline',${literal(actor)},${json(payload)}${extra});`);
}
function runSql(statement: string, applicationName?: string) {
  return new Promise<{ code: number | null; output: string; stderr: string }>((resolve) => {
    const child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1'], {
      env: applicationName ? { ...process.env, PGAPPNAME: applicationName } : process.env,
    });
    let output = '';
    let stderr = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, output, stderr }));
    child.stdin.end(statement);
  });
}
async function waitForSqlCondition(statement: string, message: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (sql<boolean>(statement)) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(message);
}
function holdInventoryLock(productId: string, locationId: string, applicationName: string) {
  const query = runSql(`begin;
    select qty from public.inventory where org_id='northline' and product_id=${literal(productId)} and location_id=${literal(locationId)} for update;
    select pg_sleep(30);
    commit;`, applicationName);
  return {
    query,
    waitUntilHolding: () => waitForSqlCondition(
      `select exists(select 1 from pg_stat_activity where datname=current_database() and application_name=${literal(applicationName)} and wait_event='PgSleep')`,
      'The inventory locker did not acquire its row lock.',
    ),
    async release() {
      sql<boolean>(`select coalesce(bool_or(pg_terminate_backend(pid)),false) from pg_stat_activity where datname=current_database() and application_name=${literal(applicationName)}`);
      return query;
    },
  };
}
const consent = (productId = 'denim-wide-01', key = 'consent-test-001', customerId = 'maya') => call('ambassadors_consent', customerId, { customerId, productId, maxPriceCents: 15000, idempotencyKey: key });
const order = (token: string, key = 'purchase-test-001', productId = 'denim-wide-01', qty = 1) => call('ambassadors_order', 'maya', { customerId: 'maya', productId, qty, authorizationToken: token, idempotencyKey: key });
function pendingCase() {
  const approval = consent();
  return order(approval.authorizationToken);
}
function resolve(attempt: any, key = 'resolve-test-001') {
  const input = { operatorId: 'operator_demo', resolution: 'Complete under existing Northline store fulfillment policy.', storeId: 'SF-STORE', evidence: 'SF-STORE stock verified; standing policy permits orders under $100.', idempotencyKey: key };
  return sql<any>(`select public.ambassadors_resolve('northline','operator_demo',${literal(attempt.humanCase.id)}::uuid,${json(input)});`);
}
function approve(playbookId: string, actor = 'manager_demo') {
  return sql<any>(`select public.ambassadors_approve('northline',${literal(actor)},${literal(playbookId)}::uuid,${json({ approverId: actor, decision: 'approve', notes: 'Reviewed narrow scope and negative policy evaluations.', idempotencyKey: 'approve-test-001' })});`);
}
function count(table: string) { return sql<number>(`select count(*) from ${table} where org_id='northline';`); }
function savePreview(customerId: string, productId: string, actor = 'operator_demo') {
  return sql<{ generatedAt: string }>(`select public.ambassadors_save_recommendation_set(
    'northline', ${literal(actor)}, 'fall-edit', ${literal(customerId)}, clock_timestamp(),
    ${json([{ productId, score: 50 }])}
  );`);
}

describe.skipIf(!database)('real Postgres persisted workflow', () => {
  beforeEach(() => {
    if (!safeTestDatabases.has(sql<string>('select to_json(current_database());'))) throw new Error('Refusing to reset a database outside the explicit Ambassadors test allowlist');
    sql(readFileSync(new URL('../../scripts/seed.sql', import.meta.url), 'utf8'));
  });

  it('persists Maya escalation, operator receipt, independent approval, and automatic reuse', () => {
    const attempt = pendingCase();
    expect(attempt.run.state).toBe('needs_human');
    expect(attempt.humanCase.failureCode).toBe('STORE_FULFILLMENT_RULE_MISSING');
    expect(attempt.receipt).toBeUndefined();
    expect(resolve(attempt).state).toBe('resolved');
    const playbookId = sql<string>("select to_json(id) from playbooks where org_id='northline';");
    expect(approve(playbookId)).toMatchObject({ enabled: true, status: 'approved', approvedBy: 'manager_demo' });
    const approval = consent('denim-wide-01', 'consent-repeat-001');
    const repeated = call('ambassadors_order', 'maya', { customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: approval.authorizationToken, idempotencyKey: 'purchase-repeat-001' }, ',true');
    expect(repeated.run.state).toBe('completed');
    expect(repeated.receipt).toMatchObject({ kind: 'simulated_store_fulfillment', simulated: true, totalCents: 8900, status: 'completed' });
    expect(count('orders')).toBe(2);
    expect(count('action_receipts')).toBe(2);
    expect(count('human_cases')).toBe(1);
    expect(count('human_interventions')).toBe(1);
    expect(sql<number>("select qty from inventory where org_id='northline' and product_id='denim-wide-01' and location_id='SF-STORE';")).toBe(1);
    expect(sql<number>("select count(*) from agent_events where org_id='northline' and event_type='playbook_reused';")).toBe(1);
    expect(sql<number>("select count(*) from agent_runs r left join action_receipts a on a.run_id=r.id and a.org_id=r.org_id where r.org_id='northline' and r.state='completed' and a.id is null;")).toBe(0);
    expect(sql<number>("select count(*) from agent_events where org_id='northline' and (redacted_data::text like '%authorizationToken%' or redacted_data::text like '%token_hash%');")).toBe(0);
    expect(sql<boolean>("select (structured_steps->'confirmedOutcome'->'receipt'->>'id')::uuid = (select receipt_id from agent_runs where id=hc.run_id) from human_interventions hi join human_cases hc on hc.id=hi.case_id where hi.org_id='northline';")).toBe(true);
  });

  it('uses server prices and replays exactly one completed order', () => {
    const approval = consent('tee-black-01');
    const first = order(approval.authorizationToken, 'purchase-test-001', 'tee-black-01');
    const second = order(approval.authorizationToken, 'purchase-test-001', 'tee-black-01');
    expect(second).toEqual(first);
    expect(first.receipt.totalCents).toBe(3200);
    expect(count('orders')).toBe(1);
    expect(sql<number>("select qty from inventory where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';")).toBe(11);
    expect(() => order(approval.authorizationToken, 'purchase-test-001', 'tee-black-01', 2)).toThrow('CONFLICT');
    expect(() => order(approval.authorizationToken, 'purchase-test-002', 'tee-black-01')).toThrow('CONSENT_REQUIRED');
  });

  it('returns purchase consent once, stores only nonsecret receipt data, and keeps the initial token usable', () => {
    const approval = consent('tee-black-01', 'consent-one-time-001');
    expect(typeof approval.authorizationToken).toBe('string');
    expect(sql<boolean>(`select not (response_json ? 'authorizationToken')
      and not (response_json ? 'token')
      and not jsonb_path_exists(response_json,'$.**.authorizationToken')
      and not jsonb_path_exists(response_json,'$.**.token')
      and position(${literal(approval.authorizationToken)} in response_json::text)=0
      from public.mutation_receipts where org_id='northline' and action='purchase_consent'
        and idempotency_key='consent-one-time-001';`)).toBe(true);

    expect(() => consent('tee-black-01', 'consent-one-time-001')).toThrow('CONFLICT');
    const completed = order(approval.authorizationToken, 'consent-one-time-order-001', 'tee-black-01');
    expect(completed.receipt.totalCents).toBe(3200);
    expect(count('orders')).toBe(1);
  });

  it('rejects forged customer identity, wrong organization, and expired consent', () => {
    expect(() => call('ambassadors_consent', 'jordan', { customerId: 'maya', productId: 'denim-wide-01', maxPriceCents: 8900, idempotencyKey: 'forged-consent-001' })).toThrow('UNAUTHORIZED');
    const approval = consent();
    expect(() => sql(`select ambassadors_order('other-org','maya',${json({ customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: approval.authorizationToken, idempotencyKey: 'wrong-org-order' })},false);`)).toThrow();
    sql("update demo_consents set expires_at=now()-interval '1 second' where org_id='northline';");
    expect(() => order(approval.authorizationToken)).toThrow('CONSENT_REQUIRED');
    expect(count('orders')).toBe(0);
  });

  it('rejects operator approval and unapproved retries', () => {
    const attempt = pendingCase();
    resolve(attempt);
    const id = sql<string>("select to_json(id) from playbooks where org_id='northline';");
    expect(() => approve(id, 'operator_demo')).toThrow('UNAUTHORIZED');
    const approval = consent('denim-wide-01', 'retry-before-approval');
    const result = call('ambassadors_order', 'maya', { customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: approval.authorizationToken, idempotencyKey: 'purchase-before-approval' }, ',true');
    expect(result.run.state).toBe('needs_human');
    expect(result.receipt).toBeUndefined();
    expect(count('action_receipts')).toBe(1);
  });

  it('keeps absent stock and expired consent unresolved', () => {
    const attempt = pendingCase();
    sql("update inventory set qty=0 where org_id='northline' and product_id='denim-wide-01';");
    expect(() => resolve(attempt)).toThrow('INSUFFICIENT_STOCK');
    expect(count('action_receipts')).toBe(0);
    sql("update inventory set qty=3 where org_id='northline' and product_id='denim-wide-01' and location_id='SF-STORE';");
    sql("update demo_consents set expires_at=now()-interval '1 second' where org_id='northline';");
    expect(() => resolve(attempt)).toThrow('CONSENT_REQUIRED');
    expect(count('human_interventions')).toBe(0);
  });

  it('rejects a direct order when its consent expires while waiting for inventory', async () => {
    const approval = consent('tee-black-01', 'expiry-direct-lock-consent');
    const locker = holdInventoryLock('tee-black-01', 'ONLINE', 'ambassadors-direct-expiry-locker');
    let attempt: Promise<{ code: number | null; output: string; stderr: string }> | undefined;
    try {
      await locker.waitUntilHolding();
      sql("update demo_consents set expires_at=clock_timestamp()+interval '5 seconds' where org_id='northline';");
      const resolverName = 'ambassadors-direct-expiry-resolver';
      attempt = runSql(`select public.ambassadors_order('northline','maya',${json({
        customerId: 'maya', productId: 'tee-black-01', qty: 1,
        authorizationToken: approval.authorizationToken, idempotencyKey: 'expiry-direct-lock-order',
      })},false);`, resolverName);
      await waitForSqlCondition(
        `select exists(select 1 from pg_stat_activity where datname=current_database() and application_name=${literal(resolverName)} and wait_event_type='Lock')`,
        'The direct order never waited on the held inventory row.',
      );
      await waitForSqlCondition(
        "select coalesce(bool_and(expires_at<=clock_timestamp()),false) from public.demo_consents where org_id='northline'",
        'The direct-order consent did not expire while inventory was locked.',
        8000,
      );
      await locker.release();
      const result = await attempt;
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('CONSENT_REQUIRED');
      expect(count('orders')).toBe(0);
      expect(count('agent_runs')).toBe(0);
      expect(count('action_receipts')).toBe(0);
      expect(sql<number>("select qty from inventory where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';")).toBe(12);
      expect(sql<boolean>("select used_run_id is null from demo_consents where org_id='northline';")).toBe(true);
    } finally {
      await locker.release();
      if (attempt) await attempt;
    }
  }, 20_000);

  it('rejects pending-case resolution when its consent expires while waiting for store stock', async () => {
    const attempt = pendingCase();
    const locker = holdInventoryLock('denim-wide-01', 'SF-STORE', 'ambassadors-resolve-expiry-locker');
    let resolution: Promise<{ code: number | null; output: string; stderr: string }> | undefined;
    try {
      await locker.waitUntilHolding();
      sql("update demo_consents set expires_at=clock_timestamp()+interval '5 seconds' where org_id='northline';");
      const resolverName = 'ambassadors-resolve-expiry-resolver';
      const input = {
        operatorId: 'operator_demo',
        resolution: 'Complete under the existing Northline store fulfillment policy.',
        storeId: 'SF-STORE',
        evidence: 'SF-STORE stock verified; standing policy permits this consented order.',
        idempotencyKey: 'expiry-resolution-lock-case',
      };
      resolution = runSql(`select public.ambassadors_resolve('northline','operator_demo',${literal(attempt.humanCase.id)}::uuid,${json(input)});`, resolverName);
      await waitForSqlCondition(
        `select exists(select 1 from pg_stat_activity where datname=current_database() and application_name=${literal(resolverName)} and wait_event_type='Lock')`,
        'Case resolution never waited on the held store inventory row.',
      );
      await waitForSqlCondition(
        "select coalesce(bool_and(expires_at<=clock_timestamp()),false) from public.demo_consents where org_id='northline'",
        'The resolution consent did not expire while store inventory was locked.',
        8000,
      );
      await locker.release();
      const result = await resolution;
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('CONSENT_REQUIRED');
      expect(count('action_receipts')).toBe(0);
      expect(count('human_interventions')).toBe(0);
      expect(sql<string>("select to_json(state) from human_cases where org_id='northline';")).toBe('pending');
      expect(sql<string>("select to_json(state) from agent_runs where org_id='northline';")).toBe('needs_human');
      expect(sql<number>("select qty from inventory where org_id='northline' and product_id='denim-wide-01' and location_id='SF-STORE';")).toBe(3);
    } finally {
      await locker.release();
      if (resolution) await resolution;
    }
  }, 20_000);

  it('prevents duplicate resolution under a new idempotency key', () => {
    const attempt = pendingCase();
    const resolved = resolve(attempt);
    expect(resolve(attempt)).toEqual(resolved);
    expect(() => resolve(attempt, 'resolve-test-002')).toThrow('CONFLICT');
    expect(count('action_receipts')).toBe(1);
    expect(count('human_interventions')).toBe(1);
  });

  it('resolves a second distinct human case without colliding with an earlier proposal', () => {
    resolve(pendingCase());
    const approval = consent('denim-wide-01', 'second-case-consent');
    const attempt = order(approval.authorizationToken, 'second-case-purchase');
    expect(resolve(attempt, 'second-case-resolve').state).toBe('resolved');
    expect(count('human_interventions')).toBe(2);
    expect(count('action_receipts')).toBe(2);
    expect(sql<number>("select count(distinct revision) from playbooks where org_id='northline';")).toBe(2);
  });

  it('rejects unauthenticated database roles and prevents event edits', () => {
    expect(() => sql("set role anon; select ambassadors_consent('northline','maya','{}');")).toThrow('permission denied');
    pendingCase();
    expect(() => sql("update agent_events set summary='rewritten' where org_id='northline';")).toThrow();
  });

  it('denies consent and completion after customer consent is revoked', () => {
    const attempt = pendingCase();
    sql("update customers set consented=false where org_id='northline' and id='maya';");
    expect(() => consent('tee-black-01', 'revoked-consent-001')).toThrow('UNAUTHORIZED');
    expect(() => resolve(attempt)).toThrow('CONSENT_REQUIRED');
    expect(count('action_receipts')).toBe(0);
  });

  it('refuses broad or wrong-organization playbook proposals', () => {
    resolve(pendingCase());
    const id = sql<string>("select to_json(id) from playbooks where org_id='northline';");
    sql("update playbooks set conditions=jsonb_set(conditions,'{max_order_value_cents}','20000') where org_id='northline';");
    expect(() => approve(id)).toThrow('APPROVAL_REQUIRED');
    sql("update playbooks set conditions=jsonb_set(jsonb_set(conditions,'{max_order_value_cents}','10000'),'{org_id}','\"other-org\"') where org_id='northline';");
    expect(() => approve(id)).toThrow('APPROVAL_REQUIRED');
    expect(sql<boolean>("select enabled from playbooks where org_id='northline';")).toBe(false);
  });

  it('does not reuse a rule whose price or organization scope no longer matches', () => {
    resolve(pendingCase());
    const id = sql<string>("select to_json(id) from playbooks where org_id='northline';");
    approve(id);
    sql("update playbooks set conditions=jsonb_set(conditions,'{org_id}','\"other-org\"') where org_id='northline';");
    const approval = consent('denim-wide-01', 'wrong-rule-consent');
    const attempt = order(approval.authorizationToken, 'wrong-rule-purchase');
    expect(attempt.run.state).toBe('needs_human');
    expect(attempt.receipt).toBeUndefined();
    expect(count('action_receipts')).toBe(1);
  });

  it('keeps launched offer events aligned with immutable campaign previews', () => {
    expect(() => call('ambassadors_launch', 'operator_demo', { campaignId: 'fall-edit', idempotencyKey: 'campaign-test-001' })).toThrow('CONFLICT');
    expect(() => savePreview('maya', 'tee-black-01', 'maya')).toThrow('UNAUTHORIZED');
    const mayaPreview = savePreview('maya', 'tee-black-01');
    expect(sql<boolean>(`select generated_at = ${literal(mayaPreview.generatedAt)}::timestamptz from recommendation_sets where org_id='northline' and campaign_id='fall-edit' and customer_id='maya';`)).toBe(true);
    for (const customerId of ['jordan', 'priya']) savePreview(customerId, 'tee-black-01');
    const payload = { campaignId: 'fall-edit', idempotencyKey: 'campaign-test-001' };
    const receipt = call('ambassadors_launch', 'operator_demo', payload);
    expect(receipt.customersTargeted).toBe(3);
    expect(receipt.eventIds).toHaveLength(4);
    expect(call('ambassadors_launch', 'operator_demo', payload)).toEqual(receipt);
    expect(sql<number>("select count(*) from agent_events where org_id='northline' and event_type='offer_personalized' and redacted_data ? 'recommendationSetId';")).toBe(3);
    expect(() => savePreview('maya', 'dress-burgundy-01')).toThrow('CONFLICT');
    expect(sql<boolean>("select e.redacted_data->'productIds' = jsonb_build_array(r.ranked_products->0->>'productId') from agent_events e join recommendation_sets r on r.org_id=e.org_id and r.campaign_id=e.redacted_data->>'campaignId' and r.customer_id=e.redacted_data->>'customerId' where e.org_id='northline' and e.event_type='offer_personalized' and e.redacted_data->>'customerId'='maya';")).toBe(true);
    expect(sql<string>("select to_json(ranked_products->0->>'productId') from recommendation_sets where org_id='northline' and campaign_id='fall-edit' and customer_id='maya';")).toBe('tee-black-01');
  });

  it('serializes a racing preview save with campaign launch', async () => {
    for (const customerId of ['maya', 'jordan', 'priya']) savePreview(customerId, 'tee-black-01');
    const preview = runSql(`begin;
      select public.ambassadors_save_recommendation_set('northline','operator_demo','fall-edit','maya',clock_timestamp(),${json([{ productId: 'dress-burgundy-01', score: 99 }])});
      select pg_sleep(0.3);
      commit;`);
    const launch = runSql(`select public.ambassadors_launch('northline','operator_demo',${json({ campaignId: 'fall-edit', idempotencyKey: 'campaign-race-001' })});`);
    const [previewResult, launchResult] = await Promise.all([preview, launch]);

    expect(launchResult.code).toBe(0);
    if (previewResult.code !== 0) expect(previewResult.stderr).toContain('CONFLICT');
    expect(sql<boolean>("select e.redacted_data->'productIds' = jsonb_build_array(r.ranked_products->0->>'productId') from agent_events e join recommendation_sets r on r.org_id=e.org_id and r.campaign_id=e.redacted_data->>'campaignId' and r.customer_id=e.redacted_data->>'customerId' where e.org_id='northline' and e.event_type='offer_personalized' and e.redacted_data->>'customerId'='maya';")).toBe(true);
  });

  it('serializes racing attempts and never oversells the final unit', async () => {
    sql("update inventory set qty=1 where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE'; update inventory set qty=0 where org_id='northline' and product_id='tee-black-01' and location_id='SF-STORE';");
    const tokens = [consent('tee-black-01', 'race-consent-001'), consent('tee-black-01', 'race-consent-002')];
    const results = await Promise.all(tokens.map((approval, index) => new Promise<{ code: number | null; output: string }>(resolve => {
      const child = spawn(psql, ['-X', '-qAt', '-d', database!, '-v', 'ON_ERROR_STOP=1']);
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.resume();
      child.on('close', code => resolve({ code, output }));
      child.stdin.end(`select ambassadors_order('northline','maya',${json({ customerId: 'maya', productId: 'tee-black-01', qty: 1, authorizationToken: approval.authorizationToken, idempotencyKey: `race-purchase-00${index}` })},false);`);
    })));
    expect(results.filter(result => result.code === 0 && JSON.parse(result.output).receipt?.status === 'completed')).toHaveLength(1);
    expect(sql<number>("select qty from inventory where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';")).toBe(0);
    expect(sql<number>("select count(*) from orders where org_id='northline' and status='simulated_completed';")).toBe(1);
  });
});
