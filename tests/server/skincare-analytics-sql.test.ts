import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_SKINCARE_ANALYTICS_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const scenarioStartedAt = '2026-11-01T00:00:00.000001Z';

function disposableDatabase() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-skincare-analytics-`);
  const database = `ambassadors_skincare_analytics_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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
  const run = (databaseName: string, input: string) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', databaseName], {
    input,
    env: { ...env, PGDATABASE: databaseName },
    encoding: 'utf8',
    timeout: 60_000,
    stdio: 'pipe',
  }).trim();
  const sql = (input: string, databaseName = database) => run(databaseName, input);
  const applyMigration = (name: string) => execFileSync('psql', ['-1', '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', database, '-f', `${root}/supabase/migrations/${name}`], {
    env,
    encoding: 'utf8',
    timeout: 60_000,
    stdio: 'pipe',
  }).trim();
  const page = (limit: number, asOf: string | null, startedAt: string | null, after: { createdAt: string; id: string } | null, actor = 'operator_demo', org = 'northline') => {
    const asOfArg = asOf === null ? 'null' : `${q(asOf)}::timestamptz`;
    const startedArg = startedAt === null ? 'null' : `${q(startedAt)}::timestamptz`;
    const afterTimestamp = after === null ? 'null' : `${q(after.createdAt)}::timestamptz`;
    const afterId = after === null ? 'null' : `${q(after.id)}::uuid`;
    return JSON.parse(sql(`set role service_role; select public.ambassadors_skincare_analytics_page(${q(org)},${q(actor)},${limit},${asOfArg},${startedArg},${afterTimestamp},${afterId});`));
  };
  return { database, temporary, env, sql, applyMigration, page };
}

