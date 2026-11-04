import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SMS_ENQUEUE_REPLAY_SQL === 'true';
const database = `ambassadors_sms_replay_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
const username = userInfo().username;
const account = 'AC' + 'a'.repeat(32);
const service = 'MG' + 'b'.repeat(32);
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

function fixture() {
  const temporary = mkdtempSync(join(tmpdir(), 'ambassadors-sms-replay-'));
  const empty = join(temporary, 'empty');
  writeFileSync(empty, '', { mode: 0o600 });
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, NODE_ENV: 'test', PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: username,
    PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: empty, PGSERVICEFILE: empty,
    PGAPPNAME: 'sms-enqueue-replay-sql-test',
  };
  const sql = (input: string, target = database) => {
    try {
      return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
        input, env: { ...baseEnv, PGDATABASE: target }, encoding: 'utf8', timeout: 120_000, stdio: 'pipe',
      }).trim();
    } catch (error) {
      const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
      const detail = stderr.match(/ERROR:[^\n]*/)?.[0] ?? stderr.slice(-800);
      throw new Error(`SMS enqueue replay SQL failed: ${detail}`);
    }
  };
  return { temporary, sql };
}

function adaptSeed(body: string) {
  if (!/^ambassadors_sms_replay_[a-f0-9]{24}$/.test(database)) throw new Error('SMS_REPLAY_FIXTURE_TARGET_NOT_OWNED');
  if (username !== userInfo().username) throw new Error('SMS_REPLAY_FIXTURE_USER_MISMATCH');
  return body
    .replaceAll("'ambassadors_sms_outbox_test'", q(database))
    .replaceAll("session_user<>'neha'", `session_user<>${q(username)}`)
    .replaceAll('set local role neha;', `set local role ${identifier(username)};`);
}

describe.skipIf(!enabled)('SMS enqueue replay disposable SQL boundary', () => {
  it('replays a redacted receipt after grant expiry/revocation and rejects rebinding', () => {
    const f = fixture();
    let created = false;
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329 and session_user=current_user;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      f.sql(`create database "${database}";`, 'postgres'); created = true;
      f.sql('create schema auth; create table auth.users(id uuid primary key,email text); create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);');
      const migrationNames = readdirSync(join(root, 'supabase', 'migrations')).filter(name => name.endsWith('.sql')).sort();
      expect(migrationNames.some(name => name.endsWith('_sms_enqueue_replay_lookup.sql'))).toBe(true);
      for (const name of migrationNames) {
        const body = readFileSync(join(root, 'supabase', 'migrations', name), 'utf8');
        expect(body).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;/im);
        f.sql(`begin;\n${body}\ncommit;`);
      }
      f.sql(adaptSeed(readFileSync(join(root, 'tests/server/fixtures/sms-candidate-seed.sql'), 'utf8')));

      const result = f.sql(`set role service_role;
do $$
declare
  contact jsonb; consent jsonb; task jsonb; intent jsonb; receipt jsonb; replay jsonb;
  events_before bigint; outbox_before bigint;
begin
  contact:=public.ambassadors_sms_register_contact('northline','manager_demo','maya','+12025550123',${q(account)},${q(service)},'71000000-0000-4000-8000-000000000001',clock_timestamp()+interval '2 hours','replay-register');
  consent:=public.ambassadors_sms_grant_consent('northline','maya',(contact->>'id')::uuid,600,'replay-consent');
  perform public.ambassadors_bootstrap_customer_agent('northline','maya','replay-bootstrap');
  task:=public.ambassadors_create_agent_task('northline','maya','{"kind":"prepare_recommendations","idempotencyKey":"replay-task"}');
  intent:=jsonb_build_object('taskId',task->>'id','taskVersion',0,'contactId',contact->>'id','contactRevision',1,
    'consentId',consent->>'id','expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '2 minutes')*1000),
    'idempotencyKey','replay-enqueue','fingerprint',repeat('a',64));
  receipt:=public.ambassadors_sms_enqueue('northline','maya',intent);
  if receipt<>jsonb_build_object('id',(receipt->>'id')::uuid,'taskId',(task->>'id')::uuid,'channel','sms','state','ready') then raise exception 'UNEXPECTED_INITIAL_RECEIPT';end if;
  select count(*) into events_before from public.agent_events;
  select count(*) into outbox_before from ambassadors_sms_private.outbox;
  replay:=public.ambassadors_sms_enqueue_replay('northline','maya',(task->>'id')::uuid,'replay-enqueue',(consent->>'id')::uuid);
  if replay<>receipt then raise exception 'INITIAL_REPLAY_CHANGED';end if;
  update ambassadors_sms_private.contacts set verified_until=created_at+interval '1 microsecond' where id=(contact->>'id')::uuid;
  update ambassadors_sms_private.consents set expires_at=granted_at+interval '1 microsecond',revoked_at=clock_timestamp() where id=(consent->>'id')::uuid;
  replay:=public.ambassadors_sms_enqueue_replay('northline','maya',(task->>'id')::uuid,'replay-enqueue',(consent->>'id')::uuid);
  if replay<>receipt then raise exception 'EXPIRED_REVOKED_REPLAY_CHANGED';end if;
  if (select count(*) from public.agent_events)<>events_before or (select count(*) from ambassadors_sms_private.outbox)<>outbox_before then raise exception 'REPLAY_MUTATED_STATE';end if;
  begin perform public.ambassadors_sms_enqueue_replay('northline','maya','71000000-0000-4000-8000-000000000020'::uuid,'replay-enqueue',(consent->>'id')::uuid);raise exception 'EXPECTED_TASK_CONFLICT';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_sms_enqueue_replay('northline','maya',(task->>'id')::uuid,'replay-enqueue','71000000-0000-4000-8000-000000000021'::uuid);raise exception 'EXPECTED_CONSENT_CONFLICT';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  if public.ambassadors_sms_enqueue_replay('northline','maya',(task->>'id')::uuid,'missing-replay-key',null) is not null then raise exception 'ABSENT_REPLAY_NOT_NULL';end if;
  if replay ? 'phone' or replay ? 'providerSid' or replay ? 'body' then raise exception 'PRIVATE_REPLAY_DATA';end if;
end$$;
select jsonb_build_object('status','PASSED','receipt',public.ambassadors_sms_enqueue_replay('northline','maya',(select id from public.agent_tasks where customer_id='maya' order by created_at limit 1),'replay-enqueue',(select id from ambassadors_sms_private.consents order by granted_at limit 1)),
  'serviceExecute',has_function_privilege('service_role','public.ambassadors_sms_enqueue_replay(text,text,uuid,text,uuid)','execute'),
  'anonExecute',has_function_privilege('anon','public.ambassadors_sms_enqueue_replay(text,text,uuid,text,uuid)','execute'),
  'authenticatedExecute',has_function_privilege('authenticated','public.ambassadors_sms_enqueue_replay(text,text,uuid,text,uuid)','execute'));`);
      const report = JSON.parse(result.split(/\r?\n/).at(-1) ?? '{}') as Record<string, unknown>;
      expect(report).toMatchObject({ status: 'PASSED', serviceExecute: true, anonExecute: false, authenticatedExecute: false });
      expect(() => f.sql("set role anon; select public.ambassadors_sms_enqueue_replay('northline','maya','71000000-0000-4000-8000-000000000020'::uuid,'missing-replay-key',null);"))
        .toThrow(/permission denied/);
    } finally {
      if (created) f.sql(`drop database "${database}" with (force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
