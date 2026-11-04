import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SMS_WORKER_SQL === 'true';
const database = `ambassadors_sms_worker_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
const username = userInfo().username;
const account = `AC${'a'.repeat(32)}`;
const service = `MG${'b'.repeat(32)}`;
const acceptedSid = `SM${'d'.repeat(32)}`;
const deliveredSid = `SM${'e'.repeat(32)}`;
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function fixture() {
  const temporary = mkdtempSync(join(tmpdir(), 'ambassadors-sms-worker-'));
  const empty = join(temporary, 'empty');
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    PGHOST: '127.0.0.1',
    PGPORT: '54329',
    PGUSER: username,
    PGCONNECT_TIMEOUT: '3',
    PGGSSENCMODE: 'disable',
    PGPASSFILE: empty,
    PGSERVICEFILE: empty,
    PGAPPNAME: 'sms-worker-sql-test',
  };
  const args = ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'];
  const sql = (input: string, target = database) => {
    try {
      return execFileSync('psql', args, {
        input,
        env: { ...baseEnv, PGDATABASE: target },
        encoding: 'utf8',
        timeout: 120_000,
        stdio: 'pipe',
      }).trim();
    } catch (error) {
      const stderr = (error as { stderr?: Buffer }).stderr?.toString() ?? '';
      const detail = stderr.match(/ERROR:[^\n]*/)?.[0] ?? stderr.slice(-800);
      throw new Error(`SMS worker SQL failed: ${detail}`);
    }
  };
  const sqlAsync = (input: string, target = database) => new Promise<string>((resolve, reject) => {
    const child = spawn('psql', args, { env: { ...baseEnv, PGDATABASE: target } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer | string) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer | string) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        reject(new Error(`SMS worker concurrent SQL failed (${code ?? signal}): ${stderr.slice(-800)}`));
      }
    });
    child.stdin.end(input);
  });
  return { temporary, sql, sqlAsync };
}

const json = <T>(sql: (input: string, target?: string) => string, input: string, target = database) =>
  JSON.parse(sql(input, target)) as T;

function adaptSeed(body: string) {
  if (!/^ambassadors_sms_worker_[a-f0-9]{16}$/.test(database)) throw new Error('SMS_WORKER_FIXTURE_TARGET_NOT_OWNED');
  if (username !== userInfo().username) throw new Error('SMS_WORKER_FIXTURE_USER_MISMATCH');
  return body
    .replaceAll("'ambassadors_sms_outbox_test'", q(database))
    .replaceAll("session_user<>'neha'", `session_user<>${q(username)}`)
    .replaceAll('set local role neha;', `set local role "${username.replaceAll('"', '""')}";`);
}

type Claim = {
  id: string;
  customerId: string;
  taskId: string;
  revision: number;
  attemptId: string;
};

type Receipt = { id: string; state: string; channel: string; taskId: string };

