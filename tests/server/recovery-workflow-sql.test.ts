import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_RECOVERY_WORKFLOW_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;
const caseId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const foreignCaseId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const runId = '11111111-1111-4111-8111-111111111111';
const foreignRunId = '22222222-2222-4222-8222-222222222222';
const orderId = '33333333-3333-4333-8333-333333333333';
const foreignOrderId = '44444444-4444-4444-8444-444444444444';
const receiptId = '55555555-5555-4555-8555-555555555555';
const foreignReceiptId = '66666666-6666-4666-8666-666666666666';
const currentOfferId = '77777777-7777-4777-8777-777777777777';
const specialOfferId = '10000000-0000-4000-8000-000000000001';
const specialJobId = '20000000-0000-4000-8000-000000000001';
const foreignOfferId = '30000000-0000-4000-8000-000000000001';
const foreignJobId = '40000000-0000-4000-8000-000000000001';
const pageTimestamp = '2026-01-01T00:00:00.123456Z';

function disposableDatabase() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-recovery-workflow-`);
  const database = `ambassadors_recovery_workflow_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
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
    timeout: 30_000,
    stdio: 'pipe',
  }).trim();
  const migration = (name: string) => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8');
  const applyMigration = (name: string) => execFileSync('psql', ['-1', '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', database, '-f', `${root}/supabase/migrations/${name}`], {
    env,
    encoding: 'utf8',
    timeout: 30_000,
    stdio: 'pipe',
  }).trim();
  const sql = (input: string, databaseName = database) => run(databaseName, input);
  const page = (state: 'all' | 'attention', limit: number, after: { createdAt: string; id: string } | null) => {
    const timestamp = after === null ? 'null' : `${q(after.createdAt)}::timestamptz`;
    const id = after === null ? 'null' : `${q(after.id)}::uuid`;
    return JSON.parse(sql(`set role service_role;select public.ambassadors_local_recovery_workflow_page('northline','operator_demo',${q(caseId)},${q(state)},${limit},${timestamp},${id});`));
  };
  const events = (requestedCaseId: string, requestedJobId: string, limit: number, after: { createdAt: string; id: string } | null) => {
    const timestamp = after === null ? 'null' : `${q(after.createdAt)}::timestamptz`;
    const id = after === null ? 'null' : `${q(after.id)}::uuid`;
    return JSON.parse(sql(`set role service_role;select public.ambassadors_local_recovery_workflow_job_events_page('northline','operator_demo',${q(requestedCaseId)},${q(requestedJobId)},${limit},${timestamp},${id});`));
  };
  return { database, temporary, migration, applyMigration, sql, page, events };
}

