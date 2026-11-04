import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_TEAM_ACCESS_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const json = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;

function disposable() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-team-access-`);
  const database = `ambassadors_team_access_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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

function installMigrations(f: Fixture) {
  const migrations = readdirSync(`${root}/supabase/migrations`).filter(name => name.endsWith('.sql')).sort();
  expect(migrations.filter(name => name.endsWith('_team_access.sql'))).toHaveLength(1);
  f.sql(`begin;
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
  f.sql(readFileSync(`${root}/scripts/seed.sql`, 'utf8'));
}

describe.skipIf(!enabled)('team access disposable SQL boundary', () => {
  it('proves Manager authority, bounded roster, CAS/replay/concurrency, resolver denial, RLS and monotonic owner re-enable', async () => {
    const f = disposable();
    let created = false;
    const call = <T>(statement: string) => f.value<T>(`set role service_role;${statement}`);
    const disable = (target: string, expected: number, key: string) => call<any>(`select public.ambassadors_team_access_disable('northline','manager_demo',${q(target)},${expected},${q(key)});`);
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(f.database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${f.database};`, 'postgres');
      created = true;
      installMigrations(f);
      const users = {
        operator: randomUUID(), manager: randomUUID(), customer: randomUUID(), foreign: randomUUID(),
      };
      const sessions = { operator: randomUUID(), manager: randomUUID() };
      f.sql(`
        insert into auth.users(id,email) values
          (${q(users.operator)}::uuid,'operator_demo.fixture@ambassadors-pilot.example'),
          (${q(users.manager)}::uuid,'manager_demo.fixture@ambassadors-pilot.example'),
          (${q(users.customer)}::uuid,'maya.fixture@ambassadors-pilot.example'),
          (${q(users.foreign)}::uuid,'foreign.fixture@other.example');
        insert into auth.sessions(id,user_id) values
          (${q(sessions.operator)}::uuid,${q(users.operator)}::uuid),
          (${q(sessions.manager)}::uuid,${q(users.manager)}::uuid);
        insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id,enabled)
          values(${q(users.operator)}::uuid,'northline','operator_demo','operator',null,true),
            (${q(users.manager)}::uuid,'northline','manager_demo','manager',null,true),
            (${q(users.customer)}::uuid,'northline','maya','customer','maya',true);
      `);

      const roster = call<any>("select public.ambassadors_team_access_roster('northline','manager_demo');");
      expect(roster).toMatchObject({ scope: 'single_workspace', mode: 'hosted', items: [{ actorId: 'operator_demo', role: 'operator', enabled: true, version: 1 }, { actorId: 'manager_demo', role: 'manager', enabled: true, version: 1 }] });
      expect(JSON.stringify(roster)).not.toContain(users.operator);
      expect(() => call<any>("select public.ambassadors_team_access_roster('northline','operator_demo');")).toThrow(/UNAUTHORIZED/);
      expect(() => call<any>("select public.ambassadors_team_access_roster(null,'manager_demo');")).toThrow(/UNAUTHORIZED/);

      const concurrent = await Promise.all([
        f.parallel(`set role service_role;select public.ambassadors_team_access_disable('northline','manager_demo','operator_demo',1,'team-access-concurrent-a');`),
        f.parallel(`set role service_role;select public.ambassadors_team_access_disable('northline','manager_demo','operator_demo',1,'team-access-concurrent-b');`),
      ]);
      expect(concurrent.filter(result => result.code === 0)).toHaveLength(1);
      expect(concurrent.filter(result => result.code !== 0).map(result => result.stderr)).toEqual([expect.stringMatching(/CONFLICT/) ]);
      const winner = JSON.parse(concurrent.find(result => result.code === 0)!.stdout);
      expect(winner).toMatchObject({ actorId: 'operator_demo', enabled: false, version: 2, disabledBy: 'manager_demo', replayed: false });
      expect(f.sql("select count(*) from ambassadors_hosted.team_access_audit where org_id='northline';")).toBe('1');

      const winningKey = f.sql("select idempotency_key from ambassadors_hosted.team_access_commands where target_actor_id='operator_demo' order by created_at desc limit 1;");
      const replay = disable('operator_demo', 1, winningKey);
      expect(replay).toMatchObject({ id: winner.id, version: 2, replayed: true });
      expect(() => disable('operator_demo', 2, 'team-access-concurrent-a')).toThrow(/CONFLICT/);
      expect(() => disable('manager_demo', 2, 'team-access-self')).toThrow(/UNAUTHORIZED/);
      expect(() => disable('maya', 2, 'team-access-customer')).toThrow(/UNAUTHORIZED/);
      expect(() => disable('foreign_actor', 2, 'team-access-foreign')).toThrow(/UNAUTHORIZED/);
      expect(() => call(`select public.ambassadors_team_access_disable('northline',null,'operator_demo',2,'team-access-null-manager');`)).toThrow(/UNAUTHORIZED/);
      expect(() => call(`select public.ambassadors_team_access_disable('other','manager_demo','operator_demo',2,'team-access-foreign-org');`)).toThrow(/UNAUTHORIZED/);

      expect(call<any>(`select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from public.ambassadors_resolve_auth_session(${q(users.operator)}::uuid,${q(sessions.operator)}::uuid) x;`)).toEqual([]);
      f.sql("update public.auth_bindings set enabled=false where actor_id='manager_demo';");
      expect(() => disable('operator_demo', 1, 'team-access-concurrent-a')).toThrow(/UNAUTHORIZED/);
      f.sql("update public.auth_bindings set enabled=true where actor_id='manager_demo';");

      const actors = [
        ['maya', 'customer'], ['jordan', 'customer'], ['priya', 'customer'],
        ['operator_demo', 'operator'], ['manager_demo', 'manager'],
        ...Array.from({ length: 9 }, (_, index) => [`customer-00000000-0000-4000-8000-${String(index + 4).padStart(12, '0')}`, 'customer']),
      ] as const;
      f.sql(`insert into public.customers(id,org_id,name,segment,size,budget_cents,consented)
        select actor,'northline',actor,'new','N/A',8000,true from (values
          ${actors.slice(5).map(([actor]) => `(${q(actor)})`).join(',')}
        ) v(actor) on conflict(id) do nothing;
        insert into auth.users(id,email)
        select gen_random_uuid(),actor||'.fixture@ambassadors-pilot.example'
        from (values ${actors.map(([actor]) => `(${q(actor)})`).join(',')}) v(actor)
        where not exists(select 1 from auth.users u where u.email=actor||'.fixture@ambassadors-pilot.example');`);
      const bindings = f.sql(`select jsonb_agg(jsonb_build_object('userId',u.id::text,'actorId',v.actor,'role',v.role) order by v.actor)
        from (values ${actors.map(([actor, role]) => `(${q(actor)},${q(role)})`).join(',')}) v(actor,role)
        join auth.users u on u.email=v.actor||'.fixture@ambassadors-pilot.example';`);
      call<any>(`select public.ambassadors_hosted_bind_pilot_logins(${q(bindings)}::jsonb,'team-access-provision-001');`);
      expect(f.sql("select version from public.auth_bindings where actor_id='operator_demo';")).toBe('3');
      expect(f.sql("select enabled and disabled_at is null from public.auth_bindings where actor_id='operator_demo';")).toBe('t');
      expect(f.sql("select count(*) from ambassadors_hosted.team_access_audit where org_id='northline';")).toBe('1');

      expect(f.sql("select relrowsecurity from pg_class where oid='ambassadors_hosted.team_access_commands'::regclass;")).toBe('t');
      expect(f.sql("select relrowsecurity from pg_class where oid='ambassadors_hosted.team_access_audit'::regclass;")).toBe('t');
      expect(f.sql("select has_table_privilege('anon','ambassadors_hosted.team_access_commands','select') or has_table_privilege('authenticated','ambassadors_hosted.team_access_commands','select');")).toBe('f');
      expect(f.sql("select has_function_privilege('anon','public.ambassadors_team_access_disable(text,text,text,integer,text)','execute');")).toBe('f');
      expect(() => f.sql("update ambassadors_hosted.team_access_audit set action='disable' where true;")).toThrow();
      expect(() => f.sql("delete from ambassadors_hosted.team_access_commands where true;")).toThrow();

      const before = f.sql("select jsonb_build_object('commands',(select count(*) from ambassadors_hosted.team_access_commands),'audit',(select count(*) from ambassadors_hosted.team_access_audit),'versions',(select jsonb_agg(jsonb_build_object('actor',actor_id,'version',version,'enabled',enabled) order by actor_id) from public.auth_bindings));");
      const teamMigration = readdirSync(`${root}/supabase/migrations`).find(name => name.endsWith('_team_access.sql'))!;
      f.sql(readFileSync(`${root}/supabase/migrations/${teamMigration}`, 'utf8'));
      expect(f.sql("select jsonb_build_object('commands',(select count(*) from ambassadors_hosted.team_access_commands),'audit',(select count(*) from ambassadors_hosted.team_access_audit),'versions',(select jsonb_agg(jsonb_build_object('actor',actor_id,'version',version,'enabled',enabled) order by actor_id) from public.auth_bindings));")).toBe(before);
    } finally {
      if (created) f.sql(`drop database ${f.database} with (force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 300_000);
});
