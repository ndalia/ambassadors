import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_CUSTOMER_PAGE_EVALUATION === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function disposableDatabase() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-customer-page-`);
  const database = `ambassadors_customer_page_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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
  const run = (databaseName: string, input: string) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', databaseName], {
    input,
    env: { ...env, PGDATABASE: databaseName },
    encoding: 'utf8',
    timeout: 30_000,
    stdio: 'pipe',
  }).trim();
  const sql = (input: string, databaseName = database) => run(databaseName, input);
  const boundedIndexes = readFileSync(`${root}/supabase/migrations/20261104011223_bounded_staff_read_indexes.sql`, 'utf8');
  const persistedCommerce = readFileSync(`${root}/supabase/migrations/20261026180027_persisted_commerce.sql`, 'utf8');
  const migration = readFileSync(`${root}/supabase/migrations/20261104085613_customer_page_rpc.sql`, 'utf8');
  const page = (search: string | null, limit: number, after: string | null) => JSON.parse(sql(`
    set role service_role;
    select public.ambassadors_local_customer_page(
      'northline',${search === null ? 'null' : q(search)},${limit},${after === null ? 'null' : q(after)}
    );
  `));
  return { database, temporary, boundedIndexes, persistedCommerce, sql, migration, page };
}

describe.skipIf(!enabled)('customer page disposable SQL boundary', () => {
  it('keeps the count exact, treats wildcard input literally, and enforces service-only scope', () => {
    const fixture = disposableDatabase();
    let created = false;
    try {
      expect(fixture.sql(`select 1 from pg_database where datname=${q(fixture.database)};`, 'postgres')).toBe('');
      fixture.sql(`create database ${fixture.database};`, 'postgres');
      created = true;
      fixture.sql(`do $$ begin
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
      end $$;`, 'postgres');
      fixture.sql(`begin;
        ${readFileSync(`${root}/supabase/migrations/0001_initial.sql`, 'utf8')}
        ${fixture.persistedCommerce}
        ${fixture.boundedIndexes}
        ${fixture.migration}
      commit;`);
      fixture.sql(`insert into public.organizations(id,name) values
          ('northline','Customer page fixture'),('other-org','Foreign customer page fixture');
        insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values
          ('a','northline','Same Name','new','M',10000,true),
          ('b','northline','Same Name','new','M',10000,true),
          ('c','northline','Literal%Name','new','M',10000,true),
          ('d','northline','Literal_Name','new','M',10000,true),
          ('e','northline','Beta Name','new','M',10000,true),
          ('foreign','other-org','Same Name','new','M',10000,true);`);

      const first = fixture.page(null, 2, null);
      expect(first).toMatchObject({ total: 5, limit: 2, nextCursor: 'b' });
      expect(first.items.map((item: { id: string }) => item.id)).toEqual(['a', 'b']);
      expect(Object.keys(first.items[0]).sort()).toEqual(['beauty', 'budget_cents', 'consented', 'id', 'last_purchased', 'name', 'preferred_colors', 'preferred_styles', 'segment', 'size']);
      expect(JSON.stringify(first)).not.toContain('created_at');

      const same = fixture.page('same', 1, null);
      expect(same).toMatchObject({ total: 2, nextCursor: 'a' });
      expect(same.items.map((item: { id: string }) => item.id)).toEqual(['a']);
      const sameAfter = fixture.page('same', 1, same.nextCursor);
      expect(sameAfter).toMatchObject({ total: 2, nextCursor: null });
      expect(sameAfter.items.map((item: { id: string }) => item.id)).toEqual(['b']);

      fixture.sql("delete from public.customers where id='a';");
      const afterDeletedAnchor = fixture.page('same', 1, same.nextCursor);
      expect(afterDeletedAnchor).toMatchObject({ total: 1, nextCursor: null });
      expect(afterDeletedAnchor.items.map((item: { id: string }) => item.id)).toEqual(['b']);

      expect(fixture.page('Literal%', 50, null)).toMatchObject({ total: 1, items: [{ id: 'c' }] });
      expect(fixture.page('Literal_', 50, null)).toMatchObject({ total: 1, items: [{ id: 'd' }] });
      expect(fixture.page('literal', 50, null)).toMatchObject({ total: 2, items: [{ id: 'c' }, { id: 'd' }] });

      expect(() => fixture.page('bad*search', 20, null)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.page(null, 0, null)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.page(null, 20, 'x'.repeat(201))).toThrow(/INVALID_INPUT/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_customer_page('other-org',null,20,null);"))
        .toThrow(/UNAUTHORIZED/);

      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_local_customer_page(text,text,integer,text)','execute')=false and has_function_privilege('authenticated','public.ambassadors_local_customer_page(text,text,integer,text)','execute')=false and has_function_privilege('service_role','public.ambassadors_local_customer_page(text,text,integer,text)','execute');")).toBe('t');
      expect(() => fixture.sql("set role anon;select public.ambassadors_local_customer_page('northline',null,20,null);"))
        .toThrow(/permission denied/);
      expect(() => fixture.sql("set role authenticated;select public.ambassadors_local_customer_page('northline',null,20,null);"))
        .toThrow(/permission denied/);
      expect(fixture.sql("select exists(select 1 from pg_indexes where schemaname='public' and indexname='idx_bounded_customers_org_id');")).toBe('t');
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 120_000);
});
