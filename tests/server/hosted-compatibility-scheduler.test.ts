import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyHostedCompatibilityMigrations, hostedCompatibilityDatabase as database, managedMigrations, prepareHostedCompatibilityAuthFixture, seedHostedCompatibilityCanonicalRecords } from '../../scripts/hosted-compatibility-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url)); const script = `${root}/scripts/hosted-compatibility-scheduler.mjs`;
const cleanEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test' };
it.each([[], ['--confirm-disposable-db', 'ambassadors_skincare_demo'], ['--confirm-disposable-db', 'postgres']].map(args => ({ args })))
  ('scheduler verifier refuses unconfirmed/foreign targets before I/O: $args', ({ args }) => {
    expect(() => execFileSync(process.execPath, [script, ...args], { env: cleanEnv, stdio: 'pipe', timeout: 5000 })).toThrow(/Usage: node scripts\/hosted-compatibility-scheduler/);
  });
it('generates owner-only scheduler artifacts offline and limits disable to the two owned jobs', () => {
  const temporary = mkdtempSync(`${tmpdir()}/hosted-scheduler-artifact-`);
  try {
    for (const enabled of [true, false]) {
      const output = `${temporary}/${enabled ? 'enable' : 'disable'}.sql`;
      execFileSync(process.execPath, [`${root}/scripts/configure-hosted-scheduler.mjs`, '--project-ref', 'swvvnbnatmxuzfptufkc', enabled ? '--enable' : '--disable', ...(enabled ? ['--execution-enabled'] : []), '--output', output], { env: cleanEnv, stdio: 'pipe', timeout: 5000 });
      expect(statSync(output).mode & 0o077).toBe(0); const sql = readFileSync(output, 'utf8');
      expect(sql.indexOf('select * into prior')).toBeLessThan(sql.indexOf("if not coalesce((public.ambassadors_hosted_readiness()"));
      expect(sql).not.toMatch(/\b(?:net\.)?http_(?:post|get)\s*\(/i);
      if (enabled) { expect(sql.match(/perform cron\.schedule/g)).toHaveLength(2); }
      else { expect(sql).not.toContain('create extension'); expect(sql).toContain("where jobname in ('ambassadors-relationship-observer','ambassadors-relationship-execution')"); }
    }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});
const q = (value: unknown) => value === null ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const j = (value: unknown) => `${q(JSON.stringify(value))}::jsonb`;
const key = (label: string) => `scheduler-evaluation-${label}-${randomUUID()}`;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function fixture() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-hosted-scheduler-`); writeFileSync(`${temporary}/empty`, '', { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ...cleanEnv, PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database,
    PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
  const sql = (input: string, target = database) => {
    try { return execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { input, env: { ...env, PGDATABASE: target }, encoding: 'utf8', timeout: 15000, stdio: 'pipe' }).trim(); }
    catch (error) { const text = (error as { stderr?: Buffer }).stderr?.toString() ?? 'psql unavailable'; throw new Error('Disposable scheduler SQL: ' + (text.match(/ERROR:[^\n]*/)?.[0] ?? text.slice(0, 200))); }
  };
  const value = <T = any>(input: string): T => JSON.parse(sql(input));
  const rpc = (name: string, args = '') => value(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  const status = () => rpc('ambassadors_hosted_scheduler_status'); const tick = (queue: string) => rpc('ambassadors_hosted_scheduler_tick', q(queue));
  const configure = (enabled: boolean, execution: boolean, requestKey = key('config')) => rpc('ambassadors_hosted_scheduler_configure', `${enabled},${execution},${q(requestKey)}`);
  const workspace = (customer = 'maya') => rpc('ambassadors_relationship_workspace', `'northline','operator_demo',${q(customer)}`);
  const command = (customer: string, action: string) => { const o = workspace(customer).objective;
    return rpc('ambassadors_relationship_command', `'northline','operator_demo',${q(customer)},${q(action)},${action === 'start' ? 'null' : q(o.id) + '::uuid'},${action === 'start' ? 'null' : o.version},null,${q(key(action))}`); };
  const counts = () => value("select jsonb_build_object('orders',(select count(*) from public.orders),'receipts',(select count(*) from public.action_receipts),'offers',(select count(*) from ambassadors_local_recovery.offers),'grants',(select count(*) from ambassadors_local_relationship_execution.grants),'jobs',(select count(*) from ambassadors_local_workflow_jobs.jobs),'attempts',(select count(*) from ambassadors_local_relationship_planning.attempts));");
  const concurrentTick = (queue: string, application = key('tick')) => new Promise<any>((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env: { ...env, PGAPPNAME: application }, stdio: ['pipe', 'pipe', 'pipe'] }); let output = ''; let error = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 10000); child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { error += chunk; }); child.on('error', reject);
    child.on('exit', code => { clearTimeout(timeout); if (code) reject(new Error(error.match(/ERROR:[^\n]*/)?.[0] ?? 'Concurrent scheduler failed.')); else { try { resolve(JSON.parse(output)); } catch (failure) { reject(failure); } } });
    child.stdin.end(`set role service_role;select public.ambassadors_hosted_scheduler_tick(${q(queue)});`);
  });
  const held = async (setup: string) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] }); let output = ''; let error = '';
    let ready!: () => void; let failed!: (error: Error) => void; const started = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject; });
    const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
    const completed = new Promise<number | null>((resolve, reject) => {
      child.stdout.on('data', chunk => { output += chunk; if (output.includes('scheduler_fixture_ready')) ready(); }); child.stderr.on('data', chunk => { error += chunk; }); child.on('error', reject);
      child.on('exit', code => { clearTimeout(timeout); failed(new Error(error || 'Scheduler fixture exited before readiness.')); resolve(code); });
    });
    child.stdin.write(`begin;${setup};select 'scheduler_fixture_ready';\n`); await started;
    return { async release(input = 'commit;') { child.stdin.end(input); expect(await completed).toBe(0); } };
  };
  return { temporary, sql, value, rpc, status, tick, configure, workspace, command, counts, concurrentTick, held };
}

describe.skipIf(process.env.AMBASSADORS_HOSTED_COMPATIBILITY_SCHEDULER_EVALUATION !== 'true')('database-only deterministic hosted scheduler', () => {
  it('passes two fresh multi-wake policy, overlap, progress and replay trials without pg_cron or providers', async () => {
    rmSync(`${root}/output/hosted-compatibility/scheduler.json`, { force: true }); const reports: unknown[] = [];
    for (let trial = 1; trial <= 2; trial++) {
      const f = fixture(); let created = false;
      try {
        expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
        expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f'); f.sql(`create database ${database};`, 'postgres'); created = true;
        prepareHostedCompatibilityAuthFixture(f.sql, database); applyHostedCompatibilityMigrations(f.sql, root, database, managedMigrations(root).map(migration => migration.name)); seedHostedCompatibilityCanonicalRecords(f.sql, database);
        const cases: string[] = []; const note = (name: string) => cases.push(name);
        expect(f.status()).toMatchObject({ enabled: false, executionEnabled: false, status: 'disabled', modelCalls: 0, externalActions: 0, cron: { installed: false, jobs: [] } });
        const baseline = f.counts(); expect(f.tick('observer').outcome).toBe('disabled'); expect(f.tick('execution').outcome).toBe('disabled'); expect(f.counts()).toEqual(baseline);
        expect(() => f.tick('model')).toThrow(/INVALID_INPUT/); note('both_queues_default_off_and_invalid_queue_denied');
        for (const customer of ['maya', 'jordan']) {
          const approval = f.rpc('ambassadors_consent', `'northline',${q(customer)},${j({ customerId: customer, productId: 'compat-original', maxPriceCents: 3000, idempotencyKey: key('seed-consent') })}`);
          const order = f.rpc('ambassadors_order', `'northline',${q(customer)},${j({ customerId: customer, productId: 'compat-original', qty: 1, authorizationToken: approval.authorizationToken, idempotencyKey: key('seed-order') })},false`);
          f.rpc('ambassadors_local_recovery_case_report', `'northline','operator_demo',${q(order.orderId)}::uuid,'Fictional delayed parcel supplies a canonical scheduler care objective.',${q(key('delay'))}`); f.command(customer, 'start');
        }
        const configKey = key('enable-observer'); const configured = f.configure(true, false, configKey); expect(f.configure(true, false, configKey)).toEqual(configured);
        expect(() => f.configure(true, true, configKey)).toThrow(/CONFLICT/); expect(f.status().status).toBe('unknown');
        const first = f.tick('observer'); expect(first.outcome).toBe('processed'); expect(f.workspace('maya').objective.evaluations + f.workspace('jordan').objective.evaluations).toBe(1);
        expect(f.tick('observer').outcome).toBe('processed'); expect(f.workspace('maya').objective.evaluations + f.workspace('jordan').objective.evaluations).toBe(2); expect(f.tick('observer').outcome).toBe('idle');
        note('immutable_configuration_receipt_and_one_due_objective_per_observer_tick');
        let maya = f.workspace('maya'); expect(maya.proposal.kind).toBe('delivery_recovery_review');
        const preview = f.rpc('ambassadors_relationship_execution_get', "'northline','manager_demo','maya','compat-alternative'").preview;
        const authorization = f.rpc('ambassadors_relationship_execution_command', `'northline','manager_demo','maya',${q(maya.objective.id)}::uuid,${maya.objective.version},'authorize_execution',${q(preview.revision)},'compat-alternative',null,null,${q(key('authorize'))},true`);
        const beforeDisabledExecution = f.counts(); expect(f.tick('execution').outcome).toBe('disabled'); expect(f.counts()).toEqual(beforeDisabledExecution); note('execution_enablement_is_independent_from_observer_and_manager_authority');
        const beforeDraft = f.counts(); f.configure(true, true); f.command('maya', 'pause'); expect(f.tick('execution').outcome).toBe('idle'); expect(f.counts().offers).toBe(0); f.command('maya', 'resume');
        const executionResults = await Promise.all([f.concurrentTick('execution'), f.concurrentTick('execution')]); expect(executionResults.filter(result => result.processed)).toHaveLength(1);
        expect(f.counts().offers).toBe(1); expect(f.counts().grants).toBe(1); expect(f.counts().jobs).toBe(beforeDraft.jobs); expect(f.counts().attempts).toBe(beforeDraft.attempts);
        expect(f.counts().orders).toBe(beforeDraft.orders); expect(f.counts().receipts).toBe(beforeDraft.receipts);
        note('two_dispatch_processes_consume_one_unexpired_grant_after_pause_resume');
        expect(f.tick('observer').outcome).toBe('processed'); expect(f.workspace('maya').proposal).toBeNull();
        const execution = f.rpc('ambassadors_relationship_execution_get', "'northline','manager_demo','maya',null").latest; expect(execution.status).toBe('awaiting_manager'); expect(execution.grant.id).toBe(authorization.grantId);
        const progress = f.status(); expect(progress.progress.find((item: any) => item.queue === 'execution').lastProcessedAt).toBeTruthy(); expect(progress.progress.find((item: any) => item.queue === 'observer').lastProcessedAt).toBeTruthy();
        const persisted = f.value('select jsonb_agg(to_jsonb(p) order by queue) from ambassadors_hosted.scheduler_progress p;');
        expect(f.value('select jsonb_agg(to_jsonb(p) order by queue) from ambassadors_hosted.scheduler_progress p;')).toEqual(persisted); note('new_psql_client_processes_recover_persisted_due_progress_and_saved_execution');
        const holder = await f.held("set local role service_role;select public.ambassadors_hosted_scheduler_tick('observer')");
        let overlap; try { overlap = await Promise.race([f.concurrentTick('observer'), wait(1000).then(() => null)]); } finally { await holder.release(); }
        expect(overlap).toMatchObject({ processed: false, outcome: 'overlap' }); note('overlap_guard_returns_before_progress_row_wait_with_actual_open_transaction');
        const laneHolder = await f.held("select pg_advisory_xact_lock(hashtextextended('hosted-relationship-scheduler:observer',0))");
        try { expect(f.tick('execution').outcome).toBe('idle'); } finally { await laneHolder.release(); } note('observer_and_execution_have_separate_overlap_locks');
        f.rpc('ambassadors_relationship_planner_configure', 'true'); const beforePlannerBlock = f.counts(); expect(f.tick('observer').outcome).toBe('planner_enabled'); expect(f.tick('execution').outcome).toBe('planner_enabled');
        expect(f.counts()).toEqual(beforePlannerBlock); expect(() => f.configure(true, true)).toThrow(/NOT_CONFIGURED/); f.rpc('ambassadors_relationship_planner_configure', 'false'); note('database_scheduler_refuses_enabled_model_planner_without_provider_work');
        const fault = f.value(`begin;create or replace function public.ambassadors_relationship_due_tick(p_org text) returns jsonb language plpgsql as $$begin raise exception 'SECRET_RAW_SCHEDULER_CANARY';end$$;
          do $$begin perform set_config('scheduler_fixture.result',public.ambassadors_hosted_scheduler_tick('observer')::text,true);end$$;
          select jsonb_build_object('result',current_setting('scheduler_fixture.result')::jsonb,'status',public.ambassadors_hosted_scheduler_status());rollback;`);
        expect(fault.result).toMatchObject({ processed: false, outcome: 'error', errorCode: 'DATABASE_ERROR' }); expect(JSON.stringify(fault)).not.toContain('SECRET_RAW_SCHEDULER_CANARY'); note('canonical_failure_rolls_back_domain_and_records_only_finite_error');
        const cronMetadata = f.value(`begin;create schema cron;create table cron.job(jobid bigint primary key,jobname text,schedule text,active boolean,command text);create table cron.job_run_details(runid bigint,jobid bigint,status text,start_time timestamptz,end_time timestamptz,return_message text);
          insert into cron.job values(1,'ambassadors-relationship-observer','* * * * *',true,'SECRET_CRON_COMMAND'),(2,'ambassadors-relationship-execution','* * * * *',true,'SECRET_CRON_COMMAND'),(3,'other-private-job','* * * * *',true,'UNRELATED_CRON_CANARY');
          insert into cron.job_run_details values(1,1,'failed',clock_timestamp(),clock_timestamp(),'SECRET_CRON_ERROR');
          set local role service_role;select public.ambassadors_hosted_scheduler_status();rollback;`);
        expect(cronMetadata.cron.jobs).toHaveLength(2); for (const secret of ['SECRET_CRON_COMMAND', 'SECRET_CRON_ERROR', 'UNRELATED_CRON_CANARY', 'other-private-job']) expect(JSON.stringify(cronMetadata)).not.toContain(secret);
        expect(f.status().cron.installed).toBe(false); note('private_cron_metadata_helper_filters_exact_jobs_and_excludes_commands_and_error_text');
        const progressBeforeSnapshot = f.status().progress;
        expect(() => f.sql("begin isolation level repeatable read;set role service_role;select public.ambassadors_hosted_scheduler_tick('observer');commit;")).toThrow(/CONFLICT/);
        expect(f.status().progress).toEqual(progressBeforeSnapshot); note('non_current_snapshot_cannot_dispatch_or_update_progress');
        const jordan = f.workspace('jordan'); f.sql(`update ambassadors_local_relationship_objectives.objectives set deadline_at=clock_timestamp()+interval '1.8 seconds' where id=${q(jordan.objective.id)};`);
        const expiring = f.rpc('ambassadors_relationship_execution_get', "'northline','manager_demo','jordan','compat-alternative'").preview;
        f.rpc('ambassadors_relationship_execution_command', `'northline','manager_demo','jordan',${q(jordan.objective.id)}::uuid,${jordan.objective.version},'authorize_execution',${q(expiring.revision)},'compat-alternative',null,null,${q(key('expiring-authority'))},true`);
        const expiresAt = f.rpc('ambassadors_relationship_execution_get', "'northline','manager_demo','jordan',null").latest.grant.expiresAt;
        const expiryHolder = await f.held("select 1 from public.products where id='compat-alternative' for update"); const expiryApplication = 'sched-exp-' + randomUUID();
        const expiryTick = f.concurrentTick('execution', expiryApplication).catch(error => ({ fixtureError: error.message }));
        try {
          const lockDeadline = Date.now() + 3000;
          while (f.sql(`select exists(select 1 from pg_stat_activity where application_name=${q(expiryApplication)} and wait_event_type='Lock');`) !== 't') { assert.ok(Date.now() < lockDeadline); await wait(10); }
          while (f.sql(`select clock_timestamp()>=${q(expiresAt)}::timestamptz;`) !== 't') await wait(20);
        } finally { await expiryHolder.release(); }
        expect(await expiryTick).toMatchObject({ processed: true, outcome: 'processed', state: 'expired' });
        expect(f.counts().offers).toBe(1); expect(f.rpc('ambassadors_relationship_execution_get', "'northline','manager_demo','jordan',null").latest.receipt.status).toBe('blocked');
        note('scheduled_execution_uses_fresh_clock_after_lock_wait_and_expires_once');
        f.sql("update ambassadors_hosted.scheduler_config set updated_at=clock_timestamp()-interval '182 seconds';update ambassadors_hosted.scheduler_progress set last_tick_at=clock_timestamp()-interval '181 seconds';"); expect(f.status().status).toBe('stale');
        f.tick('observer'); f.tick('execution'); expect(f.status().status).toBe('reporting'); note('overdue_progress_reports_stale_and_real_dispatch_recovers');
        const beforeDisable = f.counts(); const disabledKey = key('disable'); f.configure(false, false, disabledKey); expect(f.tick('observer').outcome).toBe('disabled'); expect(f.tick('execution').outcome).toBe('disabled'); expect(f.counts()).toEqual(beforeDisable);
        const currentVersion = f.status().version; expect(f.configure(true, false, configKey)).toEqual(configured); expect(f.status().version).toBe(currentVersion); expect(f.status().enabled).toBe(false); note('old_configuration_replay_does_not_reenable_disabled_scheduler');
        expect(f.sql("select has_schema_privilege('anon','ambassadors_hosted','usage') or has_function_privilege('authenticated','public.ambassadors_hosted_scheduler_tick(text)','execute');")).toBe('f'); note('scheduler_control_progress_and_dispatch_are_service_only');
        assert.ok(cases.length >= 14); reports.push({ trial, cases });
      } finally { if (created) f.sql(`drop database ${database} with(force);`, 'postgres'); rmSync(f.temporary, { recursive: true, force: true }); }
    }
    mkdirSync(`${root}/output/hosted-compatibility`, { recursive: true }); writeFileSync(`${root}/output/hosted-compatibility/scheduler.json`, JSON.stringify({ status: 'PASSED', recordedAt: new Date().toISOString(), database,
      databaseDropped: true, actualProviderCalls: 0, actualPgCronExecution: false, proof: 'Real canonical SQL and concurrent psql processes; mocked cron catalog only verifies metadata privacy. Platform job supervision is a separate proof.', trials: reports }, null, 2) + '\n');
  }, 120000);
});
