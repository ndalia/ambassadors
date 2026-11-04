import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_PLAYBOOK_ROLLOUT_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;

function disposable() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-playbook-rollout-`);
  const database = `ambassadors_playbook_rollout_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    PGHOST: '127.0.0.1',
    PGPORT: '54329',
    PGUSER: userInfo().username,
    PGDATABASE: database,
    PGCONNECT_TIMEOUT: '3',
    PGGSSENCMODE: 'disable',
    PGPASSFILE: `${temporary}/empty`,
    PGSERVICEFILE: `${temporary}/empty`,
  };
  const args = ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'];
  const sql = (input: string, target = database) => execFileSync('psql', [...args, '-d', target], {
    input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 120_000, stdio: 'pipe',
  }).trim();
  const value = <T>(input: string): T => JSON.parse(sql(input));
  const parallel = (input: string) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn('psql', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout: stdout.trim(), stderr }));
    child.stdin.end(input);
  });
  return { database, temporary, env, sql, value, parallel };
}

type Fixture = ReturnType<typeof disposable>;

function installMigrations(f: Fixture, includeRollout = true) {
  const migrations = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
  const rolloutMigrations = migrations.filter(name => name.endsWith('_playbook_rollouts.sql'));
  expect(rolloutMigrations).toHaveLength(1);
  const selected = includeRollout ? migrations : migrations.filter(name => !name.endsWith('_playbook_rollouts.sql'));
  f.sql(`begin;
    do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    end $$;
    create schema auth;
    create table auth.users(id uuid primary key,email text);
    create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);
    ${selected.map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n')}
    commit;`);
}