describe.skipIf(!enabled)('bounded skincare analytics disposable SQL boundary', () => {
  it('keeps exact aggregates separate from bounded pages, binds the snapshot, and enforces privacy/ACLs', () => {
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
      end $$;`, 'postgres');
      fixture.sql(`
      create schema auth;
      create table auth.users(id uuid primary key, email text);
      create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users(id));`);

      for (const name of readdirSync(`${root}/supabase/migrations`).filter(file => file.endsWith('.sql')).sort()) fixture.applyMigration(name);

      fixture.sql(`insert into public.organizations(id,name) values
          ('northline','Skincare analytics fixture'),('other-org','Foreign analytics fixture');
        insert into public.customers(id,org_id,name,segment,size,budget_cents,consented,beauty) values
          ('maya','northline','Maya','loyal','M',20000,true,jsonb_build_object('routineInterests',jsonb_build_array('hydration'),'productPreferences',jsonb_build_array('fragrance-free'),'vipEarlyAccess',true,'source','fixture','updatedAt',${q(scenarioStartedAt)}::timestamptz)),
          ('jordan','northline','Jordan','new','L',20000,true,jsonb_build_object('routineInterests',jsonb_build_array('cleanse'),'productPreferences',jsonb_build_array('lightweight'),'vipEarlyAccess',false,'source','fixture','updatedAt',${q(scenarioStartedAt)}::timestamptz));
        insert into public.campaigns(id,org_id,title,message,status,launched_at) values
          ('dew-drop','northline','Dew Drop','Fixture launch','sent','2026-11-01T00:00:00Z'),
          ('dew-drop-later','northline','Dew Drop Later','Fixture later launch','sent','2026-11-02T00:00:00Z');
        insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale,beauty) values
          ('dew-lip-drop','northline','Everyday Lip Veil','Lip care','clear',array['lip-care'],1000,false,jsonb_build_object('routineStep','lip','benefits',jsonb_build_array('hydration'),'features',jsonb_build_array('fragrance-free'),'launch',jsonb_build_object('campaignId','dew-drop','earlyAccessAt','2026-11-01T00:00:00Z','publicReleaseAt','2026-11-02T00:00:00Z')));
        insert into ambassadors_skincare.scenario(org_id,campaign_id,started_at) values('northline','dew-drop',${q(scenarioStartedAt)}::timestamptz);`);

      fixture.sql(`with rows as (
          select i,
            ('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
            ('30000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as order_id,
            ('40000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as receipt_id,
            case when i <= 24 then 'maya' else 'jordan' end as customer_id
          from generate_series(1,25) i
        )
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at)
          select run_id,'northline',customer_id,'Simulated purchase: fixture '||i,'customer','completed','2026-11-03T12:00:00.123456Z'::timestamptz from rows;
        with rows as (
          select i,
            ('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
            ('30000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as order_id,
            case when i <= 24 then 'maya' else 'jordan' end as customer_id
          from generate_series(1,25) i
        )
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at)
          select order_id,'northline',customer_id,'dew-lip-drop',run_id,1,1000,1000,'simulated_completed',true,'analytics-order-'||i,'2026-11-03T12:00:00.123456Z'::timestamptz from rows;
        with rows as (
          select i,
            ('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
            ('30000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as order_id,
            ('40000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as receipt_id
          from generate_series(1,25) i
        )
        insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at)
          select receipt_id,'northline',run_id,order_id,'simulated_order',jsonb_build_object('id',receipt_id::text,'runId',run_id::text,'kind','simulated_order','completedAt','2026-11-03T12:00:00.123456Z','simulated',true,'totalCents',1000,'status','completed','productId','dew-lip-drop'),'2026-11-03T12:00:00.123456Z'::timestamptz from rows;
        with rows as (
          select ('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
                 ('40000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as receipt_id from generate_series(1,25) i
        ) update public.agent_runs r set receipt_id=rows.receipt_id from rows where r.id=rows.run_id;
        insert into public.recommendation_sets(org_id,campaign_id,customer_id,ranked_products,generated_at) values
          ('northline','dew-drop','maya',jsonb_build_array(jsonb_build_object('productId','dew-lip-drop')),'2026-11-03T10:00:00.000000Z'),
          ('northline','dew-drop-later','maya',jsonb_build_array(jsonb_build_object('productId','dew-lip-drop')),'2026-11-03T11:00:00.000000Z');`);

      fixture.sql(`with rows as (
          select ('80000000-0000-4000-8000-000000000001')::uuid as run_id,
                 ('70000000-0000-4000-8000-000000000001')::uuid as order_id,
                 ('60000000-0000-4000-8000-000000000001')::uuid as receipt_id
        )
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,receipt_id,created_at)
          select run_id,'northline','maya','Simulated purchase: seed history','customer','completed',receipt_id,'2026-10-31T12:00:00.123456Z'::timestamptz from rows;
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at)
          values('70000000-0000-4000-8000-000000000001','northline','maya','dew-lip-drop','80000000-0000-4000-8000-000000000001',1,1000,1000,'simulated_completed',true,'analytics-seed-order','2026-10-31T12:00:00.123456Z');
        insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at)
          values('60000000-0000-4000-8000-000000000001','northline','80000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001','simulated_order',jsonb_build_object('id','60000000-0000-4000-8000-000000000001','runId','80000000-0000-4000-8000-000000000001','kind','simulated_order','completedAt','2026-10-31T12:00:00.123456Z','simulated',true,'totalCents',1000,'status','completed','productId','dew-lip-drop'),'2026-10-31T12:00:00.123456Z');
        insert into ambassadors_local_recovery.cases(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,order_snapshot,delay_evidence,reported_by,current_offer_id,created_at,updated_at)
          select '90000000-0000-4000-8000-000000000001','northline','maya',o.id,a.id,o.run_id,
            jsonb_build_object('orderId',o.id,'receiptId',a.id,'runId',o.run_id,'productId',o.product_id,'productName',p.name,'totalCents',o.total_cents,'color',p.color,'purchasedAt',o.created_at),
            'Fixture recovery evidence','operator_demo','91000000-0000-4000-8000-000000000001','2026-11-03T12:01:00Z','2026-11-03T12:01:00Z'
            from public.orders o join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id join public.products p on p.id=o.product_id and p.org_id=o.org_id
           where o.id='30000000-0000-4000-8000-000000000001';
        insert into ambassadors_local_recovery.offers(id,org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,discount_percent,quantity,status,version,expires_at,proposed_by,approved_by,redemption_order_id,redemption_receipt_id,created_at,updated_at)
          values
          ('91000000-0000-4000-8000-000000000001','northline','90000000-0000-4000-8000-000000000001','maya','dew-lip-drop',ambassadors_local_recovery.product_json((select p from public.products p where p.id='dew-lip-drop')),1000,900,10,1,'redeemed',1,'2099-01-01T00:00:00Z','operator_demo','manager_demo','30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','2026-11-03T12:01:00Z','2026-11-03T12:01:00Z'),
          ('91000000-0000-4000-8000-000000000002','northline','90000000-0000-4000-8000-000000000001','maya','dew-lip-drop',ambassadors_local_recovery.product_json((select p from public.products p where p.id='dew-lip-drop')),1000,900,10,1,'redeemed',1,'2099-01-01T00:00:00Z','operator_demo','manager_demo','30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','2026-11-03T12:01:01Z','2026-11-03T12:01:01Z');
        insert into ambassadors_local_recovery.cases(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,order_snapshot,delay_evidence,reported_by,created_at,updated_at)
          select '90000000-0000-4000-8000-000000000002','northline','jordan',o.id,a.id,o.run_id,
            jsonb_build_object('orderId',o.id,'receiptId',a.id,'runId',o.run_id,'productId',o.product_id,'productName',p.name,'totalCents',o.total_cents,'color',p.color,'purchasedAt',o.created_at),
            'Fixture pending recovery evidence','operator_demo','2026-11-03T12:02:00Z','2026-11-03T12:02:00Z'
            from public.orders o join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id join public.products p on p.id=o.product_id and p.org_id=o.org_id
           where o.id='30000000-0000-4000-8000-000000000025';
        insert into ambassadors_local_recovery.offers(id,org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,discount_percent,quantity,status,version,expires_at,proposed_by,redemption_order_id,redemption_receipt_id,created_at,updated_at)
          values('91000000-0000-4000-8000-000000000003','northline','90000000-0000-4000-8000-000000000002','jordan','dew-lip-drop',ambassadors_local_recovery.product_json((select p from public.products p where p.id='dew-lip-drop')),1000,900,10,1,'proposed',1,'2099-01-01T00:00:00Z','operator_demo','30000000-0000-4000-8000-000000000025','40000000-0000-4000-8000-000000000025','2026-11-03T12:02:00Z','2026-11-03T12:02:00Z');
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at) values
          ('50000000-0000-4000-8000-000000000001','northline','maya','Simulated purchase: failed fixture','customer','failed','2026-11-03T12:00:00.123456Z'),
          ('50000000-0000-4000-8000-000000000002','northline','maya','Simulated purchase: missing receipt fixture','customer','completed','2026-11-03T12:00:00.123456Z'),
          ('50000000-0000-4000-8000-000000000003','northline','maya','Not a simulated purchase','brand_agent','completed','2026-11-03T12:00:00.123456Z');`);

      const before = fixture.sql("select (select count(*) from public.orders)::text||':'||(select count(*) from public.action_receipts)::text||':'||(select count(*) from public.agent_runs)::text;");
      const first = fixture.page(6, null, null, null);
      expect(first).toMatchObject({ receipts: { total: 25, limit: 6 }, totals: { completedOrders: 25, revenueCents: 25000, linkedOrders: 24, otherOrders: 1, recoveryOrders: 1, recoveryRevenueCents: 1000, seedHistoryOrders: 1, totalAttempts: 27, completedAttempts: 25 }, audience: { total: 2, vip: 1, returning: 0, new: 1, eligible: 2 } });
      expect(first.receipts.items).toHaveLength(6);
      expect(first.receipts.items.every((item: { completedAt: string }) => item.completedAt.includes('.123456'))).toBe(true);
      expect(first.receipts.items.find((item: { offer?: unknown }) => item.offer)?.offer).toMatchObject({ campaignId: 'dew-drop-later', generatedAt: '2026-11-03T11:00:00+00:00' });
      expect(JSON.stringify(first)).not.toMatch(/customer|contact|private|provider|authorizationToken|orderId/);

      const wide = fixture.page(20, null, null, null);
      expect(wide.receipts).toMatchObject({ total: 25, limit: 20 });
      expect(wide.receipts.items).toHaveLength(20);
      expect(wide.totals).toEqual(first.totals);
      expect(wide.days).toHaveLength(7);
      expect(wide.days.at(-1).date).toBe(first.asOf.slice(0, 10));

      const seen = new Set<string>();
      let page = first;
      while (true) {
        for (const item of page.receipts.items) seen.add(item.id);
        if (!page.receipts.nextCursor) break;
        page = fixture.page(6, first.asOf, first.scenarioStartedAt, page.receipts.nextCursor);
      }
      expect(seen.size).toBe(25);
      expect(fixture.sql("select (select count(*) from public.orders)::text||':'||(select count(*) from public.action_receipts)::text||':'||(select count(*) from public.agent_runs)::text;")).toBe(before);

      fixture.sql(`insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at) values('50000000-0000-4000-8000-000000000004','northline','maya','Simulated purchase: after anchor','customer','completed','2099-01-01T00:00:00Z');
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at) values('30000000-0000-4000-8000-000000000026','northline','maya','dew-lip-drop','50000000-0000-4000-8000-000000000004',1,1000,1000,'simulated_completed',true,'analytics-after-anchor','2099-01-01T00:00:00Z');
        insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at) values('40000000-0000-4000-8000-000000000026','northline','50000000-0000-4000-8000-000000000004','30000000-0000-4000-8000-000000000026','simulated_order',jsonb_build_object('id','40000000-0000-4000-8000-000000000026','runId','50000000-0000-4000-8000-000000000004','kind','simulated_order','completedAt','2099-01-01T00:00:00Z','simulated',true,'totalCents',1000,'status','completed','productId','dew-lip-drop'),'2099-01-01T00:00:00Z');
        update public.agent_runs set receipt_id='40000000-0000-4000-8000-000000000026' where id='50000000-0000-4000-8000-000000000004';`);
      const afterAnchor = fixture.page(6, first.asOf, first.scenarioStartedAt, first.receipts.nextCursor);
      expect(afterAnchor.receipts.total).toBe(25);
      expect(afterAnchor.receipts.items.map((item: { id: string }) => item.id)).not.toContain('40000000-0000-4000-8000-000000000026');

      fixture.sql(`delete from public.action_receipts where id=${q(first.receipts.nextCursor.id)}::uuid;`);
      const deletedAnchor = fixture.page(6, first.asOf, first.scenarioStartedAt, first.receipts.nextCursor);
      expect(deletedAnchor.receipts.total).toBe(24);

      fixture.sql(`begin;
        alter table public.action_receipts disable trigger ambassadors_enqueue_purchase_workflows;
        with rows as (
          select i,
            ('21000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
            ('31000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as order_id,
            ('41000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as receipt_id
          from generate_series(1,1000) i
        )
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at)
          select run_id,'northline','jordan','Simulated purchase: large bounded fixture '||i,'customer','completed','2026-11-02T12:00:00.123456Z'::timestamptz from rows;
        with rows as (
          select i,
            ('21000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
            ('31000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as order_id
          from generate_series(1,1000) i
        )
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at)
          select order_id,'northline','jordan','dew-lip-drop',run_id,1,1000,1000,'simulated_completed',true,'analytics-large-order-'||i,'2026-11-02T12:00:00.123456Z'::timestamptz from rows;
        with rows as (
          select i,
            ('21000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
            ('31000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as order_id,
            ('41000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as receipt_id
          from generate_series(1,1000) i
        )
        insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at)
          select receipt_id,'northline',run_id,order_id,'simulated_order',jsonb_build_object('id',receipt_id::text,'runId',run_id::text,'kind','simulated_order','completedAt','2026-11-02T12:00:00.123456Z','simulated',true,'totalCents',1000,'status','completed','productId','dew-lip-drop'),'2026-11-02T12:00:00.123456Z'::timestamptz from rows;
        with rows as (
          select ('21000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as run_id,
                 ('41000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid as receipt_id from generate_series(1,1000) i
        ) update public.agent_runs r set receipt_id=rows.receipt_id from rows where r.id=rows.run_id;
        alter table public.action_receipts enable trigger ambassadors_enqueue_purchase_workflows;
      commit;`);
      const large = fixture.page(20, null, null, null);
      expect(large.receipts).toMatchObject({ total: 1024, limit: 20 });
      expect(large.receipts.items).toHaveLength(20);
      expect(large.totals.completedOrders).toBe(1024);
      expect(large.totals.revenueCents).toBe(1_024_000);
      expect(JSON.stringify(large).length).toBeLessThan(20_000);

      expect(() => fixture.page(6, null, null, null, 'customer_demo')).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.page(6, null, null, null, 'operator_demo', 'other-org')).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.sql("set role anon; select public.ambassadors_skincare_analytics_page('northline','operator_demo',6,null,null,null,null);" )).toThrow(/permission denied/);
      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_skincare_analytics_page(text,text,integer,timestamptz,timestamptz,timestamptz,uuid)','execute')=false and has_function_privilege('authenticated','public.ambassadors_skincare_analytics_page(text,text,integer,timestamptz,timestamptz,timestamptz,uuid)','execute')=false and has_function_privilege('service_role','public.ambassadors_skincare_analytics_page(text,text,integer,timestamptz,timestamptz,timestamptz,uuid)','execute');")).toBe('t');
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
