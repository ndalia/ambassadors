import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SMS_MANAGED_MIGRATION_EVALUATION === 'true';
const database = `ambassadors_sms_migration_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
const localUsername = userInfo().username;
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

function adaptOwnedFixture(body: string, target: string, username: string) {
  if (target !== database || !/^ambassadors_sms_migration_[a-f0-9]{24}$/.test(target)) throw new Error('SMS_MANAGED_FIXTURE_TARGET_NOT_OWNED');
  if (username !== localUsername || username !== userInfo().username) throw new Error('SMS_MANAGED_FIXTURE_USER_MISMATCH');
  return body
    .replaceAll("'ambassadors_sms_outbox_test'", q(target))
    .replaceAll("session_user<>'neha'", `session_user<>${q(username)}`)
    .replaceAll('set local role neha;', `set local role ${identifier(username)};`);
}

function fixture() {
  const temporary = mkdtempSync(join(tmpdir(), 'ambassadors-sms-managed-'));
  writeFileSync(join(temporary, 'empty'), '', { mode: 0o600 });
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    PGHOST: '127.0.0.1',
    PGPORT: '54329',
    PGUSER: localUsername,
    PGCONNECT_TIMEOUT: '3',
    PGGSSENCMODE: 'disable',
    PGPASSFILE: join(temporary, 'empty'),
    PGSERVICEFILE: join(temporary, 'empty'),
    PGAPPNAME: 'sms-managed-migration-test',
  };
  const sql = (input: string, target = database) => {
    try {
      return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
        input,
        env: { ...baseEnv, PGDATABASE: target },
        encoding: 'utf8',
        timeout: 120_000,
        stdio: 'pipe',
      }).trim();
    } catch (error) {
      const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
      const detail = stderr.match(/ERROR:[^\n]*/)?.[0] ?? stderr.slice(-500);
      throw new Error(`SMS managed migration SQL failed: ${detail}`);
    }
  };
  const waitForNoOtherSessions = () => {
    const deadline = Date.now() + 2_000;
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    while (true) {
      const sessions = sql(`select exists(select 1 from pg_stat_activity where datname=${q(database)});`, 'postgres');
      if (sessions === 'f') return;
      if (Date.now() >= deadline) throw new Error('SMS_MANAGED_FIXTURE_TARGET_DID_NOT_QUIESCE');
      Atomics.wait(sleeper, 0, 0, 10);
    }
  };
  return { temporary, sql, waitForNoOtherSessions, pgUser: localUsername };
}

const json = <T>(sql: (input: string, target?: string) => string, input: string, target = database) => JSON.parse(sql(input, target)) as T;

it('adapts only the owned fixture identity literals to the actual local Postgres role', () => {
  const adapted = adaptOwnedFixture("if current_database()<>'ambassadors_sms_outbox_test' or session_user<>'neha' then raise exception 'EXACT_SMS_TARGET_REQUIRED';end if; set local role neha;", database, localUsername);
  expect(adapted).toContain(`current_database()<>${q(database)}`);
  expect(adapted).toContain(`session_user<>${q(localUsername)}`);
  expect(adapted).toContain(`set local role ${identifier(localUsername)};`);
});

describe.skipIf(!enabled)('managed SMS notification migration', () => {
  it('installs fresh, passes the rollback fixture, and survives the canonical reset', () => {
    const f = fixture();
    let created = false;
    let report: Record<string, unknown> | null = null;
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      expect(f.pgUser).toBe(userInfo().username);
      f.sql(`create database ${database};`, 'postgres');
      created = true;

      f.sql('create schema auth; create table auth.users(id uuid primary key,email text); create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);');
      const migrationNames = readdirSync(join(root, 'supabase', 'migrations')).filter(name => name.endsWith('.sql')).sort();
      expect(migrationNames).toContain('20261103233945_sms_notification_outbox.sql');
      for (const name of migrationNames) {
        const body = readFileSync(join(root, 'supabase', 'migrations', name), 'utf8');
        expect(body).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;/im);
        f.sql(`begin;\n${body}\ncommit;`);
      }

      const seed = adaptOwnedFixture(readFileSync(join(root, 'tests', 'server', 'fixtures', 'sms-candidate-seed.sql'), 'utf8'), database, f.pgUser);
      f.sql(seed);
      // psql has exited, but its server backend can remain observable briefly;
      // let this exact owned target quiesce before the fixture's strict
      // OTHER_SMS_TARGET_SESSIONS guard runs. The guard itself is unchanged.
      f.waitForNoOtherSessions();
      const regression = adaptOwnedFixture(readFileSync(join(root, 'tests', 'server', 'fixtures', 'sms-outbox-regression.sql'), 'utf8'), database, f.pgUser);
      const receipt = JSON.parse(f.sql(regression).split(/\r?\n/).at(-1) ?? '{}') as { status: string; assertions: number; rolledBack: boolean; otherSessions: number };
      expect(receipt).toMatchObject({ status: 'PASSED', assertions: 54, rolledBack: true, otherSessions: 0 });

      const audit = json<{ smsTables: number; smsRlsTables: number; anonSchemaUsage: boolean; authenticatedSchemaUsage: boolean; anonTableSelect: number; authenticatedTableSelect: number; anonFunctionExecute: number; authenticatedFunctionExecute: number; serviceFunctionExecute: number; nonInvokerFunctions: number; smsRows: number; events: number }>(f.sql, `select jsonb_build_object(
        'smsTables',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ambassadors_sms_private' and c.relkind='r'),
        'smsRlsTables',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ambassadors_sms_private' and c.relkind='r' and c.relrowsecurity),
        'anonSchemaUsage',has_schema_privilege('anon','ambassadors_sms_private','USAGE'),
        'authenticatedSchemaUsage',has_schema_privilege('authenticated','ambassadors_sms_private','USAGE'),
        'anonTableSelect',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ambassadors_sms_private' and c.relkind='r' and has_table_privilege('anon',c.oid,'SELECT')),
        'authenticatedTableSelect',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ambassadors_sms_private' and c.relkind='r' and has_table_privilege('authenticated',c.oid,'SELECT')),
        'anonFunctionExecute',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='ambassadors_sms_private' or (n.nspname='public' and p.proname like 'ambassadors_sms_%')) and has_function_privilege('anon',p.oid,'EXECUTE')),
        'authenticatedFunctionExecute',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='ambassadors_sms_private' or (n.nspname='public' and p.proname like 'ambassadors_sms_%')) and has_function_privilege('authenticated',p.oid,'EXECUTE')),
        'serviceFunctionExecute',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='ambassadors_sms_private' or (n.nspname='public' and p.proname like 'ambassadors_sms_%')) and has_function_privilege('service_role',p.oid,'EXECUTE')),
        'nonInvokerFunctions',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='ambassadors_sms_private' or (n.nspname='public' and p.proname like 'ambassadors_sms_%')) and p.prosecdef),
        'smsRows',(select (select count(*) from ambassadors_sms_private.contacts)+(select count(*) from ambassadors_sms_private.consents)+(select count(*) from ambassadors_sms_private.outbox)+(select count(*) from ambassadors_sms_private.callbacks)),
        'events',(select count(*) from public.agent_events));`);
      // The customer-owned preference implementation and its two public
      // wrappers are the three additional service-only SMS functions, and
      // the worker execution slice adds five more service-only functions.
      expect(audit).toEqual({ smsTables: 4, smsRlsTables: 4, anonSchemaUsage: false, authenticatedSchemaUsage: false, anonTableSelect: 0, authenticatedTableSelect: 0, anonFunctionExecute: 0, authenticatedFunctionExecute: 0, serviceFunctionExecute: 30, nonInvokerFunctions: 0, smsRows: 0, events: 0 });

      f.sql(`begin;
        insert into public.customer_agents(id,org_id,customer_id,status,brain_revision) values('70000000-0000-4000-8000-000000000001','northline','maya','active',0);
        insert into public.agent_memory_consents(id,org_id,customer_agent_id,customer_id,purpose,granted_by,expires_at) values('70000000-0000-4000-8000-000000000002','northline','70000000-0000-4000-8000-000000000001','maya','recommendations','maya',clock_timestamp()+interval '1 hour');
        insert into public.agent_tasks(id,org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,memory_consent_id,checkpoint_json,receipt_json,idempotency_key) values('70000000-0000-4000-8000-000000000003','northline','70000000-0000-4000-8000-000000000001','maya','prepare_recommendations','queued',0,0,'70000000-0000-4000-8000-000000000002','{}','{}','sms-reset-fixture-task');
        insert into ambassadors_sms_private.contacts(id,org_id,customer_id,phone_e164,account_sid,service_sid,evidence_id,verified_by,verified_until) values('70000000-0000-4000-8000-000000000004','northline','maya','+12025550123','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','70000000-0000-4000-8000-000000000005','manager_demo',clock_timestamp()+interval '2 hours');
        insert into ambassadors_sms_private.consents(id,org_id,customer_id,contact_id,expires_at) values('70000000-0000-4000-8000-000000000006','northline','maya','70000000-0000-4000-8000-000000000004',clock_timestamp()+interval '20 minutes');
        insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at) values('70000000-0000-4000-8000-000000000007','northline','maya','70000000-0000-4000-8000-000000000003',0,'70000000-0000-4000-8000-000000000004',1,'70000000-0000-4000-8000-000000000006','sms-reset-fixture-outbox',repeat('a',64),clock_timestamp()+interval '2 minutes');
        insert into ambassadors_sms_private.callbacks(org_id,contact_id,account_sid,service_sid,message_sid,kind,fingerprint) values('northline','70000000-0000-4000-8000-000000000004','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','SMcccccccccccccccccccccccccccccccc','stop',repeat('b',64));
        commit;`);

      const stateBeforeReinstall = json<{ contacts: unknown[]; consents: unknown[]; outbox: unknown[]; callbacks: unknown[]; receiptReplay: unknown[] }>(f.sql, `select jsonb_build_object(
        'contacts',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.contacts t),
        'consents',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.consents t),
        'outbox',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.outbox t),
        'callbacks',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.callbacks t),
        'receiptReplay',jsonb_build_array(
          public.ambassadors_sms_get_receipt('northline','maya','70000000-0000-4000-8000-000000000007'),
          public.ambassadors_sms_get_receipt('northline','maya','70000000-0000-4000-8000-000000000007')));`);

      const managedSmsMigration = readFileSync(join(root, 'supabase', 'migrations', '20261103233945_sms_notification_outbox.sql'), 'utf8');
      f.sql(`begin;