describe.skipIf(!enabled)('source-backed recovery workflow disposable SQL boundary', () => {
  it('installs the managed migration, keeps pages bounded and exact, and denies foreign reads', () => {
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
      create schema auth;
      create table auth.users(id uuid primary key, email text);
      create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users(id));`);

      for (const name of readdirSync(`${root}/supabase/migrations`).filter(file => file.endsWith('.sql')).sort()) {
        fixture.applyMigration(name);
      }

      fixture.sql(`insert into public.organizations(id,name) values('northline','Recovery workflow fixture');
        insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values
          ('maya','northline','Maya','loyal','M',20000,true),('jordan','northline','Jordan','new','L',20000,true);
        insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values
          ('fixture-original','northline','Original shirt','shirt','cream',array['fixture'],6800,false),
          ('fixture-replacement','northline','Replacement shirt','shirt','cream',array['fixture'],5000,false);
        insert into public.inventory(id,org_id,product_id,location_id,qty) values('fixture-stock','northline','fixture-replacement','ONLINE',4);
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at) values
          (${q(runId)}::uuid,'northline','maya','Shipment recovery fixture','brand_agent','completed',${q(pageTimestamp)}::timestamptz),
          (${q(foreignRunId)}::uuid,'northline','jordan','Shipment recovery foreign fixture','brand_agent','completed',${q(pageTimestamp)}::timestamptz);
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at) values
          (${q(orderId)}::uuid,'northline','maya','fixture-original',${q(runId)}::uuid,1,6800,6800,'simulated_completed',true,'recovery-page-order',${q(pageTimestamp)}::timestamptz),
          (${q(foreignOrderId)}::uuid,'northline','jordan','fixture-original',${q(foreignRunId)}::uuid,1,6800,6800,'simulated_completed',true,'recovery-page-foreign-order',${q(pageTimestamp)}::timestamptz);
        insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at) values
          (${q(receiptId)}::uuid,'northline',${q(runId)}::uuid,${q(orderId)}::uuid,'simulated_order',jsonb_build_object('id',${q(receiptId)}::uuid,'runId',${q(runId)}::uuid,'orderId',${q(orderId)}::uuid,'productId','fixture-original','totalCents',6800),${q(pageTimestamp)}::timestamptz),
          (${q(foreignReceiptId)}::uuid,'northline',${q(foreignRunId)}::uuid,${q(foreignOrderId)}::uuid,'simulated_order',jsonb_build_object('id',${q(foreignReceiptId)}::uuid,'runId',${q(foreignRunId)}::uuid,'orderId',${q(foreignOrderId)}::uuid,'productId','fixture-original','totalCents',6800),${q(pageTimestamp)}::timestamptz);`);

      fixture.sql(`insert into ambassadors_local_recovery.cases(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,order_snapshot,delay_evidence,reported_by,version,created_at,updated_at)
        select ${q(caseId)}::uuid,'northline','maya',o.id,${q(receiptId)}::uuid,${q(runId)}::uuid,
          jsonb_build_object('orderId',o.id,'receiptId',${q(receiptId)}::uuid,'runId',o.run_id,'productId',o.product_id,'productName',p.name,'totalCents',o.total_cents,'color',p.color,'purchasedAt',o.created_at),
          'The carrier status and customer report were checked.','operator_demo',1,${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz
          from public.orders o join public.products p on p.id=o.product_id where o.id=${q(orderId)}::uuid;
        insert into ambassadors_local_recovery.cases(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,order_snapshot,delay_evidence,reported_by,version,created_at,updated_at)
        select ${q(foreignCaseId)}::uuid,'northline','jordan',o.id,${q(foreignReceiptId)}::uuid,${q(foreignRunId)}::uuid,
          jsonb_build_object('orderId',o.id,'receiptId',${q(foreignReceiptId)}::uuid,'runId',o.run_id,'productId',o.product_id,'productName',p.name,'totalCents',o.total_cents,'color',p.color,'purchasedAt',o.created_at),
          'The foreign carrier evidence was checked.','operator_demo',1,${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz
          from public.orders o join public.products p on p.id=o.product_id where o.id=${q(foreignOrderId)}::uuid;`);

      fixture.sql(`insert into ambassadors_local_recovery.offers(id,org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,discount_percent,quantity,status,version,expires_at,proposed_by,approved_by,created_at,updated_at)
        values (${q(currentOfferId)}::uuid,'northline',${q(caseId)}::uuid,'maya','fixture-replacement',ambassadors_local_recovery.product_json((select p from public.products p where p.id='fixture-replacement')),5000,4500,10,1,'approved',1,'2099-01-01T00:00:00Z','operator_demo','manager_demo',${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz),
          (${q(foreignOfferId)}::uuid,'northline',${q(foreignCaseId)}::uuid,'jordan','fixture-replacement',ambassadors_local_recovery.product_json((select p from public.products p where p.id='fixture-replacement')),5000,4500,10,1,'proposed',1,'2099-01-01T00:00:00Z','operator_demo',null,${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz);
        update ambassadors_local_recovery.cases set current_offer_id=${q(currentOfferId)}::uuid where id=${q(caseId)}::uuid;`);

      fixture.sql(`do $$
        declare i integer; offer_id uuid; job_id uuid; begin
          for i in 1..52 loop
            offer_id:=('10000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
            job_id:=('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid;
            insert into ambassadors_local_recovery.offers(id,org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,discount_percent,quantity,status,version,expires_at,proposed_by,created_at,updated_at)
              values(offer_id,'northline',${q(caseId)}::uuid,'maya','fixture-replacement',ambassadors_local_recovery.product_json((select p from public.products p where p.id='fixture-replacement')),5000,4500,10,1,'proposed',1,'2099-01-01T00:00:00Z','operator_demo',${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz);
            insert into ambassadors_local_workflow_jobs.jobs(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,version,attempt,source_offer_id,source_offer_version,reason_code,reason,created_at,updated_at)
              values(job_id,'northline','maya',${q(orderId)}::uuid,${q(receiptId)}::uuid,${q(runId)}::uuid,'shipment_recovery_offer',1,case when i=1 then 'failed' when i=2 then 'needs_attention' else 'accepted' end,'done',1,0,offer_id,1,case when i=1 then 'DELIVERY_FAILED' when i=2 then 'DELIVERY_ATTENTION' end,case when i<=2 then 'Fixture attention state.' end,${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz);
          end loop;
          insert into ambassadors_local_recovery.offers(id,org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,discount_percent,quantity,status,version,expires_at,proposed_by,created_at,updated_at)
            values(${q(foreignOfferId)}::uuid,'northline',${q(foreignCaseId)}::uuid,'jordan','fixture-replacement',ambassadors_local_recovery.product_json((select p from public.products p where p.id='fixture-replacement')),5000,4500,10,1,'proposed',1,'2099-01-01T00:00:00Z','operator_demo',${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz)
            on conflict (id) do nothing;
          insert into ambassadors_local_workflow_jobs.jobs(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,version,attempt,source_offer_id,source_offer_version,created_at,updated_at)
            values(${q(foreignJobId)}::uuid,'northline','jordan',${q(foreignOrderId)}::uuid,${q(foreignReceiptId)}::uuid,${q(foreignRunId)}::uuid,'shipment_recovery_offer',1,'accepted','done',1,0,${q(foreignOfferId)}::uuid,1,${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz)
            on conflict (id) do nothing;
        end
      $$;
      update ambassadors_local_workflow_jobs.jobs set created_at=${q(pageTimestamp)}::timestamptz,updated_at=${q(pageTimestamp)}::timestamptz
        where source_case_id=${q(caseId)}::uuid or source_offer_id in (select id from ambassadors_local_recovery.offers where case_id=${q(caseId)}::uuid);`);

      fixture.sql(`insert into ambassadors_local_workflow_jobs.events(id,job_id,type,step,summary,created_at)
        select ('50000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,${q(specialJobId)}::uuid,
          case when i=1 then 'queued' when i=52 then 'accepted' else 'checkpoint' end,'done','Fixture event '||i,(${q(pageTimestamp)}::timestamptz + ((i-1)::text||' microseconds')::interval)
          from generate_series(1,52) i;
        insert into ambassadors_local_workflow_jobs.recovery_deliveries(id,job_id,org_id,customer_id,offer_id,offer_version,contact_id,contact_revision,contact_purpose,bot_digest,chat_hash,reservation_owner,reservation_fence,idempotency_key,fingerprint,status,message_id,provider_status,error_code,created_at,updated_at)
          values('60000000-0000-4000-8000-000000000001'::uuid,${q(specialJobId)}::uuid,'northline','maya',${q(specialOfferId)}::uuid,1,'70000000-0000-4000-8000-000000000001'::uuid,3,'transactional_and_proactive',repeat('a',64),repeat('b',64),'80000000-0000-4000-8000-000000000001'::uuid,7,'fixture-delivery-key',repeat('c',64),'unknown',null,'provider-unknown','TELEGRAM_PROVIDER_UNKNOWN',${q(pageTimestamp)}::timestamptz,${q(pageTimestamp)}::timestamptz);`);

      const first = fixture.page('all', 2, null);
      expect(first).toMatchObject({ currentOrderStatus: 'simulated_completed', jobs: { total: 53, limit: 2 }, attentionCount: 2 });
      expect(first.jobs.items).toHaveLength(2);
      expect(new Set(first.jobs.items.map((item: { job: { id: string } }) => item.job.id)).size).toBe(2);
      expect(first.jobs.nextCursor?.createdAt).toMatch(/\.123456(?:Z|\+00:00)$/);
      expect(JSON.stringify(first)).not.toMatch(/chat_hash|chatHash|bot_digest|botDigest|fingerprint|leaseOwner|checkpoint/);
      const second = fixture.page('all', 2, first.jobs.nextCursor);
      expect(second.jobs.total).toBe(53);
      expect(second.jobs.items).toHaveLength(2);
      expect(second.jobs.items.map((item: { job: { id: string } }) => item.job.id)).not.toEqual(expect.arrayContaining(first.jobs.items.map((item: { job: { id: string } }) => item.job.id)));

      const attention = fixture.page('attention', 50, null);
      expect(attention).toMatchObject({ jobs: { total: 2, limit: 50 }, attentionCount: 2 });
      expect(attention.jobs.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ job: expect.objectContaining({ id: specialJobId, state: 'failed' }), delivery: expect.objectContaining({ kind: 'recovery_delivery', status: 'unknown', providerStatus: 'provider-unknown' }) }),
      ]));

      const firstEvents = fixture.events(caseId, specialJobId, 2, null);
      expect(firstEvents.events).toMatchObject({ total: 52, limit: 2 });
      expect(firstEvents.events.items).toHaveLength(2);
      expect(firstEvents.events.nextCursor?.createdAt).toMatch(/\.123457(?:Z|\+00:00)$/);
      const secondEvents = fixture.events(caseId, specialJobId, 2, firstEvents.events.nextCursor);
      expect(secondEvents.events.items).toHaveLength(2);
      expect(secondEvents.events.items.map((item: { id: string }) => item.id)).not.toEqual(expect.arrayContaining(firstEvents.events.items.map((item: { id: string }) => item.id)));

      expect(() => fixture.events(caseId, foreignJobId, 20, null)).toThrow(/NOT_FOUND/);
      expect(() => fixture.events(foreignCaseId, specialJobId, 20, null)).toThrow(/NOT_FOUND/);

      try {
        fixture.sql(`update ambassadors_local_recovery.cases
          set current_offer_id=${q(foreignOfferId)}::uuid where id=${q(caseId)}::uuid;`);
        expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
      } finally {
        fixture.sql(`update ambassadors_local_recovery.cases
          set current_offer_id=${q(currentOfferId)}::uuid where id=${q(caseId)}::uuid;`);
      }
      try {
        fixture.sql(`update ambassadors_local_recovery.offers set customer_id='jordan' where id=${q(currentOfferId)}::uuid;`);
        expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
      } finally {
        fixture.sql(`update ambassadors_local_recovery.offers set customer_id='maya' where id=${q(currentOfferId)}::uuid;`);
      }

      const corruptJobBindings = [
        ['customer_id', `'jordan'`],
        ['order_id', `${q(foreignOrderId)}::uuid`],
        ['source_receipt_id', `${q(foreignReceiptId)}::uuid`],
        ['source_run_id', `${q(foreignRunId)}::uuid`],
      ] as const;
      for (const [column, value] of corruptJobBindings) {
        try {
          fixture.sql(`update ambassadors_local_workflow_jobs.jobs set ${column}=${value} where id=${q(specialJobId)}::uuid;`);
          expect(fixture.page('all', 50, null).jobs.total).toBe(52);
          expect(() => fixture.events(caseId, specialJobId, 20, null)).toThrow(/NOT_FOUND/);
        } finally {
          const original = column === 'customer_id' ? `'maya'` : column === 'order_id' ? `${q(orderId)}::uuid` : column === 'source_receipt_id' ? `${q(receiptId)}::uuid` : `${q(runId)}::uuid`;
          fixture.sql(`update ambassadors_local_workflow_jobs.jobs set ${column}=${original} where id=${q(specialJobId)}::uuid;`);
        }
      }

      try {
        fixture.sql(`update ambassadors_local_workflow_jobs.recovery_deliveries set customer_id='jordan' where job_id=${q(specialJobId)}::uuid;`);
        const item = fixture.page('attention', 50, null).jobs.items.find((candidate: { job: { id: string } }) => candidate.job.id === specialJobId);
        expect(item?.delivery).toBeNull();
      } finally {
        fixture.sql(`update ambassadors_local_workflow_jobs.recovery_deliveries set customer_id='maya' where job_id=${q(specialJobId)}::uuid;`);
      }
      try {
        fixture.sql(`update ambassadors_local_workflow_jobs.recovery_deliveries set offer_id=${q(foreignOfferId)}::uuid where job_id=${q(specialJobId)}::uuid;`);
        const item = fixture.page('attention', 50, null).jobs.items.find((candidate: { job: { id: string } }) => candidate.job.id === specialJobId);
        expect(item?.delivery).toBeNull();
      } finally {
        fixture.sql(`update ambassadors_local_workflow_jobs.recovery_deliveries set offer_id=${q(specialOfferId)}::uuid where job_id=${q(specialJobId)}::uuid;`);
      }

      fixture.sql("insert into public.organizations(id,name) values('other-org','Recovery workflow corruption fixture') on conflict (id) do nothing;");
      try {
        try {
          fixture.sql(`update public.action_receipts set org_id='other-org' where id=${q(receiptId)}::uuid;`);
          expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
        } finally {
          fixture.sql(`update public.action_receipts set org_id='northline' where id=${q(receiptId)}::uuid;`);
        }
        try {
          fixture.sql(`update public.action_receipts set org_id='other-org' where id=${q(foreignReceiptId)}::uuid;
            update public.action_receipts set order_id=${q(foreignOrderId)}::uuid where id=${q(receiptId)}::uuid;`);
          expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
        } finally {
          fixture.sql(`update public.action_receipts set order_id=${q(orderId)}::uuid where id=${q(receiptId)}::uuid;
            update public.action_receipts set org_id='northline' where id=${q(foreignReceiptId)}::uuid;`);
        }
        try {
          fixture.sql(`update public.action_receipts set org_id='other-org' where id=${q(foreignReceiptId)}::uuid;
            update public.action_receipts set run_id=${q(foreignRunId)}::uuid where id=${q(receiptId)}::uuid;`);
          expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
        } finally {
          fixture.sql(`update public.action_receipts set run_id=${q(runId)}::uuid where id=${q(receiptId)}::uuid;
            update public.action_receipts set org_id='northline' where id=${q(foreignReceiptId)}::uuid;`);
        }
        try {
          fixture.sql(`update public.agent_runs set org_id='other-org' where id=${q(runId)}::uuid;`);
          expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
        } finally {
          fixture.sql(`update public.agent_runs set org_id='northline' where id=${q(runId)}::uuid;`);
        }
        try {
          fixture.sql(`update public.agent_runs set customer_id='jordan' where id=${q(runId)}::uuid;`);
          expect(() => fixture.page('all', 20, null)).toThrow(/NOT_FOUND/);
        } finally {
          fixture.sql(`update public.agent_runs set customer_id='maya' where id=${q(runId)}::uuid;`);
        }
      } finally {
        fixture.sql("delete from public.organizations where id='other-org';");
      }

      expect(() => fixture.sql(`set role service_role;select public.ambassadors_local_recovery_workflow_page('northline','maya',${q(caseId)},'all',20,null,null);`)).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.sql(`set role service_role;select public.ambassadors_local_recovery_workflow_page('other-org','operator_demo',${q(caseId)},'all',20,null,null);`)).toThrow(/UNAUTHORIZED/);
      expect(() => fixture.sql(`set role service_role;select public.ambassadors_local_recovery_workflow_page('northline','operator_demo','99999999-9999-4999-8999-999999999999','all',20,null,null);`)).toThrow(/NOT_FOUND/);
      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_local_recovery_workflow_page(text,text,uuid,text,integer,timestamptz,uuid)','execute') is false and has_function_privilege('service_role','public.ambassadors_local_recovery_workflow_page(text,text,uuid,text,integer,timestamptz,uuid)','execute');")).toBe('t');
      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_local_recovery_workflow_job_events_page(text,text,uuid,uuid,integer,timestamptz,uuid)','execute') is false and has_function_privilege('service_role','public.ambassadors_local_recovery_workflow_job_events_page(text,text,uuid,uuid,integer,timestamptz,uuid)','execute');")).toBe('t');
      expect(fixture.sql("select count(*)=4 from pg_indexes where indexname in ('idx_recovery_workflow_events_job_created','idx_recovery_workflow_jobs_delay_case_created','idx_recovery_workflow_jobs_offer_created','idx_recovery_workflow_offers_case');")).toBe('t');
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 240_000);
});
