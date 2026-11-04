import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SMS_CONTROLS_SQL === 'true';
const database = `ambassadors_sms_controls_${randomUUID().replaceAll('-', '').slice(0, 20)}`;
const username = userInfo().username;
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function fixture() {
  const temporary = mkdtempSync(join(tmpdir(), 'ambassadors-sms-controls-'));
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
    PGAPPNAME: 'sms-controls-sql-test',
  };
  const sql = (input: string, target = database) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', target], {
    input, env: { ...baseEnv, PGDATABASE: target }, encoding: 'utf8', timeout: 120_000, stdio: 'pipe',
  }).trim();
  return { temporary, sql };
}

const managedMigrations = () => readdirSync(join(root, 'supabase', 'migrations')).filter(name => name.endsWith('.sql')).sort();

describe.skipIf(!enabled)('customer SMS controls disposable SQL boundary', () => {
  it('returns masked status/latest redacted receipt, preserves revoke visibility, and keeps ACLs private', () => {
    const f = fixture();
    let created = false;
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${database};`, 'postgres'); created = true;
      f.sql("create schema auth; create table auth.users(id uuid primary key,email text); create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);");
      for (const name of managedMigrations()) {
        const body = readFileSync(join(root, 'supabase', 'migrations', name), 'utf8');
        expect(body).not.toMatch(/^\s*(?:begin|commit|rollback)\s*;/im);
        f.sql(`begin;\n${body}\ncommit;`);
      }
      f.sql(`insert into public.organizations(id,name) values ('northline','SMS controls fixture');
        insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
          values ('maya','northline','Maya Chen','loyal',array['minimal'],array['black'],'M',15000,true),
                 ('jordan','northline','Jordan Lee','new',array['minimal'],array['black'],'M',15000,true);
        insert into ambassadors_sms_private.contacts(id,org_id,customer_id,phone_e164,account_sid,service_sid,evidence_id,verified_by,verified_until)
          values ('70000000-0000-4000-8000-000000000001','northline','maya','+12025550123','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','70000000-0000-4000-8000-000000000005','manager_demo',clock_timestamp()+interval '2 hours');`);

      const initial = JSON.parse(f.sql("set role service_role; select public.ambassadors_sms_preferences('northline','maya');"));
      expect(initial.contact).toEqual({ id: '70000000-0000-4000-8000-000000000001', maskedPhone: '••••0123', verifiedUntil: expect.any(String), optedOut: false });
      expect(initial).toMatchObject({ canGrant: true, consent: null, latestReceipt: null });
      expect(JSON.stringify(initial)).not.toContain('+12025550123');
      const scoped = JSON.parse(f.sql("set role service_role; select public.ambassadors_sms_preferences_scoped('northline','maya','ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','MGbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');"));
      expect(scoped).toMatchObject({ canGrant: true, contact: initial.contact });
      const wrongScope = JSON.parse(f.sql("set role service_role; select public.ambassadors_sms_preferences_scoped('northline','maya','ACcccccccccccccccccccccccccccccccc','MGdddddddddddddddddddddddddddddddd');"));
      expect(wrongScope).toMatchObject({ canGrant: false, contact: initial.contact });

      const consent = JSON.parse(f.sql("set role service_role; select public.ambassadors_sms_grant_consent('northline','maya','70000000-0000-4000-8000-000000000001',600,'sms-controls-grant');"));
      expect(consent).toMatchObject({ contactId: '70000000-0000-4000-8000-000000000001', purpose: 'demo_notification' });
      const taskSql = `set role service_role;
        insert into public.customer_agents(id,org_id,customer_id,status,brain_revision) values('70000000-0000-4000-8000-000000000010','northline','maya','active',0);
        insert into public.agent_memory_consents(id,org_id,customer_agent_id,customer_id,purpose,granted_by,expires_at) values('70000000-0000-4000-8000-000000000011','northline','70000000-0000-4000-8000-000000000010','maya','recommendations','maya',clock_timestamp()+interval '1 hour');
        insert into public.agent_tasks(id,org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,memory_consent_id,checkpoint_json,receipt_json,idempotency_key) values('70000000-0000-4000-8000-000000000012','northline','70000000-0000-4000-8000-000000000010','maya','prepare_recommendations','queued',0,0,'70000000-0000-4000-8000-000000000011','{}','{}','sms-controls-task');
        insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at)
          values('70000000-0000-4000-8000-000000000013','northline','maya','70000000-0000-4000-8000-000000000012',0,'70000000-0000-4000-8000-000000000001',1,${q(consent.id)},'sms-controls-outbox',repeat('a',64),clock_timestamp()+interval '2 minutes');`;
      f.sql(taskSql);
      const used = JSON.parse(f.sql("set role service_role; select public.ambassadors_sms_preferences('northline','maya');"));
      expect(used).toMatchObject({ consent: { id: consent.id, used: true }, latestReceipt: { id: '70000000-0000-4000-8000-000000000013', taskId: '70000000-0000-4000-8000-000000000012', channel: 'sms', state: 'ready' } });
      expect(JSON.stringify(used)).not.toMatch(/\+12025550123|provider_sid|message_sid|phone_e164/);

      f.sql(`set role service_role; select public.ambassadors_sms_revoke_consent('northline','maya',${q(consent.id)}::uuid,'sms-controls-revoke'); update public.customers set consented=false where id='maya';`);
      const revoked = JSON.parse(f.sql("set role service_role; select public.ambassadors_sms_preferences('northline','maya');"));
      expect(revoked).toMatchObject({ canGrant: false, consent: { id: consent.id, revoked: true, used: true }, latestReceipt: { state: 'suppressed' } });

      expect(() => f.sql("set role service_role; select public.ambassadors_sms_preferences('other-org','maya');")).toThrow(/UNAUTHORIZED/);
      expect(() => f.sql("set role anon; select public.ambassadors_sms_preferences('northline','maya');")).toThrow(/permission denied/);
      expect(f.sql("select has_function_privilege('anon','public.ambassadors_sms_preferences(text,text)','execute')=false and has_function_privilege('authenticated','public.ambassadors_sms_preferences(text,text)','execute')=false and has_function_privilege('service_role','public.ambassadors_sms_preferences(text,text)','execute') and has_function_privilege('anon','public.ambassadors_sms_preferences_scoped(text,text,text,text)','execute')=false and has_function_privilege('service_role','public.ambassadors_sms_preferences_scoped(text,text,text,text)','execute');", database)).toBe('t');
    } finally {
      if (created) f.sql(`drop database ${database} with (force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