describe.skipIf(!enabled)('playbook rollout disposable SQL boundary', () => {
  it('proves governed rollout, rollback, bounded reads, concurrency, reset, and local parity', async () => {
    const f = disposable();
    let created = false;
    const call = <T>(statement: string) => f.value<T>(`set role service_role;${statement}`);
    const consent = (key: string) => call<{ authorizationToken: string }>(
      `select public.ambassadors_consent('northline','maya',${json({ customerId: 'maya', productId: 'denim-wide-01', maxPriceCents: 15000, idempotencyKey: key })});`,
    );
    const order = (token: string, key: string) => call<any>(
      `select public.ambassadors_order('northline','maya',${json({ customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: token, idempotencyKey: key })},false);`,
    );
    const resolveCase = (caseId: string, key: string) => call<any>(
      `select public.ambassadors_resolve('northline','operator_demo',${q(caseId)}::uuid,${json({
        operatorId: 'operator_demo',
        resolution: 'Complete under existing Northline store fulfillment policy.',
        storeId: 'SF-STORE',
        evidence: 'SF-STORE stock verified; standing policy permits orders under $100.',
        idempotencyKey: key,
      })});`,
    );
    const approve = (playbookId: string, key: string) => call<any>(
      `select public.ambassadors_approve('northline','manager_demo',${q(playbookId)}::uuid,${json({
        approverId: 'manager_demo', decision: 'approve',
        notes: 'Reviewed narrow scope and negative policy evaluations.', idempotencyKey: key,
      })});`,
    );
    const rollout = (playbookId: string, input: object) => call<any>(
      `select public.ambassadors_playbook_rollout('northline','manager_demo',${q(playbookId)}::uuid,${json(input)});`,
    );
    const approvedSources = () => call<any[]>(
      "select coalesce(jsonb_agg(source order by source->>'id'),'[]'::jsonb) from ambassadors_local_relationship_knowledge.canonical_sources('northline','maya') source where source->>'kind'='approved_playbook';",
    );
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(f.database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${f.database};`, 'postgres');
      created = true;
      installMigrations(f);
      f.sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));

      // Two different commands sharing one consent may not overspend or create two cases.
      const shared = consent('rollout-sql-concurrent-consent');
      const concurrent = await Promise.all([
        f.parallel(`set role service_role;select public.ambassadors_order('northline','maya',${json({ customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: shared.authorizationToken, idempotencyKey: 'rollout-sql-concurrent-a' })},false);`),
        f.parallel(`set role service_role;select public.ambassadors_order('northline','maya',${json({ customerId: 'maya', productId: 'denim-wide-01', qty: 1, authorizationToken: shared.authorizationToken, idempotencyKey: 'rollout-sql-concurrent-b' })},false);`),
      ]);
      expect(concurrent.filter(result => result.code === 0)).toHaveLength(1);
      expect(concurrent.filter(result => result.code !== 0).map(result => result.stderr)).toEqual([expect.stringMatching(/CONSENT_REQUIRED/)]);
      const first = JSON.parse(concurrent.find(result => result.code === 0)!.stdout);
      expect(first.run.state).toBe('needs_human');
      resolveCase(first.humanCase.id, 'rollout-sql-resolve-1');

      const id1 = f.sql("select id::text from playbooks where org_id='northline' and revision=1;");
      const staged1 = approve(id1, 'rollout-sql-approve-1');
      const state1 = call<any>(`select jsonb_build_object('state',state,'version',version,'digest',policy_digest) from playbook_rollouts where playbook_id=${q(id1)}::uuid;`);
      expect(staged1).toMatchObject({ status: 'approved', enabled: false });
      expect(state1).toMatchObject({ state: 'staged', version: 1 });
      expect(approvedSources()).toEqual([]);
      const active1 = rollout(id1, { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-activate-1' });
      expect(active1.rollout).toMatchObject({ playbookId: id1, state: 'active', version: 2 });
      expect(approvedSources()).toEqual([expect.objectContaining({ id: id1, kind: 'approved_playbook' })]);
      expect(rollout(id1, { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-activate-1' })).toEqual(active1);

      // The detail RPC is direct detail, and its descending cursor must not skip the stage row.
      const detail = call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',${q(id1)}::uuid,1,null,null);`);
      expect(detail.items).toBeUndefined();
      expect(detail.audit).toMatchObject({ total: 2, items: [{ action: 'activate' }], nextCursor: expect.any(Object) });
      const tail = call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',${q(id1)}::uuid,1,${q(detail.audit.nextCursor.createdAt)}::timestamptz,${q(detail.audit.nextCursor.id)}::uuid);`);
      expect(tail.audit.items).toEqual([expect.objectContaining({ action: 'stage' })]);
      expect(tail.audit.nextCursor).toBeNull();
      expect(() => call<any>(`select public.ambassadors_playbook_version_page('northline',null,${q(id1)}::uuid,1,null,null);`)).toThrow(/UNAUTHORIZED/);
      expect(() => call<any>(`select public.ambassadors_playbook_rollout('northline',null::text,${q(id1)}::uuid,${json({ action: 'pause', expectedActorId: 'manager_demo', expectedVersion: 2, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-null-actor' })});`)).toThrow(/UNAUTHORIZED/);
      expect(() => call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',gen_random_uuid(),1,null,null);`)).toThrow(/NOT_FOUND/);

      // Pause v1 before producing v2; activation of v2 while v1 is reactivated must conflict.
      const concurrentPauses = await Promise.all([
        f.parallel(`set role service_role;select public.ambassadors_playbook_rollout('northline','manager_demo',${q(id1)}::uuid,${json({ action: 'pause', expectedActorId: 'manager_demo', expectedVersion: 2, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-pause-a' })});`),
        f.parallel(`set role service_role;select public.ambassadors_playbook_rollout('northline','manager_demo',${q(id1)}::uuid,${json({ action: 'pause', expectedActorId: 'manager_demo', expectedVersion: 2, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-pause-b' })});`),
      ]);
      expect(concurrentPauses.filter(result => result.code === 0)).toHaveLength(1);
      expect(concurrentPauses.filter(result => result.code !== 0).map(result => result.stderr)).toEqual([expect.stringMatching(/CONFLICT/)]);
      const pausedForProposal = JSON.parse(concurrentPauses.find(result => result.code === 0)!.stdout);
      expect(pausedForProposal.rollout.version).toBe(3);
      expect(approvedSources()).toEqual([]);
      const secondConsent = consent('rollout-sql-consent-2');
      const second = order(secondConsent.authorizationToken, 'rollout-sql-order-2');
      expect(second.run.state).toBe('needs_human');
      resolveCase(second.humanCase.id, 'rollout-sql-resolve-2');
      const id2 = f.sql("select id::text from playbooks where org_id='northline' and revision=2;");
      const staged2 = approve(id2, 'rollout-sql-approve-2');
      const state2 = call<any>(`select jsonb_build_object('state',state,'version',version,'digest',policy_digest) from playbook_rollouts where playbook_id=${q(id2)}::uuid;`);
      expect(staged2).toMatchObject({ status: 'approved', enabled: false });
      rollout(id1, { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 3, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-reactivate-1' });
      expect(approvedSources()).toEqual([expect.objectContaining({ id: id1, kind: 'approved_playbook' })]);
      expect(() => rollout(id2, { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: state2.digest, idempotencyKey: 'rollout-sql-conflict' })).toThrow(/CONFLICT/);
      rollout(id1, { action: 'pause', expectedActorId: 'manager_demo', expectedVersion: 4, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-pause-before-v2' });
      expect(approvedSources()).toEqual([]);
      rollout(id2, { action: 'activate', expectedActorId: 'manager_demo', expectedVersion: 1, policyDigest: state2.digest, idempotencyKey: 'rollout-sql-activate-2' });

      const targets = call<any>(`select public.ambassadors_playbook_rollback_targets_page('northline','operator_demo',${q(id2)}::uuid,1,null,null);`);
      expect(targets.targets).toMatchObject({ total: 1, items: [{ playbookId: id1, revision: 1 }], nextCursor: null });
      expect(() => call<any>(`select public.ambassadors_playbook_rollback_targets_page('northline',null,${q(id2)}::uuid,1,null,null);`)).toThrow(/UNAUTHORIZED/);
      const receipt = rollout(id2, { action: 'rollback', expectedActorId: 'manager_demo', expectedVersion: 2, policyDigest: state2.digest, targetPlaybookId: id1, idempotencyKey: 'rollout-sql-rollback-2' });
      expect(receipt).toMatchObject({ playbookId: id2, rollout: { playbookId: id2, state: 'rolled_back', version: 3 }, activeVersion: { playbookId: id1 } });
      expect(approvedSources()).toEqual([expect.objectContaining({ id: id1, kind: 'approved_playbook' })]);
      expect(f.sql(`select count(*)=2 from playbook_rollout_audit where action='rollback' and target_playbook_id=${q(id1)}::uuid;`)).toBe('t');

      // A service-role audit row cannot make a foreign rollout identity appear in
      // the requested detail history. The immutable rollout identity is the
      // binding boundary; valid state transitions remain visible.
      const detailBeforeCorruptAudit = call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',${q(id1)}::uuid,50,null,null);`);
      f.sql(`set role service_role;
        insert into playbook_rollout_audit(
          org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,
          action,actor_id,rollout_version,from_state,to_state,target_playbook_id
        )
        select 'northline',source.id,foreign_rollout.playbook_id,foreign_rollout.playbook_revision,
          foreign_rollout.evaluation_id,foreign_rollout.policy_digest,'activate','manager_demo',999,
          'paused','active',null
        from playbook_rollouts source
        join playbook_rollouts foreign_rollout on foreign_rollout.playbook_id=${q(id2)}::uuid
        where source.playbook_id=${q(id1)}::uuid;`);
      const detailAfterCorruptAudit = call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',${q(id1)}::uuid,50,null,null);`);
      expect(detailAfterCorruptAudit.audit.total).toBe(detailBeforeCorruptAudit.audit.total);
      expect(detailAfterCorruptAudit.audit.items).toEqual(detailBeforeCorruptAudit.audit.items);

      const reused = order(consent('rollout-sql-consent-3').authorizationToken, 'rollout-sql-order-3');
      expect(reused.run.state).toBe('completed');
      expect(call<any>("select redacted_data from agent_events where event_type='playbook_reused' order by created_at desc limit 1;")).toMatchObject({ playbookId: id1, revision: 1 });
      rollout(id1, { action: 'pause', expectedActorId: 'manager_demo', expectedVersion: 6, policyDigest: state1.digest, idempotencyKey: 'rollout-sql-pause-final' });
      const noFallback = order(consent('rollout-sql-consent-4').authorizationToken, 'rollout-sql-order-4');
      expect(noFallback.run.state).toBe('needs_human');
      expect(noFallback.receipt).toBeUndefined();
      expect(approvedSources()).toEqual([]);

      // A corrupt rollout code is not a rollback target and cannot be read as
      // the requested playbook revision.
      f.sql(`set role service_role;update playbook_rollouts set playbook_code='FORGED_CODE' where playbook_id=${q(id1)}::uuid;`);
      const corruptedTargets = call<any>(`select public.ambassadors_playbook_rollback_targets_page('northline','operator_demo',${q(id2)}::uuid,50,null,null);`);
      expect(corruptedTargets.targets).toMatchObject({ total: 0, items: [] });
      expect(() => call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',${q(id1)}::uuid,20,null,null);`)).toThrow(/APPROVAL_REQUIRED/);
      f.sql(`set role service_role;update playbook_rollouts set playbook_code='TRANSFER_FROM_STORE_UNDER_LIMIT',evaluation_id=(select evaluation_id from playbook_rollouts where playbook_id=${q(id2)}::uuid) where playbook_id=${q(id1)}::uuid;`);
      expect(() => call<any>(`select public.ambassadors_playbook_version_page('northline','operator_demo',${q(id1)}::uuid,20,null,null);`)).toThrow(/APPROVAL_REQUIRED/);

      expect(() => f.sql(`update playbooks set conditions='{}'::jsonb where id=${q(id1)}::uuid;`)).toThrow(/CONFLICT/);
      expect(() => f.sql("delete from playbook_rollout_audit where org_id='northline';")).toThrow(/CONFLICT/);
      expect(f.sql("select has_function_privilege('anon','public.ambassadors_playbook_rollout(text,text,uuid,jsonb)','execute');")).toBe('f');

      // Reset is an explicit fixture operation; it must clear append-only rows and remain repeatable.
      f.sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
      f.sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
      expect(f.sql("select (select count(*) from playbook_evaluations)=0 and (select count(*) from playbook_rollouts)=0 and (select count(*) from playbook_rollout_audit)=0;")).toBe('t');

      // The local order override remains the final installer after all relationship readers.
      const localSource = readFileSync(`${root}/scripts/start-local-demo.mjs`, 'utf8');
      expect(localSource.indexOf('local-playbook-rollout.sql')).toBeGreaterThan(localSource.indexOf('local-relationship-execution.sql'));
      f.sql(readFileSync(`${root}/scripts/local-playbook-rollout.sql`, 'utf8').replaceAll("'ambassadors_demo_20261028'", q(f.database)));
      expect(f.sql("select pg_get_functiondef('public.ambassadors_order(text,text,jsonb,boolean)'::regprocedure) like '%playbook_rollouts%';")).toBe('t');
    } finally {
      if (created) f.sql(`drop database ${f.database} with (force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 300_000);

  it('backfills a populated legacy baseline safely and is idempotent on reapply', () => {
    const f = disposable();
    let created = false;
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(f.database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${f.database};`, 'postgres');
      created = true;
      installMigrations(f, false);
      f.sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
      const conditions = JSON.stringify({
        max_order_value_cents: 10000,
        store_stock_gte: 1,
        allowed_stores: ['SF-STORE'],
        org_id: 'northline',
        customer_consent_required: true,
      });
      const action = JSON.stringify({ type: 'fulfill_from_store_simulated', fulfillment_location: 'SF-STORE' });
      f.sql(`insert into playbooks(org_id,code,description,status,conditions,action_spec,requires_customer_consent,approved_by,approved_at,enabled,revision)
        values
        ('northline','TRANSFER_FROM_STORE_UNDER_LIMIT','Legacy valid procedure','approved',${q(conditions)}::jsonb,${q(action)}::jsonb,true,'manager_demo',clock_timestamp(),true,1),
        ('northline','TRANSFER_FROM_STORE_UNDER_LIMIT','Legacy malformed procedure','approved',jsonb_build_object('max_order_value_cents','not-a-number','store_stock_gte',1,'allowed_stores',jsonb_build_array('SF-STORE'),'org_id','northline','customer_consent_required',true),${q(action)}::jsonb,true,'manager_demo',clock_timestamp(),true,2);`);
      const migrationName = readdirSync(`${root}/supabase/migrations`).find(name => name.endsWith('_playbook_rollouts.sql'))!;
      f.sql(readFileSync(`${root}/supabase/migrations/${migrationName}`, 'utf8'));

      const legacy = f.value<any>(`select jsonb_agg(jsonb_build_object('revision',p.revision,'enabled',p.enabled,'state',r.state,'evaluation',e.status,'audit',a.action) order by p.revision)
        from playbooks p join playbook_rollouts r on r.playbook_id=p.id join playbook_evaluations e on e.id=r.evaluation_id
        join playbook_rollout_audit a on a.rollout_id=r.id where p.org_id='northline';`);
      expect(legacy).toEqual([
        expect.objectContaining({ revision: 1, enabled: true, state: 'active', evaluation: 'passed', audit: 'activate' }),
        expect.objectContaining({ revision: 2, enabled: false, state: 'paused', evaluation: 'failed', audit: 'pause' }),
      ]);
      const validId = f.sql("select id::text from playbooks where org_id='northline' and revision=1;");
      const invalidId = f.sql("select id::text from playbooks where org_id='northline' and revision=2;");
      const invalidDetail = f.value<any>(`set role service_role;select public.ambassadors_playbook_version_page('northline','operator_demo',${q(invalidId)}::uuid,20,null,null);`);
      expect(invalidDetail).toMatchObject({ revision: 2, rollout: { state: 'paused' }, evaluation: { status: 'failed' } });
      expect(f.value<any>("set role service_role;select coalesce(jsonb_agg(source order by source->>'id'),'[]'::jsonb) from ambassadors_local_relationship_knowledge.canonical_sources('northline','maya') source where source->>'kind'='approved_playbook';")).toEqual([expect.objectContaining({ id: validId, kind: 'approved_playbook' })]);

      const before = f.value<any>("select jsonb_build_object('evaluations',(select count(*) from playbook_evaluations),'rollouts',(select count(*) from playbook_rollouts),'audit',(select count(*) from playbook_rollout_audit),'mutations',(select count(*) from mutation_receipts));");
      f.sql(readFileSync(`${root}/supabase/migrations/${migrationName}`, 'utf8'));
      const after = f.value<any>("select jsonb_build_object('evaluations',(select count(*) from playbook_evaluations),'rollouts',(select count(*) from playbook_rollouts),'audit',(select count(*) from playbook_rollout_audit),'mutations',(select count(*) from mutation_receipts));");
      expect(after).toEqual(before);
      expect(f.sql("select count(*)=1 from playbook_rollouts where state='active' and playbook_revision=1;")).toBe('t');
      expect(f.sql("select count(*)=1 from playbooks where revision=2 and enabled=false;")).toBe('t');
    } finally {
      if (created) f.sql(`drop database ${f.database} with (force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 240_000);
});