describe.skipIf(!enabled)('SMS worker disposable SQL boundary', () => {
  it('keeps worker authority, replay, ordering, stale reconciliation, and callback fences bounded', async () => {
    const f = fixture();
    let created = false;
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329 and session_user=current_user;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      f.sql(`create database "${database}";`, 'postgres');
      created = true;

      f.sql('create schema auth; create table auth.users(id uuid primary key,email text); create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);');
      const migrationNames = readdirSync(join(root, 'supabase', 'migrations')).filter((name) => name.endsWith('.sql')).sort();
      expect(migrationNames).toContain('20261104190642_sms_worker_execution.sql');
      for (const name of migrationNames) {
        const body = readFileSync(join(root, 'supabase', 'migrations', name), 'utf8');
        expect(body).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;/im);
        f.sql(`begin;\n${body}\ncommit;`);
      }

      f.sql(adaptSeed(readFileSync(join(root, 'tests', 'server', 'fixtures', 'sms-candidate-seed.sql'), 'utf8')));
      f.sql(`set role service_role;
do $$
declare
  customers text[]:=array['maya','jordan','priya'];
  phones text[]:=array['+12025550123','+12025550124','+12025550125'];
  evidence text[]:=array['60000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000003'];
  customer text;contact jsonb;consent jsonb;task jsonb;intent jsonb;
begin
  for i in 1..3 loop
    customer:=customers[i];
    contact:=public.ambassadors_sms_register_contact('northline','manager_demo',customer,phones[i],${q(account)},${q(service)},evidence[i]::uuid,clock_timestamp()+interval '2 hours','worker-register-'||customer);
    consent:=public.ambassadors_sms_grant_consent('northline',customer,(contact->>'id')::uuid,600,'worker-consent-'||customer);
    perform public.ambassadors_bootstrap_customer_agent('northline',customer,'worker-bootstrap-'||customer);
    task:=public.ambassadors_create_agent_task('northline',customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey','worker-task-'||customer));
    intent:=jsonb_build_object('taskId',task->>'id','taskVersion',0,'contactId',contact->>'id','contactRevision',1,
      'consentId',consent->>'id','expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '2 minutes')*1000),
      'idempotencyKey','worker-enqueue-'||customer,'fingerprint',repeat('a',64));
    perform public.ambassadors_sms_enqueue('northline',customer,intent);
  end loop;
end$$;`);

      const acl = json<{
        service: boolean;
        anon: boolean;
        authenticated: boolean;
        nonInvoker: number;
        emptySearchPath: number;
        signatures: number;
      }>(f.sql, `select jsonb_build_object(
        'service',(select bool_and(has_function_privilege('service_role',p.oid,'EXECUTE')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_sms_worker_%'),
        'anon',(select bool_or(has_function_privilege('anon',p.oid,'EXECUTE')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_sms_worker_%'),
        'authenticated',(select bool_or(has_function_privilege('authenticated',p.oid,'EXECUTE')) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_sms_worker_%'),
        'nonInvoker',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_sms_worker_%' and p.prosecdef),
        'emptySearchPath',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_sms_worker_%' and coalesce(array_to_string(p.proconfig,','),'') like '%search_path=%'),
        'signatures',(select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_sms_worker_%'));`);
      expect(acl).toEqual({ service: true, anon: false, authenticated: false, nonInvoker: 0, emptySearchPath: 5, signatures: 5 });

      // Only Maya is due. The other two rows are held back so two actual
      // worker sessions race for one globally eligible intent.
      f.sql("set role service_role; update ambassadors_sms_private.outbox set not_before=clock_timestamp()+interval '10 minutes' where customer_id in ('jordan','priya');");
      const raceSql = (key: string) => `set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},${q(key)}),'null'::jsonb);`;
      const race = await Promise.all([f.sqlAsync(raceSql('worker-race-a')), f.sqlAsync(raceSql('worker-race-b'))]);
      expect(race.filter((value) => value !== 'null')).toHaveLength(1);
      expect(race.filter((value) => value === 'null')).toHaveLength(1);
      const winnerIndex = race.findIndex((value) => value !== 'null');
      const winnerKey = winnerIndex === 0 ? 'worker-race-a' : 'worker-race-b';
      const firstClaim = JSON.parse(race[winnerIndex]) as Claim;
      expect(firstClaim).toMatchObject({ customerId: 'maya', attempt: 1 });
      expect(JSON.parse(f.sql(`set role service_role; select public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},${q(winnerKey)});`))).toEqual(firstClaim);
      expect(f.sql(`select count(*) from ambassadors_sms_private.outbox where state='claimed' and customer_id='maya';`)).toBe('1');

      const wrongScope = f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(`AC${'c'.repeat(32)}`)},${q(`MG${'d'.repeat(32)}`)},'worker-wrong-scope'),'null'::jsonb);`);
      expect(wrongScope).toBe('null');

      const firstBegin = json<{ kind: string; phone?: string }>(f.sql, `set role service_role; select public.ambassadors_sms_worker_begin('northline',${q(firstClaim.id)}::uuid,${firstClaim.revision},${q(firstClaim.attemptId)}::uuid,${q(account)},${q(service)});`);
      expect(firstBegin).toMatchObject({ kind: 'send', phone: '+12025550123' });
      const observedSending = json<{ kind: string; receipt: Receipt }>(f.sql, `set role service_role; select public.ambassadors_sms_worker_begin('northline',${q(firstClaim.id)}::uuid,${firstClaim.revision},${q(firstClaim.attemptId)}::uuid,${q(account)},${q(service)});`);
      expect(observedSending).toEqual({ kind: 'observed', receipt: { id: firstClaim.id, taskId: firstClaim.taskId, channel: 'sms', state: 'sending' } });

      // A newer Maya intent cannot overtake the unresolved sending attempt.
      const secondConsent = json<{ id: string }>(f.sql, `set role service_role; select public.ambassadors_sms_grant_consent('northline','maya',(select id from ambassadors_sms_private.contacts where customer_id='maya'),600,'worker-order-consent');`);
      const mayaParts = json<{ contactId: string; taskId: string }>(f.sql, "select jsonb_build_object('contactId',(select id from ambassadors_sms_private.contacts where customer_id='maya'),'taskId',(select id from public.agent_tasks where customer_id='maya' order by created_at limit 1));");
      const newer = json<Receipt>(f.sql, `set role service_role; select public.ambassadors_sms_enqueue('northline','maya',jsonb_build_object('taskId',${q(mayaParts.taskId)}::uuid,'taskVersion',0,'contactId',${q(mayaParts.contactId)}::uuid,'contactRevision',1,'consentId',${q(secondConsent.id)}::uuid,'expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '2 minutes')*1000),'idempotencyKey','worker-order-enqueue','fingerprint',repeat('b',64)));`);
      expect(newer.state).toBe('ready');
      expect(f.sql("set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline'," + q(account) + ',' + q(service) + ",'worker-order-blocked'),'null'::jsonb);" )).toBe('null');

      const firstSettlement = json<Receipt>(f.sql, `set role service_role; select public.ambassadors_sms_worker_settle('northline',${q(firstClaim.id)}::uuid,${firstClaim.revision},${q(firstClaim.attemptId)}::uuid,${q(JSON.stringify({ kind: 'accepted', sid: acceptedSid, status: 'accepted' }))}::jsonb,null);`);
      expect(firstSettlement).toMatchObject({ id: firstClaim.id, state: 'accepted' });
      const observedSettled = json<{ kind: string; receipt: Receipt }>(f.sql, `set role service_role; select public.ambassadors_sms_worker_begin('northline',${q(firstClaim.id)}::uuid,${firstClaim.revision},${q(firstClaim.attemptId)}::uuid,${q(account)},${q(service)});`);
      expect(observedSettled).toMatchObject({ kind: 'observed', receipt: { state: 'accepted', id: firstClaim.id } });

      const newerClaim = json<Claim>(f.sql, `set role service_role; select public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-order-release');`);
      expect(newerClaim).toMatchObject({ id: newer.id, customerId: 'maya', attempt: 1 });
      const newerBegin = json<{ kind: string }>(f.sql, `set role service_role; select public.ambassadors_sms_worker_begin('northline',${q(newerClaim.id)}::uuid,${newerClaim.revision},${q(newerClaim.attemptId)}::uuid,${q(account)},${q(service)});`);
      expect(newerBegin).toEqual({ kind: 'send', phone: '+12025550123' });
      expect(json<Receipt>(f.sql, `set role service_role; select public.ambassadors_sms_worker_settle('northline',${q(newerClaim.id)}::uuid,${newerClaim.revision},${q(newerClaim.attemptId)}::uuid,${q(JSON.stringify({ kind: 'accepted', sid: `SM${'f'.repeat(32)}`, status: 'accepted' }))}::jsonb,null);`)).toMatchObject({ state: 'accepted' });

      // Jordan is the only due row now. Mark it stale after begin and prove a
      // replayed reconcile key cannot classify another row on retry.
      f.sql("set role service_role; update ambassadors_sms_private.outbox set not_before=clock_timestamp()-interval '1 second' where customer_id='jordan' and state='ready';");
      const jordanClaim = json<Claim>(f.sql, `set role service_role; select public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-jordan-claim');`);
      expect(jordanClaim.customerId).toBe('jordan');
      expect(json<{ kind: string }>(f.sql, `set role service_role; select public.ambassadors_sms_worker_begin('northline',${q(jordanClaim.id)}::uuid,${jordanClaim.revision},${q(jordanClaim.attemptId)}::uuid,${q(account)},${q(service)});`)).toEqual({ kind: 'send', phone: '+12025550124' });
      f.sql(`set role service_role; update ambassadors_sms_private.outbox set sending_started_at=clock_timestamp()-interval '121 seconds' where id=${q(jordanClaim.id)}::uuid;`);
      const reconciled = json<{ markedUnknown: number }>(f.sql, "set role service_role; select public.ambassadors_sms_worker_reconcile('northline','worker-reconcile-one');");
      expect(reconciled).toEqual({ markedUnknown: 1 });
      expect(json<{ markedUnknown: number }>(f.sql, "set role service_role; select public.ambassadors_sms_worker_reconcile('northline','worker-reconcile-one');")).toEqual(reconciled);
      expect(json<{ markedUnknown: number }>(f.sql, "set role service_role; select public.ambassadors_sms_worker_reconcile('northline','worker-reconcile-two');")).toEqual({ markedUnknown: 0 });
      expect(f.sql("select state from ambassadors_sms_private.outbox where id=(select id from ambassadors_sms_private.outbox where customer_id='jordan' order by created_at limit 1);" )).toBe('unknown');
      const jordanExpiredConsent = json<{ id: string }>(f.sql, `set role service_role; select public.ambassadors_sms_grant_consent('northline','jordan',(select id from ambassadors_sms_private.contacts where customer_id='jordan'),600,'worker-jordan-expired-consent');`);
      const jordanParts = json<{ contactId: string; taskId: string }>(f.sql, "select jsonb_build_object('contactId',(select id from ambassadors_sms_private.contacts where customer_id='jordan'),'taskId',(select id from public.agent_tasks where customer_id='jordan' order by created_at limit 1));");
      f.sql(`set role service_role; insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at,created_at,not_before,retain_until)
        values('80000000-0000-4000-8000-000000000002','northline','jordan',${q(jordanParts.taskId)}::uuid,0,${q(jordanParts.contactId)}::uuid,1,${q(jordanExpiredConsent.id)}::uuid,'worker-jordan-expired-outbox',repeat('e',64),clock_timestamp()-interval '1 minute',clock_timestamp()-interval '3 minutes',clock_timestamp()-interval '2 minutes',clock_timestamp()+interval '30 days');`);
      expect(f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-jordan-expired'),'null'::jsonb);`)).toBe('null');
      expect(f.sql("select state from ambassadors_sms_private.outbox where id='80000000-0000-4000-8000-000000000002';")).toBe('suppressed');
      f.sql(`set role service_role; select public.ambassadors_sms_apply_status('northline',${q(jordanClaim.id)}::uuid,${q(jordanClaim.attemptId)}::uuid,${q(account)},${q(service)},${q(deliveredSid)},'delivered',null);`);
      expect(f.sql(`select state from ambassadors_sms_private.outbox where id=${q(jordanClaim.id)}::uuid;`)).toBe('delivered');
      expect(f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-no-blind-resend'),'null'::jsonb);`)).toBe('null');

      // A legitimate third attempt with an active claim lease is not an
      // exhausted ready/retry row: another run must leave that claim intact.
      const activeThirdConsent = json<{ id: string }>(f.sql, `set role service_role; select public.ambassadors_sms_grant_consent('northline','jordan',(select id from ambassadors_sms_private.contacts where customer_id='jordan'),600,'worker-active-third-consent');`);
      f.sql(`set role service_role; insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at,state,attempt,attempt_id,claim_until,created_at,not_before,retain_until)
        values('80000000-0000-4000-8000-000000000004','northline','jordan',${q(jordanParts.taskId)}::uuid,0,${q(jordanParts.contactId)}::uuid,1,${q(activeThirdConsent.id)}::uuid,'worker-active-third-outbox',repeat('1',64),clock_timestamp()+interval '2 minutes','claimed',3,'90000000-0000-4000-8000-000000000004',clock_timestamp()+interval '5 minutes',clock_timestamp(),clock_timestamp()-interval '1 second',clock_timestamp()+interval '30 days');`);
      expect(f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-active-third'),'null'::jsonb);`)).toBe('null');
      expect(f.sql("select state from ambassadors_sms_private.outbox where id='80000000-0000-4000-8000-000000000004';")).toBe('claimed');

      // An expired ready row is classified as suppressed, not left in the
      // queue forever. Priya then gets a fresh intent whose live authority is
      // withdrawn between claim and begin.
      const expiredConsent = json<{ id: string }>(f.sql, `set role service_role; select public.ambassadors_sms_grant_consent('northline','priya',(select id from ambassadors_sms_private.contacts where customer_id='priya'),600,'worker-expired-consent');`);
      const priyaParts = json<{ contactId: string; taskId: string }>(f.sql, "select jsonb_build_object('contactId',(select id from ambassadors_sms_private.contacts where customer_id='priya'),'taskId',(select id from public.agent_tasks where customer_id='priya' order by created_at limit 1));");
      f.sql(`set role service_role; insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at,created_at,not_before,retain_until)
        values('80000000-0000-4000-8000-000000000001','northline','priya',${q(priyaParts.taskId)}::uuid,0,${q(priyaParts.contactId)}::uuid,1,${q(expiredConsent.id)}::uuid,'worker-expired-outbox',repeat('e',64),clock_timestamp()-interval '1 minute',clock_timestamp()-interval '3 minutes',clock_timestamp()-interval '2 minutes',clock_timestamp()+interval '30 days');`);
      expect(f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-expired'),'null'::jsonb);`)).toBe('null');
      expect(f.sql("select state from ambassadors_sms_private.outbox where id='80000000-0000-4000-8000-000000000001';")).toBe('suppressed');

      const exhaustedConsent = json<{ id: string }>(f.sql, `set role service_role; select public.ambassadors_sms_grant_consent('northline','priya',(select id from ambassadors_sms_private.contacts where customer_id='priya'),600,'worker-exhausted-consent');`);
      f.sql(`set role service_role; insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at,attempt,attempt_id,created_at,not_before,retain_until)
        values('80000000-0000-4000-8000-000000000003','northline','priya',${q(priyaParts.taskId)}::uuid,0,${q(priyaParts.contactId)}::uuid,1,${q(exhaustedConsent.id)}::uuid,'worker-exhausted-outbox',repeat('f',64),clock_timestamp()+interval '2 minutes',3,'90000000-0000-4000-8000-000000000003',clock_timestamp(),clock_timestamp()-interval '1 second',clock_timestamp()+interval '30 days');`);
      expect(f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-exhausted'),'null'::jsonb);`)).toBe('null');
      expect(f.sql("select state from ambassadors_sms_private.outbox where id='80000000-0000-4000-8000-000000000003';")).toBe('suppressed');

      const liveConsent = json<{ id: string }>(f.sql, `set role service_role; select public.ambassadors_sms_grant_consent('northline','priya',(select id from ambassadors_sms_private.contacts where customer_id='priya'),600,'worker-live-fail-consent');`);
      const liveReceipt = json<Receipt>(f.sql, `set role service_role; select public.ambassadors_sms_enqueue('northline','priya',jsonb_build_object('taskId',${q(priyaParts.taskId)}::uuid,'taskVersion',0,'contactId',${q(priyaParts.contactId)}::uuid,'contactRevision',1,'consentId',${q(liveConsent.id)}::uuid,'expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '2 minutes')*1000),'idempotencyKey','worker-live-fail-enqueue','fingerprint',repeat('c',64)));`);
      expect(f.sql(`set role service_role; select coalesce(public.ambassadors_sms_worker_claim('northline',${q(`AC${'c'.repeat(32)}`)},${q(`MG${'d'.repeat(32)}`)},'worker-priya-wrong-scope'),'null'::jsonb);`)).toBe('null');
      const priyaClaim = json<Claim>(f.sql, `set role service_role; select public.ambassadors_sms_worker_claim('northline',${q(account)},${q(service)},'worker-priya-claim');`);
      expect(priyaClaim.id).toBe(liveReceipt.id);
      f.sql("set role service_role; update public.customers set consented=false where id='priya';");
      const suppressed = json<{ kind: string; receipt: Receipt }>(f.sql, `set role service_role; select public.ambassadors_sms_worker_begin('northline',${q(priyaClaim.id)}::uuid,${priyaClaim.revision},${q(priyaClaim.attemptId)}::uuid,${q(account)},${q(service)});`);
      expect(suppressed).toEqual({ kind: 'observed', receipt: { id: priyaClaim.id, taskId: priyaClaim.taskId, channel: 'sms', state: 'suppressed' } });
      expect(json<Receipt>(f.sql, `set role service_role; select public.ambassadors_sms_worker_suppress('northline',${q(priyaClaim.id)}::uuid,${priyaClaim.revision},${q(priyaClaim.attemptId)}::uuid);`)).toMatchObject({ id: priyaClaim.id, state: 'suppressed' });
      expect(f.sql(`select count(*) from public.mutation_receipts where action in ('sms_worker_claim','sms_worker_reconcile');`)).toBe('15');
    } finally {
      if (created) f.sql(`drop database "${database}" with (force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 240_000);
});
