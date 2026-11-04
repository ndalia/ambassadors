import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyHostedCompatibilityMigrations, hostedCompatibilityDatabase as database, managedMigrations, prepareHostedCompatibilityAuthFixture, seedHostedCompatibilityCanonicalRecords } from '../../scripts/hosted-compatibility-fixture.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url)); const script = `${root}/scripts/configure-hosted-scheduler.mjs`;
const cleanEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
const q = (value: string) => `'${value.replaceAll("'", "''")}'`; const key = () => `http-wake-test-${randomUUID()}`;
it('prepares private fixed-queue artifacts offline without Vault IDs or reusable credentials', () => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-http-artifacts-`);
  try {
    const artifacts: string[] = [];
    for (const flags of [['--prepare-network'], ['--queue', 'relationship', '--enable'], ['--queue', 'telegram', '--enable'], ['--queue', 'sms', '--enable'], ['--queue', 'relationship', '--disable']]) {
      const path = `${temporary}/${artifacts.length}.sql`;
      execFileSync(process.execPath, [script, '--project-ref', 'swvvnbnatmxuzfptufkc', ...flags, '--output', path], { env: cleanEnv, stdio: 'pipe' });
      expect(statSync(path).mode & 0o077).toBe(0); const sql = readFileSync(path, 'utf8'); artifacts.push(sql);
      expect(sql.indexOf('select * into prior')).toBeLessThan(sql.indexOf('Hosted compatibility is not ready'));
      expect(sql).not.toMatch(/Bearer|decrypted_secret|http_network_harden|OPENAI_API_KEY|TELEGRAM_BOT_TOKEN|\bhttp_get\s*\(/);
      expect(() => execFileSync(process.execPath, [script, '--project-ref', 'swvvnbnatmxuzfptufkc', ...flags, '--output', path], { env: cleanEnv, stdio: 'pipe' })).toThrow();
    }
    expect(artifacts[0]).toContain('create extension if not exists pg_net'); expect(artifacts[0]).not.toContain('cron.schedule');
    expect(artifacts[1]).toContain('ambassadors_hosted_scheduler_configure(false,false'); expect(artifacts[1]).toContain('ambassadors_relationship_planner_configure(true)');
    expect(artifacts[1]).toContain("where jobname in ('ambassadors-relationship-observer','ambassadors-relationship-execution')");
    expect(artifacts[1]).toContain("cron.schedule('ambassadors-http-relationship'"); expect(artifacts[1]).toContain('ambassadors_hosted_http_scheduler_configure_v2');
    expect(artifacts[3]).not.toContain('legacy-cutover'); expect(artifacts[3]).toContain("cron.schedule('ambassadors-http-sms'"); expect(artifacts[3]).toContain("configure_v2('sms',true");
    expect(artifacts[4]).toContain('ambassadors_relationship_planner_configure(false)');
    expect(artifacts[4]).not.toContain('create extension'); expect(artifacts[4]).toContain("where jobname='ambassadors-http-relationship'");
    for (const flags of [['--queue', 'foreign', '--enable'], ['--queue', 'relationship', '--enable', '--secret-id', randomUUID()], ['--prepare-network', '--queue', 'relationship'], ['--queue', 'relationship', '--enable', '--disable']]) {
      expect(() => execFileSync(process.execPath, [script, '--project-ref', 'swvvnbnatmxuzfptufkc', ...flags, '--output', `${temporary}/bad.sql`], { env: cleanEnv, stdio: 'pipe' })).toThrow();
    }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});

describe.skipIf(process.env.AMBASSADORS_HOSTED_HTTP_SCHEDULER_EVALUATION !== 'true')('one-shot HTTP wakes on real PostgreSQL with Supabase-shaped PUBLIC net grants', () => {
  it('passes two fresh owner/LOGIN, concurrency, replay, expiry and atomic cutover trials without Vault or providers', async () => {
    for (let trial = 0; trial < 2; trial++) {
      const temporary = mkdtempSync(`${tmpdir()}/hosted-http-sql-`); writeFileSync(`${temporary}/empty`, '', { mode: 0o600 });
      const env: NodeJS.ProcessEnv = { ...cleanEnv, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database, PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
      const sql = (input: string, target = database) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env: { ...env, PGDATABASE: target }, input, encoding: 'utf8', stdio: 'pipe', timeout: 15000 }).trim();
      const json = (input: string) => JSON.parse(sql(input));
      const rpc = (name: string, args: string) => json(`set role service_role;select to_jsonb(public.ambassadors_hosted_http_scheduler_${name}(${args}));`);
      const configure = (queue: string, enabled: boolean, requestKey = key()) => rpc('configure_v2', `${q(queue)},${enabled},${q(requestKey)}`);
      const tick = (queue = 'relationship') => rpc('tick', q(queue)); const status = (queue = 'relationship') => rpc('status', q(queue));
      const request = (queue = 'relationship') => json(`select jsonb_build_object('id',id,'headers',headers,'url',url,'timeout',timeout_milliseconds) from net.http_request_queue where url like ${q(queue === 'relationship' ? '%relationship-agent/run' : queue === 'telegram' ? '%telegram/run' : '%sms/run')} order by id desc limit 1;`);
      const consume = (r: any, queue = 'relationship', token = r.headers['x-ambassadors-wake-token']) => rpc('consume', `${q(queue)},${q(r.headers['x-ambassadors-wake-id'])}::uuid,${q(token)}`);
      const suffix = randomUUID().replaceAll('-', ''); const login = `http_canary_${suffix}`; const owner = `http_ext_${suffix}`; const project = `http_project_${suffix}`; let created = false; const roles: string[] = [];
      const asyncSql = (input: string) => new Promise<string>((resolve, reject) => {
        const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] }); let output = ''; let error = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), 10000); child.stdout.on('data', c => output += c); child.stderr.on('data', c => error += c); child.once('error', reject);
        child.once('exit', code => { clearTimeout(timer); code ? reject(new Error(error)) : resolve(output.trim()); }); child.stdin.end(input);
      });
      try {
        expect(sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
        expect(sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f'); sql(`create database ${database};`, 'postgres'); created = true;
        for (const role of [login, owner, project]) { sql(`create role ${role} login inherit;`, 'postgres'); roles.push(role); }
        sql(`grant pg_read_all_data to ${login};grant service_role to ${project};`, 'postgres');
        prepareHostedCompatibilityAuthFixture(sql, database); const allMigrations = managedMigrations(root); const migrations = allMigrations.filter((m: { name: string }) => m.name <= '20261102022248_hosted_one_shot_worker_wakes.sql');
        migrations.push(allMigrations.find((m: { name: string }) => m.name === '20261104193000_hosted_sms_scheduler.sql')!);
        applyHostedCompatibilityMigrations(sql, root, database, migrations.map((m: { name: string }) => m.name)); seedHostedCompatibilityCanonicalRecords(sql, database);
        expect(status()).toMatchObject({ enabled: false, status: 'disabled', latest: null }); expect(tick().outcome).toBe('disabled');
        expect(() => configure('relationship', true)).toThrow(/NOT_CONFIGURED/);
        // pg_net shape and ownership match hosted: PUBLIC grants cannot be revoked by the project role.
        sql(`create schema net authorization ${owner};create unlogged table net.http_request_queue(id bigserial primary key,url text,params jsonb,headers jsonb,timeout_milliseconds integer);
          create unlogged table net._http_response(id bigint,status_code integer,content text,timed_out boolean,error_msg text,created timestamptz default clock_timestamp());
          create function net.http_get(url text,params jsonb default '{}'::jsonb,headers jsonb default '{}'::jsonb,timeout_milliseconds integer default 2000) returns bigint language sql as $$insert into net.http_request_queue(url,params,headers,timeout_milliseconds) values($1,$2,$3,$4) returning id$$;
          alter table net.http_request_queue owner to ${owner};alter table net._http_response owner to ${owner};
          grant usage on schema net to public;set role ${owner};grant all on all tables in schema net to public;grant all on all sequences in schema net to public;reset role;
          grant usage on schema ambassadors_hosted to ${project};alter table ambassadors_hosted.http_wakes owner to ${project};alter table ambassadors_hosted.http_dispatches owner to ${project};alter table ambassadors_hosted.http_scheduler_config owner to ${project};alter function ambassadors_hosted.http_wake_enqueue(text) owner to ${project};
          set role ${project};revoke all on net.http_request_queue from public;reset role;`);
        expect(sql(`select has_table_privilege(${q(login)},'net.http_request_queue','SELECT,UPDATE');`)).toBe('t');
        expect(sql(`set role ${login};select count(*) from ambassadors_hosted.http_wakes;`)).toBe('0');
        expect(() => sql(`set role ${login};select public.ambassadors_hosted_http_scheduler_tick('relationship');`)).toThrow(/permission denied/);
        expect(() => sql("set role anon;select public.ambassadors_hosted_http_scheduler_tick('relationship');")).toThrow(/permission denied/);
        expect(() => rpc('configure', `'relationship',true,null,${q(key())}`)).toThrow(/NOT_CONFIGURED/);
        const originalKey = key(); const receipt = configure('relationship', true, originalKey); expect(configure('relationship', true, originalKey)).toEqual(receipt);
        expect(() => configure('relationship', false, originalKey)).toThrow(/CONFLICT/); configure('telegram', true); configure('sms', true);
        expect(() => rpc('configure', `'sms',true,null,${q(key())}`)).toThrow(/NOT_CONFIGURED/);
        expect(tick().queued).toBe(true); expect(tick().outcome).toBe('pending'); expect(tick('telegram').queued).toBe(true); expect(tick('sms').queued).toBe(true);
        expect(sql(`set role ${login};select count(*) from ambassadors_hosted.http_wakes;`)).toBe('0');
        expect(sql('select count(*) from ambassadors_hosted.http_wakes;')).toBe('3');
        const r = request(); const t = request('telegram'); const s = request('sms'); expect(r.url).toBe('https://ambassadors-mvp.vercel.app/api/internal/relationship-agent/run'); expect(r.timeout).toBe(35000); expect(t.timeout).toBe(65000); expect(s.url).toBe('https://ambassadors-mvp.vercel.app/api/internal/sms/run'); expect(s.timeout).toBe(35000);
        expect(Object.keys(r.headers).sort()).toEqual(['Accept', 'x-ambassadors-wake-id', 'x-ambassadors-wake-token']); expect(r.headers['x-ambassadors-wake-token']).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(sql(`set role ${login};select headers->>'x-ambassadors-wake-token' from net.http_request_queue where id=${r.id};`)).toBe(r.headers['x-ambassadors-wake-token']);
        const ledger = sql('select jsonb_agg(to_jsonb(w)) from ambassadors_hosted.http_wakes w;'); expect(ledger).not.toContain(r.headers['x-ambassadors-wake-token']);
        expect(consume(r, 'telegram')).toBe(false); expect(consume(r, 'relationship', 'x'.repeat(43))).toBe(false); expect(consume(s, 'telegram')).toBe(false); expect(consume(s, 'sms', 'x'.repeat(43))).toBe(false);
        const consumeSql = `set role service_role;select public.ambassadors_hosted_http_scheduler_consume('relationship',${q(r.headers['x-ambassadors-wake-id'])}::uuid,${q(r.headers['x-ambassadors-wake-token'])});`;
        expect((await Promise.all([asyncSql(consumeSql), asyncSql(consumeSql)])).sort()).toEqual(['f', 't']); expect(consume(r)).toBe(false);
        const smsConsumeSql = `set role service_role;select public.ambassadors_hosted_http_scheduler_consume('sms',${q(s.headers['x-ambassadors-wake-id'])}::uuid,${q(s.headers['x-ambassadors-wake-token'])});`;
        expect((await Promise.all([asyncSql(smsConsumeSql), asyncSql(smsConsumeSql)])).sort()).toEqual(['f', 't']); expect(consume(s)).toBe(false);
        expect(JSON.stringify(status())).not.toContain(r.headers['x-ambassadors-wake-token']); expect(JSON.stringify(status('sms'))).not.toContain(s.headers['x-ambassadors-wake-token']);
        configure('telegram', false); expect(consume(t, 'telegram')).toBe(false); configure('telegram', true); expect(consume(t, 'telegram')).toBe(false);
        sql(`insert into net._http_response(id,status_code,content) values(${s.id},204,'{}');`); expect(tick('sms').queued).toBe(true); const fencedSms = request('sms'); configure('sms', false); expect(consume(fencedSms, 'sms')).toBe(false); configure('sms', true); expect(consume(fencedSms, 'sms')).toBe(false);
        sql(`insert into net._http_response(id,status_code,content) values(${r.id},200,'{"ok":true,"data":{"processed":true},"ignored":"PRIVATE_RESPONSE_CANARY"}');`); expect(tick().queued).toBe(true);
        expect(status().lastCompleted).toMatchObject({ outcome: 'accepted', processed: true }); expect(JSON.stringify(status())).not.toContain('PRIVATE_RESPONSE_CANARY');
        const finalized = request();sql(`update ambassadors_hosted.http_dispatches set outcome='http_error',http_status=503,observed_at=clock_timestamp() where id=${q(finalized.headers['x-ambassadors-wake-id'])};`);
        expect(consume(finalized)).toBe(false);expect(tick().queued).toBe(true);
        const expiring = request(); sql(`update ambassadors_hosted.http_wakes set deadline_at=clock_timestamp()-interval '1 second' where id=${q(expiring.headers['x-ambassadors-wake-id'])};`); expect(consume(expiring)).toBe(false);
        sql("update ambassadors_hosted.http_dispatches set deadline_at=clock_timestamp()-interval '1 second' where queue='relationship' and outcome='queued';"); expect(tick().queued).toBe(true); expect(status().lastCompleted.outcome).toBe('unknown');
        const before = sql('select jsonb_agg(to_jsonb(w) order by id) from ambassadors_hosted.http_wakes w;'); sql(readFileSync(`${root}/supabase/migrations/20261102022248_hosted_one_shot_worker_wakes.sql`, 'utf8')); expect(sql('select jsonb_agg(to_jsonb(w) order by id) from ambassadors_hosted.http_wakes w;')).toBe(before);
        // The exact generated artifacts preserve unrelated schedules and Manager objective choices.
        sql(`update public.organizations set name='Dew Edit (Fictional Demo)' where id='northline';create schema cron;create table cron.job(jobid bigserial primary key,jobname text unique,schedule text,command text,active boolean default true);
          create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.job(jobname,schedule,command) values($1,$2,$3) on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command,active=true returning jobid$$;
          create function cron.unschedule(bigint) returns boolean language sql as $$delete from cron.job where jobid=$1 returning true$$;
          insert into cron.job(jobname,schedule,command) values('ambassadors-relationship-observer','* * * * *','old observer'),('ambassadors-relationship-execution','* * * * *','old execution'),('unrelated-job','0 * * * *','private unrelated command');
          set role service_role;select public.ambassadors_relationship_command('northline','operator_demo','maya','start',null,null,null,'http-preserved-objective');select public.ambassadors_relationship_planner_configure(true);
          select public.ambassadors_relationship_planner_mode('northline','manager_demo','maya',(select id from ambassadors_local_relationship_objectives.objectives where customer_id='maya'),1,'model_assisted','http-preserved-mode',true);select public.ambassadors_relationship_planner_configure(false);`);
        const objectives = sql('select jsonb_agg(to_jsonb(o) order by id) from ambassadors_local_relationship_objectives.objectives o;'); const paths = [`${temporary}/enable.sql`, `${temporary}/disable.sql`];
        for (const [i, flag] of ['--enable', '--disable'].entries()) execFileSync(process.execPath, [script, '--project-ref', 'swvvnbnatmxuzfptufkc', '--queue', 'relationship', flag, '--output', paths[i]!], { env: cleanEnv, stdio: 'pipe' });
        const enableSql = readFileSync(paths[0]!, 'utf8'); sql(enableSql); expect(sql('select enabled from ambassadors_local_relationship_planning.config where id;')).toBe('t'); expect(json('select jsonb_agg(jobname order by jobname) from cron.job;')).toEqual(['ambassadors-http-relationship', 'unrelated-job']);
        sql(readFileSync(paths[1]!, 'utf8')); const version = status().version; sql(enableSql); expect(status()).toMatchObject({ enabled: false, version }); expect(sql('select enabled from ambassadors_local_relationship_planning.config where id;')).toBe('f');
        expect(sql('select jsonb_agg(to_jsonb(o) order by id) from ambassadors_local_relationship_objectives.objectives o;')).toBe(objectives);
      } finally { if (created) sql(`drop database ${database} with(force);`, 'postgres'); for (const role of roles.reverse()) sql(`drop role ${role};`, 'postgres'); rmSync(temporary, { recursive: true, force: true }); }
    }
  }, 120000);
});
