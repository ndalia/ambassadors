import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { applyHostedCompatibilityMigrations, assertHostedCompatibilityDatabase, hostedCompatibilityDatabase as database, invitedHostedBaseline, managedBaseline,
  managedMigrations, prepareHostedCompatibilityAuthFixture, seedHostedCompatibilityCanonicalRecords } from '../../scripts/hosted-compatibility-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = `${root}/scripts/hosted-compatibility-migrations.mjs`;
const cleanEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it.each([[], ['--confirm-disposable-db', 'ambassadors_skincare_demo'], ['--confirm-disposable-db', 'ambassadors_relationship_execution_test']].map(args => ({ args })))
  ('hosted compatibility migration verifier rejects unconfirmed/foreign databases before connecting: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env: cleanEnv, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/hosted-compatibility-migrations/);
  });
it('guards every reusable database helper before any fixture or migration write', () => {
  for (const entry of [assertHostedCompatibilityDatabase, prepareHostedCompatibilityAuthFixture, seedHostedCompatibilityCanonicalRecords,
    (sql: (input: string) => string, db: string) => applyHostedCompatibilityMigrations(sql, '/unused', db, [managedBaseline])]) {
    const sql = vi.fn(() => 'f'); expect(() => entry(sql, 'ambassadors_skincare_demo')).toThrow(); expect(sql).not.toHaveBeenCalled();
    expect(() => entry(sql, database)).toThrow(); expect(sql).toHaveBeenCalledOnce();
  }
});
it('loads only versioned managed migrations, preserving their exact source hashes', () => {
  const migrations = managedMigrations(root); expect(migrations.length).toBeGreaterThanOrEqual(14);
  expect(migrations.every(migration => /^[a-f0-9]{64}$/.test(migration.sha256))).toBe(true);
  expect(migrations.some(migration => migration.name === managedBaseline)).toBe(true);
});

