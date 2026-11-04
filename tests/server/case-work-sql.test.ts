import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyHostedCompatibilityMigrations,
  hostedCompatibilityDatabase as database,
  managedMigrations,
  prepareHostedCompatibilityAuthFixture,
  seedHostedCompatibilityCanonicalRecords,
} from '../../scripts/hosted-compatibility-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const q = (value: unknown) => value === null ? 'null' : `'${String(value).replaceAll("'", "''")}'`;
const uuid = () => randomUUID();

function fixture() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-case-work-`);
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
  const sql = (input: string, target = database) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], {
    input,
    env: { ...env, PGDATABASE: target },
    encoding: 'utf8',
    timeout: 30_000,
    stdio: 'pipe',
  }).trim();
  const value = <T = unknown>(input: string): T => JSON.parse(sql(input));
  const rpc = <T = any>(name: string, args: string): T => value(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  const concurrentRpc = (name: string, args: string) => new Promise<unknown>((resolve, reject) => {
    const child = spawn('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let error = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timeout);
      if (code) reject(new Error(error.match(/ERROR:[^\n]*/)?.[0] ?? 'Disposable concurrent RPC failed.'));
      else {
        try { resolve(JSON.parse(output.trim())); }
        catch (failure) { reject(failure); }
      }
    });
    child.stdin.end(`set role service_role;select coalesce(to_jsonb(public.${name}(${args})),'null'::jsonb);`);
  });
  return { temporary, sql, value, rpc, concurrentRpc };
}

describe.skipIf(process.env.AMBASSADORS_CASE_WORK_EVALUATION !== 'true')('case work disposable SQL boundary', () => {
  it('persists actor-owned handoff, audit, idempotency and optimistic concurrency', async () => {
    const f = fixture(); let created = false;
    const caseId = uuid(); const runId = uuid(); const secondCase = uuid(); const secondRun = uuid(); const pagedCase = uuid(); const pagedRun = uuid();
    try {
      expect(f.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(f.sql(`select exists(select 1 from pg_database where datname=${q(database)});`, 'postgres')).toBe('f');
      f.sql(`create database ${database};`, 'postgres'); created = true;
      prepareHostedCompatibilityAuthFixture(f.sql, database);
      applyHostedCompatibilityMigrations(f.sql, root, database, managedMigrations(root).map(migration => migration.name));
      seedHostedCompatibilityCanonicalRecords(f.sql, database);
      f.sql(`insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values
        (${q(runId)}::uuid,'northline','maya','case-work fixture','brand_agent','needs_human'),
        (${q(secondRun)}::uuid,'northline','maya','case-work concurrency fixture','brand_agent','needs_human'),
        (${q(pagedRun)}::uuid,'northline','maya','case-work pagination fixture','brand_agent','needs_human');
        insert into public.human_cases(id,org_id,run_id,customer_id,product_id,failure_code,state,summary)
        values (${q(caseId)}::uuid,'northline',${q(runId)}::uuid,'maya','compat-original','FIXTURE','pending','Case-work fixture'),
          (${q(secondCase)}::uuid,'northline',${q(secondRun)}::uuid,'maya','compat-original','FIXTURE_CONCURRENT','pending','Concurrent case-work fixture'),
          (${q(pagedCase)}::uuid,'northline',${q(pagedRun)}::uuid,'maya','compat-original','FIXTURE_PAGED','pending','Paged case-work fixture');`);

      expect(() => f.rpc('ambassadors_case_work_get', `'northline','maya',${q(caseId)}::uuid,20,null`)).toThrow(/UNAUTHORIZED/);
      const initial = f.rpc<any>('ambassadors_case_work_get', `'northline','operator_demo',${q(caseId)}::uuid,20,null`);
      expect(initial).toMatchObject({ caseId, revision: 0, assignee: null, audit: [], auditCount: 0, nextCursor: null });
      expect(initial.staff).toEqual([{ actorId: 'operator_demo', role: 'operator' }, { actorId: 'manager_demo', role: 'manager' }]);
      expect(f.sql(`select p.provolatile from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='ambassadors_case_work' and p.proname='workspace' and p.pronargs=4;`)).toBe('s');

      const claimKey = 'case-work-claim-' + uuid();
      const claim = f.rpc<any>('ambassadors_case_work_claim', `'northline','operator_demo',${q(caseId)}::uuid,0,${q(claimKey)}`);
      expect(claim.receipt).toMatchObject({ action: 'claim', caseId, actorId: 'operator_demo', version: 1, idempotencyKey: claimKey });
      expect(f.rpc<any>('ambassadors_case_work_claim', `'northline','operator_demo',${q(caseId)}::uuid,0,${q(claimKey)}`)).toEqual(claim);
      expect(() => f.rpc('ambassadors_case_work_claim', `'northline','operator_demo',${q(caseId)}::uuid,1,${q(claimKey)}`)).toThrow(/CONFLICT/);
      expect(() => f.rpc('ambassadors_case_work_claim', `'northline','operator_demo',${q(caseId)}::uuid,0,${q('case-work-stale-' + uuid())}`)).toThrow(/CONFLICT/);

      const unassignKey = 'case-work-unassign-' + uuid();
      const unassigned = f.rpc<any>('ambassadors_case_work_handoff', `'northline','manager_demo',${q(caseId)}::uuid,null,1,${q(unassignKey)}`);
      expect(unassigned.workspace).toMatchObject({ revision: 2, assignee: null });
      expect(() => f.rpc('ambassadors_case_work_handoff', `'northline','operator_demo',${q(caseId)}::uuid,${q('manager_demo')},2,${q('case-work-owner-' + uuid())}`)).toThrow(/UNAUTHORIZED/);

      const triage = f.rpc<any>('ambassadors_case_work_triage', `'northline','operator_demo',${q(caseId)}::uuid,'high','2026-12-01T23:59:00Z',2,${q('case-work-triage-' + uuid())}`);
      expect(triage.workspace).toMatchObject({ revision: 3, severity: 'high' });
      const note = f.rpc<any>('ambassadors_case_work_note', `'northline','operator_demo',${q(caseId)}::uuid,'Internal only fixture note',3,${q('case-work-note-' + uuid())}`);
      expect(note.workspace.revision).toBe(4);
      expect(f.sql(`select count(*) from agent_events where case_id=${q(caseId)}::uuid;`)).toBe('0');
      expect(() => f.sql(`update ambassadors_case_work.audit set note='tampered' where case_id=${q(caseId)}::uuid;`)).toThrow(/CONFLICT/);
      expect(() => f.sql(`delete from ambassadors_case_work.audit where case_id=${q(caseId)}::uuid;`)).toThrow(/CONFLICT/);

      const concurrent = await Promise.allSettled([
        f.concurrentRpc('ambassadors_case_work_claim', `'northline','operator_demo',${q(secondCase)}::uuid,0,${q('case-work-concurrent-a-' + uuid())}`),
        f.concurrentRpc('ambassadors_case_work_claim', `'northline','manager_demo',${q(secondCase)}::uuid,0,${q('case-work-concurrent-b-' + uuid())}`),
      ]);
      expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(concurrent.filter(result => result.status === 'rejected').map(result => String(result.reason))).toEqual([expect.stringMatching(/CONFLICT/)]);

      let revision = 0;
      for (let index = 0; index < 21; index++) {
        const result = f.rpc<any>('ambassadors_case_work_note', `'northline','operator_demo',${q(pagedCase)}::uuid,${q('page note ' + index)},${revision},${q('case-work-page-' + index + '-' + uuid())}`);
        revision = result.receipt.version;
      }
      const firstPage = f.rpc<any>('ambassadors_case_work_get', `'northline','operator_demo',${q(pagedCase)}::uuid,20,null`);
      expect(firstPage.audit).toHaveLength(20); expect(firstPage.auditCount).toBe(21); expect(firstPage.nextCursor).toMatch(/^[0-9a-f-]{36}$/);
      const secondPage = f.rpc<any>('ambassadors_case_work_get', `'northline','operator_demo',${q(pagedCase)}::uuid,20,${q(firstPage.nextCursor)}::uuid`);
      expect(secondPage.audit).toHaveLength(1); expect(secondPage.auditCount).toBe(21); expect(secondPage.nextCursor).toBeNull();

      const transactionRead = JSON.parse(f.sql(`begin; set transaction isolation level repeatable read; select jsonb_build_object('revision', (ambassadors_case_work.workspace('northline',${q(pagedCase)}::uuid,20,null)->>'revision')::integer, 'auditCount', (ambassadors_case_work.workspace('northline',${q(pagedCase)}::uuid,20,null)->>'auditCount')::integer); rollback;`));
      expect(transactionRead).toEqual({ revision: 21, auditCount: 21 });

      f.sql(`update public.human_cases set state='resolved' where id=${q(caseId)}::uuid;`);
      expect(() => f.rpc('ambassadors_case_work_note', `'northline','operator_demo',${q(caseId)}::uuid,'closed note',4,${q('case-work-closed-' + uuid())}`)).toThrow(/CONFLICT/);
    } finally {
      if (created) f.sql(`drop database ${database} with(force);`, 'postgres');
      rmSync(f.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
