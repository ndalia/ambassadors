import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SOURCE_PAGES_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function disposable() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-source-pages-`);
  const database = `ambassadors_source_pages_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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
  expect(migrations.filter(name => name.endsWith('_source_pages.sql'))).toHaveLength(1);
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

describe.skipIf(!enabled)('bounded merchant source pages disposable SQL boundary', () => {
  it('keeps exact keyset counts, literal filters, source metadata and tenant/ACL boundaries', () => {
    const fixture = disposable();
    let created = false;
    const callCatalog = (query: string | null, limit: number, after: { name: string; id: string } | null = null) => fixture.value<any>(`set role service_role;
      select public.ambassadors_local_zapier_catalog_source_page(
        'northline','manager_demo',${query === null ? 'null' : q(query)},
        ${after ? q(after.name) : 'null'},${after ? q(after.id) : 'null'},${limit});`);
    const callStock = (query: string | null, location: string | null, outOfStock: boolean, limit: number,
      after: { name: string; productId: string; locationId: string } | null = null) => fixture.value<any>(`set role service_role;
      select public.ambassadors_local_zapier_stock_source_page(
        'northline','operator_demo',${query === null ? 'null' : q(query)},${location === null ? 'null' : q(location)},${outOfStock},
        ${after ? q(after.name) : 'null'},${after ? q(after.productId) : 'null'},${after ? q(after.locationId) : 'null'},${limit});`);
    try {
      expect(fixture.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(fixture.sql(`select exists(select 1 from pg_database where datname=${q(fixture.database)});`, 'postgres')).toBe('f');
      fixture.sql(`create database ${fixture.database};`, 'postgres');
      created = true;
      installMigrations(fixture);
      fixture.sql(`insert into public.organizations(id,name) values
          ('northline','Source page fixture'),('other-org','Foreign source page fixture');
        insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
        select 'src-'||lpad(i::text,4,'0'),'northline',
          case when i<=2 then 'Same Tie' when i=3 then 'Literal% Product' when i=4 then 'Literal_ Product' else 'Catalog Item '||lpad(i::text,4,'0') end,
          'skincare','cream',array['fixture'],2500+i,(i%2=0)
        from generate_series(1,1003) source(i);
        insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
          values('src-foreign','other-org','Same Tie','skincare','cream',array['fixture'],2500,false);
        insert into public.inventory(id,org_id,product_id,location_id,qty)
        select 'src-inv-online-'||lpad(i::text,4,'0'),'northline','src-'||lpad(i::text,4,'0'),'ONLINE',case when i%10=0 then 0 else 5 end
        from generate_series(1,1003) source(i)
        union all
        select 'src-inv-store-'||lpad(i::text,4,'0'),'northline','src-'||lpad(i::text,4,'0'),'SF-STORE',2
        from generate_series(1,1003) source(i)
        union all select 'src-inv-warehouse','northline','src-0001','WAREHOUSE',9;
        insert into public.inventory(id,org_id,product_id,location_id,qty)
          values('src-inv-foreign','other-org','src-foreign','ONLINE',9);
        update ambassadors_local_catalog.products set revision=7,last_source_at='2026-11-04T18:00:00Z'
          where product_id='src-0005';
        delete from ambassadors_local_catalog.products where product_id='src-0001';
        delete from ambassadors_local_stock.inventory where product_id='src-0001' and location_id='ONLINE';`);

      const first = callCatalog(null, 2);
      expect(first).toMatchObject({ total: 1003, limit: 2 });
      expect(first.products).toHaveLength(2);
      expect(first.nextCursor).toEqual({ name: first.products[1].product.name, id: first.products[1].product.id });
      expect(first.products.map((row: any) => row.product.id)).toEqual(['src-0005', 'src-0006']);
      expect(first.products[0]).toMatchObject({ revision: 7, lastSourceAt: '2026-11-04T18:00:00+00:00' });
      const second = callCatalog(null, 2, first.nextCursor);
      expect(second).toMatchObject({ total: 1003, limit: 2 });
      expect(second.products.map((row: any) => row.product.id)).toEqual(['src-0007', 'src-0008']);
      expect(new Set([...first.products, ...second.products].map((row: any) => row.product.id)).size).toBe(4);
      const missing = callCatalog('src-0001', 20);
      expect(missing).toMatchObject({ total: 1, products: [{ product: { id: 'src-0001' }, revision: 0, lastSourceAt: null }] });
      expect(callCatalog('same tie', 20)).toMatchObject({ total: 2, products: [{ product: { id: 'src-0001' } }, { product: { id: 'src-0002' } }] });
      expect(callCatalog('Literal%', 20)).toMatchObject({ total: 1, products: [{ product: { id: 'src-0003' } }] });
      expect(callCatalog('literal_', 20)).toMatchObject({ total: 1, products: [{ product: { id: 'src-0004' } }] });
      expect(callCatalog('same tie', 20).products.map((row: any) => row.product.id)).not.toContain('src-foreign');

      const stockFirst = callStock(null, null, false, 2);
      expect(stockFirst).toMatchObject({ total: 2005, limit: 2 });
      expect(stockFirst.rows).toHaveLength(2);
      expect(stockFirst.nextCursor).toEqual({ name: stockFirst.rows[1].productName, productId: stockFirst.rows[1].productId, locationId: stockFirst.rows[1].locationId });
      const stockSecond = callStock(null, null, false, 2, stockFirst.nextCursor);
      expect(stockSecond.total).toBe(2005);
      expect(new Set([...stockFirst.rows, ...stockSecond.rows].map((row: any) => `${row.productId}:${row.locationId}`)).size).toBe(4);
      expect(callStock('literal%', 'ONLINE', false, 20)).toMatchObject({ total: 1, rows: [{ productId: 'src-0003', locationId: 'ONLINE' }] });
      expect(callStock('literal_', 'SF-STORE', false, 20)).toMatchObject({ total: 1, rows: [{ productId: 'src-0004', locationId: 'SF-STORE' }] });
      expect(callStock(null, 'ONLINE', true, 20)).toMatchObject({ total: 100 });
      expect(callStock(null, 'SF-STORE', true, 20)).toMatchObject({ total: 0, rows: [] });
      expect(callStock('src-0001', null, false, 20)).toMatchObject({ total: 1, rows: [{ productId: 'src-0001', locationId: 'SF-STORE' }] });

      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_zapier_catalog_source_page('other-org','manager_demo',null,null,null,20);")).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_zapier_stock_source_page('northline','customer',null,null,false,null,null,null,20);")).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_zapier_catalog_source_page('northline','manager_demo',E'bad\\nvalue',null,null,20);")).toThrow(/INVALID_INPUT/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_zapier_stock_source_page('northline','manager_demo',null,'ONLINE',false,'partial',null,null,20);")).toThrow(/INVALID_INPUT/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_zapier_stock_source_page('northline','manager_demo',null,'WAREHOUSE',false,null,null,null,20);")).toThrow(/INVALID_INPUT/);
      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_local_zapier_catalog_source_page(text,text,text,text,text,integer)','execute') is false and has_function_privilege('authenticated','public.ambassadors_local_zapier_stock_source_page(text,text,text,text,boolean,text,text,text,integer)','execute') is false and has_function_privilege('service_role','public.ambassadors_local_zapier_catalog_source_page(text,text,text,text,text,integer)','execute');")).toBe('t');
      expect(() => fixture.sql("set role anon;select public.ambassadors_local_zapier_catalog_source_page('northline','manager_demo',null,null,null,20);")).toThrow(/permission denied/);
      expect(() => fixture.sql("set role authenticated;select public.ambassadors_local_zapier_stock_source_page('northline','manager_demo',null,null,false,null,null,null,20);")).toThrow(/permission denied/);
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 300_000);
});
