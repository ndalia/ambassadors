import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const enabled = process.env.AMBASSADORS_CASE_TRIAGE_EVALUATION === 'true';

function disposableDatabase() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-case-triage-`);
  const database = `ambassadors_case_triage_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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
  const run = (databaseName: string, input: string) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', databaseName], { input, env: { ...env, PGDATABASE: databaseName }, encoding: 'utf8', timeout: 30_000, stdio: 'pipe' }).trim();
  const migration = (name: string) => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8');
  const sql = (input: string, databaseName = database) => run(databaseName, input);
  const rpc = (actor: string, qValue: string | null, status: string | null, customerId: string | null, ownerId: string | null, severity: string | null, due: string | null, limit: number, after: string | null) => {
    const args = [qValue, status, customerId, ownerId, severity, due].map(value => value === null ? 'null' : q(value)).join(',');
    return JSON.parse(sql(`set role service_role;select public.ambassadors_case_triage_page('northline',${q(actor)},${args},${limit},${after === null ? 'null' : q(after) + '::uuid'});`));
  };
  return { database, sql, rpc, migration, temporary };
}

describe.skipIf(!enabled)('case triage disposable SQL boundary', () => {
  it('joins current work once, counts before the bound, and fails closed on staff and filter violations', () => {
    const fixture = disposableDatabase();
    let created = false;
    try {
      expect(fixture.sql(`select 1 from pg_database where datname=${q(fixture.database)};`, 'postgres')).toBe('');
      fixture.sql(`create database ${fixture.database};`, 'postgres');
      created = true;
      fixture.sql(`begin;
${fixture.migration('0001_initial.sql')}
${fixture.migration('20261026180027_persisted_commerce.sql')}
${fixture.migration('20261104010510_case_work.sql')}
${fixture.migration('20261104040402_case_triage_page.sql')}
commit;`);
      fixture.sql(`insert into organizations(id,name) values('northline','Triage fixture');
        insert into customers(id,org_id,name,segment,size,budget_cents,consented) values('maya','northline','Maya','loyal','M',10000,true);
        insert into products(id,org_id,name,category,color,tags,price_cents,is_sale) values('sku','northline','Fixture','Basics','black',array['fixture'],1000,false);
        insert into agent_runs(id,org_id,customer_id,task,initiator,state) values
          ('11111111-1111-4111-8111-111111111111','northline','maya','triage','brand_agent','needs_human'),
          ('22222222-2222-4222-8222-222222222222','northline','maya','triage','brand_agent','needs_human');
        insert into human_cases(id,org_id,run_id,customer_id,product_id,failure_code,state,summary) values
          ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','northline','11111111-1111-4111-8111-111111111111','maya','sku','FIXTURE','pending','literal % and _ search'),
          ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','northline','22222222-2222-4222-8222-222222222222','maya','sku','OTHER','resolved','resolved fixture');
        insert into ambassadors_case_work.work(org_id,case_id,severity,due_at,assignee_id,revision)
          values('northline','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','high',statement_timestamp() + interval '1 hour','operator_demo',4);
        insert into ambassadors_case_work.audit(org_id,case_id,revision,action,actor_id,note)
          values('northline','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,'note','operator_demo','PRIVATE INTERNAL AUDIT NOTE');`);

      const first = fixture.rpc('operator_demo', null, null, null, null, null, null, 1, null);
      expect(first.total).toBe(2);
      expect(first.items).toHaveLength(1);
      expect(first.items[0]).toMatchObject({ case: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, revision: 4, severity: 'high', assignee: { actorId: 'operator_demo', role: 'operator' } });
      expect(first.items[0]).not.toHaveProperty('audit');
      expect(JSON.stringify(first)).not.toContain('PRIVATE INTERNAL AUDIT NOTE');
      expect(first.nextCursor).toBeTruthy();
      const second = fixture.rpc('operator_demo', null, null, null, null, null, null, 1, first.nextCursor);
      expect(second.total).toBe(2);
      expect(second.items.map((item: { case: { id: string } }) => item.case.id)).toEqual(['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);
      expect(second.nextCursor).toBeNull();

      const filtered = fixture.rpc('operator_demo', 'literal % and _', 'open', 'maya', 'operator_demo', 'high', 'scheduled', 50, null);
      expect(filtered).toMatchObject({ total: 1, items: [{ revision: 4, severity: 'high' }] });
      const defaults = fixture.rpc('operator_demo', null, 'resolved', 'maya', 'unassigned', 'normal', 'none', 50, null);
      expect(defaults).toMatchObject({ total: 1, items: [{ revision: 0, severity: 'normal', dueAt: null, assignee: null }] });
      expect(() => fixture.rpc('maya', null, null, null, null, null, null, 20, null)).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.rpc('operator_demo', null, 'bogus', null, null, null, null, 20, null)).toThrow(/INVALID_INPUT/);
      expect(fixture.sql("select count(*)=2 from pg_indexes where indexname in ('idx_case_triage_human_cases_org_id','idx_case_triage_work_org_case');")).toBe('t');
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
