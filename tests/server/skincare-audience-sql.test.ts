import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SKINCARE_AUDIENCE_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function disposable() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-skincare-audience-`);
  const database = `ambassadors_skincare_audience_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'test',
    PGHOST: '127.0.0.1',
    PGPORT: '54329',
    PGUSER: userInfo().username,
    PGDATABASE: database,
    PGCONNECT_TIMEOUT: '3',
    PGGSSENCMODE: 'disable',
    PGTZ: 'UTC',
    PGPASSFILE: `${temporary}/empty`,
    PGSERVICEFILE: `${temporary}/empty`,
  };
  const args = ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'];
  const sql = (input: string, target = database) => execFileSync('psql', [...args, '-d', target], {
    input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 120_000, stdio: 'pipe',
  }).trim();
  const value = <T>(input: string): T => JSON.parse(sql(input));
  return { database, temporary, sql, value };
}

type Fixture = ReturnType<typeof disposable>;

function installMigrations(fixture: Fixture) {
  const migrations = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
  expect(migrations.filter(name => name.endsWith('_skincare_audience_counts.sql'))).toHaveLength(1);
  fixture.sql(`begin;
    do $$ begin
      if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    end $$;
    create schema auth;
    create table auth.users(id uuid primary key,email text);
    create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users(id),not_after timestamptz);
    ${migrations.map(name => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8')).join('\n')}
    commit;`);
}

describe.skipIf(!enabled)('single-scan skincare audience aggregate disposable SQL boundary', () => {
  it('matches VIP/segment/consent launch-window semantics on 10k rows and remains service-role-only', () => {
    const fixture = disposable();
    let created = false;
    const call = (asOf: string, early: string | null, publicAt: string | null, org = 'northline') => fixture.value<any>(`set role service_role;
      select public.ambassadors_skincare_audience_counts(${q(org)},${q(asOf)}::timestamptz,
        ${early === null ? 'null' : `${q(early)}::timestamptz`},${publicAt === null ? 'null' : `${q(publicAt)}::timestamptz`});`);
    try {
      expect(fixture.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(fixture.sql(`select exists(select 1 from pg_database where datname=${q(fixture.database)});`, 'postgres')).toBe('f');
      fixture.sql(`create database ${fixture.database};`, 'postgres');
      created = true;
      installMigrations(fixture);
      fixture.sql(`insert into public.organizations(id,name) values
          ('northline','Skincare audience fixture'),('other-org','Foreign audience fixture');
        insert into public.customers(id,org_id,name,segment,size,budget_cents,consented,beauty)
        select 'audience-'||lpad(i::text,5,'0'),'northline','Audience '||i::text,
          case when i<=3000 then 'new' else 'loyal' end,'N/A',8000,i<=8000,
          case when i>9997 then null else jsonb_build_object(
            'routineInterests',jsonb_build_array('hydration'),
            'productPreferences',jsonb_build_array('fragrance-free'),
            'vipEarlyAccess',i%5=0) end
        from generate_series(1,10000) source(i);
        insert into public.customers(id,org_id,name,segment,size,budget_cents,consented,beauty)
          values('foreign-audience','other-org','Foreign Audience','new','N/A',8000,true,jsonb_build_object('vipEarlyAccess',true));`);

      expect(call('2026-11-02T23:59:59Z', '2026-11-03T00:00:00Z', '2026-11-05T00:00:00Z')).toEqual({ total: 9997, vip: 1999, new: 2400, returning: 5598, eligible: 0 });
      expect(call('2026-11-03T00:00:00Z', '2026-11-03T00:00:00Z', '2026-11-05T00:00:00Z')).toEqual({ total: 9997, vip: 1999, new: 2400, returning: 5598, eligible: 1600 });
      expect(call('2026-11-05T00:00:00Z', '2026-11-03T00:00:00Z', '2026-11-05T00:00:00Z')).toEqual({ total: 9997, vip: 1999, new: 2400, returning: 5598, eligible: 8000 });
      expect(call('2026-11-04T00:00:00Z', null, null)).toEqual({ total: 9997, vip: 1999, new: 2400, returning: 5598, eligible: 0 });
      expect(call('2026-11-04T00:00:00Z', '2026-11-06T00:00:00Z', '2026-11-05T00:00:00Z')).toEqual({ total: 9997, vip: 1999, new: 2400, returning: 5598, eligible: 0 });
      expect(() => call('2026-11-04T00:00:00Z', null, null, 'other-org')).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_skincare_audience_counts('northline',null,null,null);")).toThrow(/INVALID_INPUT/);
      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_skincare_audience_counts(text,timestamptz,timestamptz,timestamptz)','execute') is false and has_function_privilege('authenticated','public.ambassadors_skincare_audience_counts(text,timestamptz,timestamptz,timestamptz)','execute') is false and has_function_privilege('service_role','public.ambassadors_skincare_audience_counts(text,timestamptz,timestamptz,timestamptz)','execute');")).toBe('t');
      expect(() => fixture.sql("set role anon;select public.ambassadors_skincare_audience_counts('northline','2026-11-04T00:00:00Z',null,null);")).toThrow(/permission denied/);
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 300_000);
});
