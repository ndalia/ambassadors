import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_CATALOG_SEARCH_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function disposableDatabase() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-catalog-search-`);
  const database = `ambassadors_catalog_search_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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
  const migration = readFileSync(`${root}/supabase/migrations/20261104114500_bounded_catalog_search.sql`, 'utf8');
  const sql = (input: string, databaseName = database) => run(databaseName, input);
  const search = (query: string | null, limit: number, offset: number) => JSON.parse(sql(`
    set role service_role;
    select public.ambassadors_catalog_search_page('northline',${query === null ? 'null' : q(query)},${limit},${offset});
  `));
  return { database, temporary, migration, sql, search };
}

describe.skipIf(!enabled)('bounded catalog search disposable SQL boundary', () => {
  it('keeps exact counts and stable pages across ties, literal punctuation and tenants', () => {
    const fixture = disposableDatabase();
    let created = false;
    try {
      expect(fixture.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(fixture.sql(`select 1 from pg_database where datname=${q(fixture.database)};`, 'postgres')).toBe('');
      fixture.sql(`create database ${fixture.database};`, 'postgres');
      created = true;
      fixture.sql(`do $$ begin
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
      end $$;
      ${readFileSync(`${root}/supabase/migrations/0001_initial.sql`, 'utf8')}
      ${readFileSync(`${root}/supabase/migrations/20261026180027_persisted_commerce.sql`, 'utf8')}
      ${fixture.migration}`);
      fixture.sql(`insert into public.organizations(id,name) values
          ('northline','Catalog search fixture'),('other-org','Foreign catalog fixture');
        insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
        select
          'sku-' || lpad(i::text,4,'0'),
          'northline',
          case when i <= 3 then 'Same Name'
               when i = 4 then 'Literal% Product'
               when i = 5 then 'Literal_ Product'
               else 'Catalog Product ' || lpad(i::text,4,'0') end,
          case when i = 6 then 'Special Category' else 'Catalog' end,
          case when i = 7 then 'Midnight' else 'black' end,
          case when i = 8 then array['Unique Tag']::text[] else array['tag']::text[] end,
          1000 + i,
          i % 2 = 0
        from generate_series(1,1003) as source(i);
        insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
          values('foreign-sku','other-org','Same Name','Catalog','black',array['tag'],900,false);`);

      const all = fixture.search(null, 3, 0);
      expect(all).toMatchObject({ total: 1003, offset: 0, hasMore: true, simulated: true });
      expect(all.products.map((product: { id: string }) => product.id)).toEqual(['sku-0006', 'sku-0007', 'sku-0008']);
      expect(all.products[0]).toMatchObject({ category: 'Special Category', imageHint: 'black Special Category' });

      const ties = fixture.search('same name', 2, 0);
      expect(ties).toMatchObject({ total: 3, offset: 0, hasMore: true });
      expect(ties.products.map((product: { id: string }) => product.id)).toEqual(['sku-0001', 'sku-0002']);
      const tiePage = fixture.search('same name', 2, 2);
      expect(tiePage).toMatchObject({ total: 3, offset: 2, hasMore: false });
      expect(tiePage.products.map((product: { id: string }) => product.id)).toEqual(['sku-0003']);

      expect(fixture.search('Literal%', 30, 0)).toMatchObject({ total: 1, products: [{ id: 'sku-0004' }] });
      expect(fixture.search('Literal_', 30, 0)).toMatchObject({ total: 1, products: [{ id: 'sku-0005' }] });
      expect(fixture.search('unique tag', 30, 0)).toMatchObject({ total: 1, products: [{ id: 'sku-0008' }] });
      expect(fixture.search('catalog product', 30, 997)).toMatchObject({ total: 998, products: [{ id: 'sku-1003' }] });
      expect(fixture.search(null, 3, 1000).products.map((product: { id: string }) => product.id)).toEqual(['sku-0001', 'sku-0002', 'sku-0003']);

      expect(() => fixture.search('x'.repeat(121), 30, 0)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.search(null, 0, 0)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.search(null, 31, 0)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.search(null, 30, 10001)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_catalog_search_page('other-org',null,30,0);"))
        .toThrow(/INVALID_INPUT/);

      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_catalog_search_page(text,text,integer,integer)','execute')=false and has_function_privilege('authenticated','public.ambassadors_catalog_search_page(text,text,integer,integer)','execute')=false and has_function_privilege('service_role','public.ambassadors_catalog_search_page(text,text,integer,integer)','execute');")).toBe('t');
      expect(() => fixture.sql("set role anon;select public.ambassadors_catalog_search_page('northline',null,30,0);"))
        .toThrow(/permission denied/);
      expect(() => fixture.sql("set role authenticated;select public.ambassadors_catalog_search_page('northline',null,30,0);"))
        .toThrow(/permission denied/);
      expect(fixture.sql("select exists(select 1 from pg_indexes where schemaname='public' and indexname='idx_bounded_products_org_name_id');")).toBe('t');
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