const q = (value: unknown) => value === null ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const j = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;
function fixture() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-hosted-compatibility-`); writeFileSync(`${temporary}/empty`, '', { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ...cleanEnv, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database,
    PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
  const sql = (input: string, target = database) => {
    try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 30000, stdio: 'pipe' }).trim(); }
    catch (error) { const text = (error as { stderr?: Buffer }).stderr?.toString() ?? 'psql unavailable'; throw new Error('Disposable hosted compatibility SQL: ' + (text.match(/ERROR:[^\n]*/)?.[0] ?? text.slice(0, 200)) + '\n' + text.slice(-400)); }
  };
  const value = <T = any>(input: string): T => JSON.parse(sql(input));
  const rpc = (name: string, args: string) => value(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  const concurrentRpc = (name: string, args: string) => new Promise<any>((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let error = ''; const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { error += chunk; }); child.on('error', reject);
    child.on('close', code => { clearTimeout(timeout); if (code) reject(new Error(error.match(/ERROR:[^\n]*/)?.[0] ?? 'Disposable concurrent RPC failed.'));
      else { try { resolve(JSON.parse(output.trim())); } catch (failure) { reject(failure); } } });
    child.stdin.end(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  });
  const commerce = () => value(`select jsonb_build_array(${['orders', 'action_receipts', 'demo_consents'].map(table => `(select md5(coalesce(string_agg(row::text,',' order by row::text),'')) from (select to_jsonb(t)${table === 'demo_consents' ? "-'recovery_offer_id'-'recovery_offer_version'" : ''} row from public.${table} t) rows)`).join(',')});`);
  const records = (tables: string[]) => value(`select jsonb_build_array(${tables.map(table => `(select md5(coalesce(string_agg(row::text,',' order by row::text),'')) from (select to_jsonb(t) row from ${table} t) rows)`).join(',')});`);
  return { temporary, sql, value, rpc, commerce, records, concurrentRpc };
}

describe.skipIf(process.env.AMBASSADORS_HOSTED_COMPATIBILITY_MIGRATIONS_EVALUATION !== 'true')('managed hosted operational dependency closure', () => {
  it('passes clean migration-only installs and populated baseline upgrades without providers', async () => {
    rmSync(`${root}/output/hosted-compatibility/migrations.json`, { force: true }); const reports: unknown[] = [];
    const migrations = managedMigrations(root); const baselineIndex = migrations.findIndex(migration => migration.name === managedBaseline);
    const baseline = migrations.slice(0, baselineIndex + 1).map(migration => migration.name); const upgrade = migrations.slice(baselineIndex + 1).map(migration => migration.name);
    const invitedBaseline = migrations.slice(0, migrations.findIndex(migration => migration.name === invitedHostedBaseline) + 1).map(migration => migration.name);
    expect(upgrade.length, 'The managed hosted compatibility closure has not landed; baseline-only schema is not success.').toBeGreaterThan(0);
    for (let trial = 1; trial <= 2; trial++) for (const mode of ['invited_baseline_upgrade', 'clean', 'upgrade'] as const) {
      const f = fixture(); let created = false;
      try {
        expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
        expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
        f.sql(`create database ${database};`, 'postgres'); created = true; prepareHostedCompatibilityAuthFixture(f.sql, database);
        const selectedBaseline = mode === 'invited_baseline_upgrade' ? invitedBaseline : baseline;
        applyHostedCompatibilityMigrations(f.sql, root, database, selectedBaseline);
        if (mode === 'invited_baseline_upgrade') {
          const observedCloud = JSON.parse(readFileSync(`${root}/tests/server/fixtures/hosted-compatibility-baseline-functions.json`, 'utf8'));
          const baselineFunctions = f.value(`select jsonb_agg(jsonb_build_object('name',p.proname,'args',pg_get_function_identity_arguments(p.oid),'config',to_jsonb(p.proconfig),
            'sourceHash',md5(p.prosrc),'securityDefiner',p.prosecdef) order by p.proname,pg_get_function_identity_arguments(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_%';`);
          expect(baselineFunctions).toHaveLength(24); expect(baselineFunctions).toEqual(observedCloud.functions);
          expect(f.sql("select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r';")).toBe('18');
        }
        if (mode === 'clean') applyHostedCompatibilityMigrations(f.sql, root, database, upgrade);
        seedHostedCompatibilityCanonicalRecords(f.sql, database);
        const consent = f.rpc('ambassadors_consent', `'northline','maya',${j({ customerId: 'maya', productId: 'compat-original', maxPriceCents: 3000, idempotencyKey: 'hosted-compatibility-consent-' + randomUUID() })}`);
        const orderRequest = { customerId: 'maya', productId: 'compat-original', qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: 'hosted-compatibility-order-' + randomUUID() };
        const order = f.rpc('ambassadors_order', `'northline','maya',${j(orderRequest)},false`); expect(order.run.state).toBe('completed'); const beforeUpgrade = f.commerce();
        if (mode !== 'clean') applyHostedCompatibilityMigrations(f.sql, root, database, upgrade);
        expect(f.commerce()).toEqual(beforeUpgrade); expect(f.rpc('ambassadors_order', `'northline','maya',${j(orderRequest)},false`)).toEqual(order);
        const cases = ['managed_migrations_only_schema_install', 'populated_canonical_receipts_preserved', 'old_commerce_idempotency_replays_after_upgrade'];
        const note = (name: string) => cases.push(name);
        const readiness = () => f.rpc('ambassadors_hosted_readiness', ''); expect(readiness()).toEqual({ version: 'invited-mvp-v1', ready: true, missing: [] });
        note('service_only_feature_readiness_confirms_exact_managed_schema');
        const seconds = Number(f.sql('select floor(extract(epoch from clock_timestamp()))::bigint%60;'));
        if (seconds >= 55) await new Promise(resolve => setTimeout(resolve, (60 - seconds) * 1000 + 20));
        const limitedSubject = 'compat-model-' + randomUUID();
        const concurrentLimits = await Promise.all(Array.from({ length: 16 }, () => f.concurrentRpc('ambassadors_hosted_rate_limit', `'model',${q(limitedSubject)}`)));
        expect(concurrentLimits.filter(result => result.allowed)).toHaveLength(10); expect(concurrentLimits.filter(result => !result.allowed)).toHaveLength(6);
        expect(concurrentLimits.filter(result => !result.allowed).every(result => Number.isInteger(result.retryAfterSeconds) && result.retryAfterSeconds >= 1 && result.retryAfterSeconds <= 60)).toBe(true);
        expect(f.rpc('ambassadors_hosted_rate_limit', `'model',${q(limitedSubject)}`).allowed).toBe(false);
        expect(f.rpc('ambassadors_hosted_rate_limit', `'model',${q('other-subject-' + randomUUID())}`).allowed).toBe(true);
        expect(() => f.rpc('ambassadors_hosted_rate_limit', "'unlimited','fixture'")).toThrow(/INVALID_INPUT/);
        note('persisted_throttle_is_atomic_across_concurrent_sessions_and_subject_scoped');
        expect(f.sql("select bool_and(not has_schema_privilege('anon',oid,'usage') and not has_schema_privilege('authenticated',oid,'usage')) from pg_namespace where nspname like 'ambassadors_local_%' or nspname in ('ambassadors_skincare','ambassadors_hosted');")).toBe('t');
        expect(f.sql("select count(*)>20 and bool_and(c.relrowsecurity and not has_table_privilege('anon',c.oid,'select,insert,update,delete') and not has_table_privilege('authenticated',c.oid,'select,insert,update,delete')) from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and (n.nspname like 'ambassadors_local_%' or n.nspname in ('ambassadors_skincare','ambassadors_hosted'));")).toBe('t');
        expect(() => f.sql('set role anon;select public.ambassadors_hosted_readiness();')).toThrow(/permission denied/);
        expect(() => f.sql('set role authenticated;select * from ambassadors_local_relationship_objectives.objectives;')).toThrow(/permission denied/);
        note('browser_database_roles_cannot_enter_private_schemas_or_operational_tables');
        const immutableTables = ['ambassadors_local_relationship_objectives.commands', 'ambassadors_local_relationship_objectives.audit', 'ambassadors_local_relationship_planning.plans',
          'ambassadors_local_relationship_knowledge.revisions', 'ambassadors_local_relationship_knowledge.reviews', 'ambassadors_local_relationship_knowledge.retractions', 'ambassadors_local_relationship_knowledge.commands', 'ambassadors_local_relationship_execution.receipts'];
        for (const table of immutableTables) expect(f.sql(`select not has_table_privilege('service_role',${q(table)},'update,delete');`), table).toBe('t');
        expect(f.sql("select bool_and(not p.prosecdef and has_function_privilege('service_role',p.oid,'execute') and not has_function_privilege('anon',p.oid,'execute') and not has_function_privilege('authenticated',p.oid,'execute')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'ambassadors_relationship_%' or p.proname='ambassadors_hosted_readiness');")).toBe('t');
        note('relationship_rpcs_are_service_only_invokers_and_receipts_append_only');
        const functionAclQuery = `select coalesce(jsonb_agg(jsonb_build_object('signature',p.oid::regprocedure::text,'securityDefiner',p.prosecdef,
          'serviceExecute',has_function_privilege('service_role',p.oid,'execute'),'anonExecute',has_function_privilege('anon',p.oid,'execute'),'authenticatedExecute',has_function_privilege('authenticated',p.oid,'execute'))),'[]')
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where (n.nspname='public' and p.proname like 'ambassadors_%' or n.nspname like 'ambassadors_local_%' or n.nspname in ('ambassadors_skincare','ambassadors_hosted'))
            and ((p.prosecdef and not (n.nspname='ambassadors_hosted' and (p.proname='scheduler_cron_status' and p.pronargs=0 or p.proname='http_network_ready' and p.pronargs=0 or p.proname='http_network_harden' and p.pronargs=0 or p.proname='http_secret_ready' and p.pronargs=2 or p.proname='http_enqueue' and p.pronargs=2 or p.proname='http_response' and p.pronargs=1 or p.proname='http_cron_status' and p.pronargs=1 or p.proname='http_wake_enqueue' and p.pronargs=1) and p.proconfig=array['search_path=pg_catalog, pg_temp']))
              or (p.prorettype<>'trigger'::regtype and not (n.nspname='ambassadors_hosted' and p.proname='http_network_harden' and p.pronargs=0) and not has_function_privilege('service_role',p.oid,'execute')) or has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'));`;
        const functionAclFailures = f.value(functionAclQuery);
        expect(functionAclFailures).toEqual([]); note('catalog_enumeration_protects_every_public_ambassadors_and_private_function');
        const unexpectedPublicRpc = f.value(`begin;create function public.ambassadors_unrevoked_fixture_canary() returns boolean language sql as $$select true$$;${functionAclQuery}rollback;`);
        expect(unexpectedPublicRpc.some((entry: any) => entry.signature === 'ambassadors_unrevoked_fixture_canary()' && entry.anonExecute && entry.authenticatedExecute)).toBe(true);
        note('catalog_audit_detects_unlisted_public_rpc_with_default_execute');
        for (const fault of ['function', 'service_grant', 'browser_grant', 'rls', 'version']) {
          const statement = fault === 'function' ? 'alter function public.ambassadors_relationship_execution_tick(text) rename to fixture_missing_execution_tick;'
            : fault === 'service_grant' ? 'revoke execute on function public.ambassadors_relationship_due_tick(text) from service_role;'
            : fault === 'browser_grant' ? 'grant execute on function public.ambassadors_relationship_due_tick(text) to anon;'
            : fault === 'rls' ? 'alter table ambassadors_local_relationship_planning.attempts disable row level security;'
            : "delete from ambassadors_hosted.schema_versions where version='invited-mvp-v1';";
          const broken = f.value(`begin;${statement}set local role service_role;select public.ambassadors_hosted_readiness();rollback;`);
          expect(broken.ready).toBe(false); expect(broken.missing.length).toBeGreaterThan(0); expect(readiness().ready).toBe(true);
          note(`readiness_fails_closed_for_missing_${fault}_and_recovers_after_rollback`);
        }
        const identities = ['maya', 'operator_demo', 'manager_demo', 'customer-' + randomUUID()]; const sessions: { actor: string; user: string; session: string }[] = [];
        f.sql(`insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(${q(identities[3])},'northline','Invited fictional VIP','loyal','N/A',8000,true);`);
        for (const actor of identities) {
          const user = randomUUID(); const session = randomUUID(); const role = actor === 'operator_demo' ? 'operator' : actor === 'manager_demo' ? 'manager' : 'customer';
          f.sql(`insert into auth.users(id) values(${q(user)});insert into auth.sessions(id,user_id) values(${q(session)},${q(user)});
            insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values(${q(user)},'northline',${q(actor)},${q(role)},${role === 'customer' ? q(actor) : 'null'});`);
          expect(f.value(`set role service_role;select coalesce(jsonb_agg(to_jsonb(binding)),'[]') from public.ambassadors_resolve_auth_session(${q(user)}::uuid,${q(session)}::uuid) binding;`)).toHaveLength(1);
          sessions.push({ actor, user, session });
        }
        note('server_owned_fixed_staff_and_invited_canonical_customer_bindings_resolve');
        const maya = sessions[0];
        const resolved = () => f.value(`set role service_role;select coalesce(jsonb_agg(to_jsonb(binding)),'[]') from public.ambassadors_resolve_auth_session(${q(maya.user)}::uuid,${q(maya.session)}::uuid) binding;`);
        f.sql(`delete from auth.sessions where id=${q(maya.session)};`); expect(resolved()).toEqual([]);
        f.sql(`insert into auth.sessions(id,user_id) values(${q(maya.session)},${q(maya.user)});update public.auth_bindings set enabled=false where auth_user_id=${q(maya.user)};`); expect(resolved()).toEqual([]);
        f.sql(`update public.auth_bindings set enabled=true where auth_user_id=${q(maya.user)};update public.customers set consented=false where id='maya';`); expect(resolved()).toHaveLength(1);
        expect(f.rpc('ambassadors_local_portal_order_history', "'northline','maya'").orders).toHaveLength(1);
        expect(() => f.rpc('ambassadors_consent', `'northline','maya',${j({ customerId: 'maya', productId: 'compat-alternative', maxPriceCents: 2000, idempotencyKey: 'compat-withdrawn-' + randomUUID() })}`)).toThrow(/UNAUTHORIZED|CONSENT_REQUIRED/);
        f.sql("update public.customers set consented=true where id='maya';"); expect(resolved()).toHaveLength(1);
        f.sql(`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id=${q(maya.session)};`); expect(resolved()).toEqual([]);
        f.sql(`update auth.sessions set not_after=null where id=${q(maya.session)};`); expect(resolved()).toHaveLength(1);
        expect(f.value(`set role service_role;select coalesce(jsonb_agg(to_jsonb(binding)),'[]') from public.ambassadors_resolve_auth_session(${q(maya.user)}::uuid,${q(sessions[1].session)}::uuid) binding;`)).toEqual([]);
        note('revoked_session_disabled_binding_and_wrong_session_fail_closed');
        note('withdrawn_commerce_permission_preserves_login_and_owned_history_but_blocks_purchase');
        note('supabase_session_not_after_expiry_is_enforced_from_actual_session_row');
        expect(() => f.rpc('ambassadors_relationship_workspace', "'foreign','operator_demo','maya'")).toThrow(/UNAUTHORIZED/);
        expect(() => f.rpc('ambassadors_relationship_workspace', "'northline','maya','maya'")).toThrow(/UNAUTHORIZED/);
        expect(f.rpc('ambassadors_local_portal_order_history', "'northline','jordan'").orders).toEqual([]);
        note('staff_relationship_scope_rejects_foreign_org_and_customer_identity');
        const recovery = f.rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(order.orderId)}::uuid,'Fictional compatibility carrier evidence shows a delayed saved parcel.',${q('compat-report-' + randomUUID())}`);
        f.rpc('ambassadors_relationship_command', `'northline','operator_demo','maya','start',null,null,null,${q('compat-start-' + randomUUID())}`);
        let workspace = f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','maya'");
        f.rpc('ambassadors_relationship_command', `'northline','operator_demo','maya','check',${q(workspace.objective.id)}::uuid,${workspace.objective.version},null,${q('compat-check-' + randomUUID())}`);
        workspace = f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','maya'"); expect(workspace.proposal.kind).toBe('delivery_recovery_review'); expect(workspace.proposal.source.id).toBe(recovery.id);
        note('complete_managed_dependency_closure_runs_canonical_observer_without_installers');
        f.rpc('ambassadors_bootstrap_customer_agent', `'northline','maya',${q('compat-private-bootstrap-' + randomUUID())}`);
        const memoryConsent = f.rpc('ambassadors_grant_memory_consent', `'northline','maya',${j({ purpose: 'recommendations', expiresInSeconds: 900, idempotencyKey: 'compat-private-consent-' + randomUUID() })}`);
        f.sql("update public.products set tags=array_append(tags,'HOSTED_PRIVATE_MEMORY_CANARY') where id='compat-alternative';");
        f.rpc('ambassadors_save_agent_memory', `'northline','maya',${j({ consentId: memoryConsent.id, key: 'preferred_styles', value: ['HOSTED_PRIVATE_MEMORY_CANARY'], idempotencyKey: 'compat-private-save-' + randomUUID() })}`);
        f.sql("update public.products set tags=array_remove(tags,'HOSTED_PRIVATE_MEMORY_CANARY') where id='compat-alternative';revoke select on public.agent_memories,public.agent_memory_consents from service_role;");
        expect(JSON.stringify(f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','maya'").brain)).not.toContain('HOSTED_PRIVATE_MEMORY_CANARY');
        note('staff_observer_never_reads_denied_customer_private_memory');
        const jordanConsent = f.rpc('ambassadors_consent', `'northline','jordan',${j({ customerId: 'jordan', productId: 'compat-original', maxPriceCents: 3000, idempotencyKey: 'compat-jordan-consent-' + randomUUID() })}`);
        const jordanOrder = f.rpc('ambassadors_order', `'northline','jordan',${j({ customerId: 'jordan', productId: 'compat-original', qty: 1, authorizationToken: jordanConsent.authorizationToken, idempotencyKey: 'compat-jordan-order-' + randomUUID() })},false`);
        f.rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(jordanOrder.orderId)}::uuid,'Separate fictional delayed order supplies an active planning fixture.',${q('compat-jordan-delay-' + randomUUID())}`);
        f.rpc('ambassadors_relationship_command', `'northline','operator_demo','jordan','start',null,null,null,${q('compat-jordan-start-' + randomUUID())}`);
        let jordanWorkspace = f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','jordan'"); f.rpc('ambassadors_relationship_planner_configure', 'true');
        f.rpc('ambassadors_relationship_planner_mode', `'northline','manager_demo','jordan',${q(jordanWorkspace.objective.id)}::uuid,${jordanWorkspace.objective.version},'model_assisted',${q('compat-jordan-mode-' + randomUUID())},true`);
        jordanWorkspace = f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','jordan'");
        f.rpc('ambassadors_relationship_command', `'northline','operator_demo','jordan','check',${q(jordanWorkspace.objective.id)}::uuid,${jordanWorkspace.objective.version},null,${q('compat-jordan-check-' + randomUUID())}`);
        const countedAttempt = f.rpc('ambassadors_relationship_planning_claim', `${q(randomUUID())}::uuid`); expect(countedAttempt.customerId).toBe('jordan');
        f.rpc('ambassadors_relationship_planning_step', `${q(countedAttempt.id)}::uuid,${q(countedAttempt.owner)}::uuid,${countedAttempt.fence},'counting',null`);
        f.rpc('ambassadors_relationship_planning_step', `${q(countedAttempt.id)}::uuid,${q(countedAttempt.owner)}::uuid,${countedAttempt.fence},'counted',500`);
        const activePlanningBefore = f.value(`select to_jsonb(attempt) from ambassadors_local_relationship_planning.attempts attempt where id=${q(countedAttempt.id)};`);
        const commerceAfterActivity = f.commerce();
        const beforeReinstall = f.records(['public.orders', 'public.action_receipts', 'public.auth_bindings', 'ambassadors_local_recovery.cases', 'ambassadors_local_relationship_objectives.objectives',
          'ambassadors_local_relationship_objectives.proposals', 'ambassadors_local_relationship_objectives.commands', 'ambassadors_local_workflow_jobs.jobs']);
        const beforeFingerprint = f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','maya'").brain.fingerprint;
        applyHostedCompatibilityMigrations(f.sql, root, database, upgrade);
        expect(f.records(['public.orders', 'public.action_receipts', 'public.auth_bindings', 'ambassadors_local_recovery.cases', 'ambassadors_local_relationship_objectives.objectives',
          'ambassadors_local_relationship_objectives.proposals', 'ambassadors_local_relationship_objectives.commands', 'ambassadors_local_workflow_jobs.jobs'])).toEqual(beforeReinstall);
        expect(f.rpc('ambassadors_relationship_workspace', "'northline','operator_demo','maya'").brain.fingerprint).toBe(beforeFingerprint); expect(readiness().ready).toBe(true);
        note('closure_reinstall_preserves_active_objective_proposal_fingerprint_and_saved_activity');
        expect(f.value(`select to_jsonb(attempt) from ambassadors_local_relationship_planning.attempts attempt where id=${q(countedAttempt.id)};`)).toEqual(activePlanningBefore);
        note('closure_reinstall_preserves_active_counted_attempt_lease_fence_and_reservations');
        expect(() => f.sql(`begin;${migrations.find(migration => /_invited_pilot_runtime\.sql$/.test(migration.name))!.body}\ncreate schema hosted_compatibility_rollback_canary;select 1/0;commit;`)).toThrow(/division by zero/);
        expect(f.sql("select to_regnamespace('hosted_compatibility_rollback_canary') is null;")).toBe('t'); expect(readiness().ready).toBe(true); expect(f.commerce()).toEqual(commerceAfterActivity);
        note('failed_closure_transaction_rolls_back_without_partial_schema_or_activity');
        expect(cases.length).toBeGreaterThanOrEqual(15);
        reports.push({ trial, mode, cases, scriptedCountedAttempt: { inputTokensCounted: 500, generationStarted: false },
          migrations: migrations.filter(migration => [...selectedBaseline, ...upgrade].includes(migration.name)).map(({ name, sha256 }) => ({ name, sha256 })) });
      } finally { if (created) f.sql(`drop database ${database} with(force);`, 'postgres'); rmSync(f.temporary, { recursive: true, force: true }); }
    }
    mkdirSync(`${root}/output/hosted-compatibility`, { recursive: true });
    writeFileSync(`${root}/output/hosted-compatibility/migrations.json`, JSON.stringify({ status: 'PASSED', recordedAt: new Date().toISOString(), database, databaseDropped: true,
      actualProviderCalls: 0, realAuth: false, proof: 'Managed migration-only local PostgreSQL compatibility; SQL Auth prerequisite rows are not Supabase Auth.', trials: reports }, null, 2) + '\n');
  }, 180000);
  it('applies the generated fictional provisioning artifact twice without resetting subsequent canonical activity', () => {
    const reports: unknown[] = []; const migrations = managedMigrations(root); const hostedEnd = migrations.findIndex(migration => migration.name === invitedHostedBaseline);
    const lastBaseline = migrations.findIndex(migration => migration.name === managedBaseline);
    const selected = [...migrations.slice(0, hostedEnd + 1), ...migrations.slice(lastBaseline + 1)].map(migration => migration.name);
    for (let trial = 1; trial <= 2; trial++) {
      const f = fixture(); let created = false;
      try {
        expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
        expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
        f.sql(`create database ${database};`, 'postgres'); created = true; prepareHostedCompatibilityAuthFixture(f.sql, database); applyHostedCompatibilityMigrations(f.sql, root, database, selected);
        f.sql("insert into public.organizations(id,name) values('northline','Northline Apparel (Demo)');insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values('maya','northline','Fictional pre-provision customer','loyal','N/A',8000,true);");
        const user = randomUUID(); const session = randomUUID();
        f.sql(`insert into auth.users(id,email) values(${q(user)},'fixture@hosted-compatibility.example');insert into auth.sessions(id,user_id) values(${q(session)},${q(user)});
          insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values(${q(user)},'northline','maya','customer','maya');`);
        const bindings = f.records(['public.auth_bindings']);
        const backup = `${f.temporary}/fictional-backup.json`; const output = `${f.temporary}/provision.sql`; writeFileSync(backup, JSON.stringify({ fixtureOnly: true }), { mode: 0o600 });
        execFileSync(process.execPath, [`${root}/scripts/provision-hosted-skincare.mjs`, '--project-ref', 'swvvnbnatmxuzfptufkc', '--confirm-replace-fictional-northline', '--backup-file', backup, '--output', output], { env: cleanEnv, stdio: 'pipe', timeout: 5000 });
        const artifact = readFileSync(output, 'utf8'); const first = f.value(artifact);
        expect(first.customers).toBe(12); expect(first.products).toBe(8); expect(first.historyReceipts).toBe(2); expect(first.bindingsPreserved).toBe(1); expect(f.records(['public.auth_bindings'])).toEqual(bindings);
        const consent = f.rpc('ambassadors_consent', `'northline','priya',${j({ customerId: 'priya', productId: 'dew-lip-rose', maxPriceCents: 2000, idempotencyKey: 'after-provision-consent-' + randomUUID() })}`);
        const purchaseInput = { customerId: 'priya', productId: 'dew-lip-rose', qty: 1, authorizationToken: consent.authorizationToken, idempotencyKey: 'after-provision-order-' + randomUUID() };
        const order = f.rpc('ambassadors_order', `'northline','priya',${j(purchaseInput)},false`); expect(order.run.state).toBe('completed');
        f.sql('update ambassadors_local_workflow_jobs.config set enabled=true where id;');
        const tables = ['public.customers', 'public.products', 'public.inventory', 'public.orders', 'public.action_receipts', 'public.auth_bindings', 'ambassadors_hosted.provision_commands', 'ambassadors_local_workflow_jobs.config'];
        const afterPurchase = f.records(tables); expect(f.value(artifact)).toEqual(first); expect(f.records(tables)).toEqual(afterPurchase);
        expect(f.sql('select count(*) from public.action_receipts;')).toBe('3'); expect(f.rpc('ambassadors_order', `'northline','priya',${j(purchaseInput)},false`)).toEqual(order);
        const fingerprint = artifact.match(/prior\.fingerprint<>'([a-f0-9]{64})'/)![1];
        expect(() => f.sql(artifact.replaceAll(fingerprint, 'f'.repeat(64)))).toThrow(/CONFLICT/); expect(f.records(tables)).toEqual(afterPurchase);
        reports.push({ trial, seedCustomers: 12, seedProducts: 8, seedReceipts: 2, receiptsAfterCanonicalPurchaseAndReplay: 3, bindingsPreserved: true, exactArtifactReplay: true, changedFingerprintDenied: true });
      } finally { if (created) f.sql(`drop database ${database} with(force);`, 'postgres'); rmSync(f.temporary, { recursive: true, force: true }); }
    }
    mkdirSync(`${root}/output/hosted-compatibility`, { recursive: true });
    writeFileSync(`${root}/output/hosted-compatibility/provisioning.json`, JSON.stringify({ status: 'PASSED', recordedAt: new Date().toISOString(), database, databaseDropped: true,
      proof: 'Offline provisioning generator and its exact SQL artifact applied only to owned disposable PostgreSQL. Fake owner-only backup, no cloud or Auth Admin request.', trials: reports }, null, 2) + '\n');
  }, 120000);
});