${managedSmsMigration}
commit;`);
      const stateAfterReinstall = json<{ contacts: unknown[]; consents: unknown[]; outbox: unknown[]; callbacks: unknown[]; receiptReplay: unknown[] }>(f.sql, `select jsonb_build_object(
        'contacts',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.contacts t),
        'consents',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.consents t),
        'outbox',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.outbox t),
        'callbacks',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from ambassadors_sms_private.callbacks t),
        'receiptReplay',jsonb_build_array(
          public.ambassadors_sms_get_receipt('northline','maya','70000000-0000-4000-8000-000000000007'),
          public.ambassadors_sms_get_receipt('northline','maya','70000000-0000-4000-8000-000000000007')));`);
      expect(stateAfterReinstall).toEqual(stateBeforeReinstall);

      f.sql(readFileSync(join(root, 'scripts', 'seed.sql'), 'utf8'));
      const reset = json<{ smsContacts: number; smsConsents: number; smsOutbox: number; smsCallbacks: number; tasks: number; customers: number; products: number; inventory: number }>(f.sql, `select jsonb_build_object(
        'smsContacts',(select count(*) from ambassadors_sms_private.contacts), 'smsConsents',(select count(*) from ambassadors_sms_private.consents),
        'smsOutbox',(select count(*) from ambassadors_sms_private.outbox), 'smsCallbacks',(select count(*) from ambassadors_sms_private.callbacks),
        'tasks',(select count(*) from public.agent_tasks), 'customers',(select count(*) from public.customers),
        'products',(select count(*) from public.products), 'inventory',(select count(*) from public.inventory));`);
      expect(reset).toEqual({ smsContacts: 0, smsConsents: 0, smsOutbox: 0, smsCallbacks: 0, tasks: 0, customers: 3, products: 30, inventory: 60 });
      report = { status: 'PASSED', managedMigration: '20261103233945_sms_notification_outbox.sql', database, assertions: receipt.assertions, reinstall: 'PASSED_POPULATED_SMS_STATE_PRESERVED', reset: 'PASSED_CASCADE_AND_RESEEDED', audit };
    } finally {
      if (created) f.sql(`drop database ${database};`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
      if (report) {
        mkdirSync(join(root, 'output', 'release'), { recursive: true });
        writeFileSync(join(root, 'output', 'release', 'sms-managed-migration.json'), JSON.stringify({ ...report, databaseDropped: true }, null, 2) + '\n');
      }
    }
  }, 180_000);
});
