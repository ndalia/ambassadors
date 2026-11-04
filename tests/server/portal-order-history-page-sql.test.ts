import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const enabled = process.env.AMBASSADORS_PORTAL_ORDER_HISTORY_PAGE_SQL === 'true';
const q = (value: unknown) => `'${String(value).replaceAll("'", "''")}'`;

function disposableDatabase() {
  const temporary = mkdtempSync(`${tmpdir()}/ambassadors-order-history-page-`);
  const database = `ambassadors_order_history_page_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, NODE_ENV: 'test', PGHOST: '127.0.0.1', PGPORT: '54329', PGUSER: userInfo().username, PGDATABASE: database,
    PGCONNECT_TIMEOUT: '3', PGGSSENCMODE: 'disable', PGTZ: 'UTC', PGPASSFILE: `${temporary}/empty`, PGSERVICEFILE: `${temporary}/empty` };
  const run = (databaseName: string, input: string) => execFileSync('psql', ['-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-d', databaseName], {
    input, env: { ...env, PGDATABASE: databaseName }, encoding: 'utf8', timeout: 30_000, stdio: 'pipe',
  }).trim();
  const migration = (name: string) => readFileSync(`${root}/supabase/migrations/${name}`, 'utf8');
  const local = (name: string) => readFileSync(`${root}/scripts/${name}`, 'utf8').replaceAll("'ambassadors_demo_20261028'", q(database));
  const hostedOutcome = () => {
    const source = migration('20261101212418_invited_pilot_runtime.sql');
    const start = source.lastIndexOf('create or replace function public.ambassadors_local_portal_order_outcome');
    const end = source.indexOf('create or replace function public.ambassadors_local_portal_order_history', start);
    if (start < 0 || end < 0) throw new Error('Hosted portal outcome migration section is missing.');
    return source.slice(start, end);
  };
  const sql = (input: string, databaseName = database) => run(databaseName, input);
  const pageFor = (customer: string, afterTimestamp: string | null, afterId: string | null, limit = 2) => {
    const timestamp = afterTimestamp === null ? 'null' : `${q(afterTimestamp)}::timestamptz`;
    const id = afterId === null ? 'null' : `${q(afterId)}::uuid`;
    return JSON.parse(sql(`set role service_role;select public.ambassadors_local_portal_order_history_page('northline',${q(customer)},${limit},${timestamp},${id});`));
  };
  const page = (afterTimestamp: string | null, afterId: string | null, limit = 2) => pageFor('maya', afterTimestamp, afterId, limit);
  return { database, temporary, sql, migration, local, hostedOutcome, page, pageFor };
}

function outcomeFunctionSource(source: string): string {
  const start = source.indexOf('create or replace function public.ambassadors_local_portal_order_outcome');
  if (start < 0) throw new Error('Portal outcome function is missing.');
  const close = source.indexOf('create or replace function public.ambassadors_local_portal_order_close', start);
  const revoke = source.indexOf('\nrevoke all on function public.ambassadors_local_portal_order_outcome', start);
  const end = [close, revoke].filter(index => index >= 0).sort((left, right) => left - right)[0] ?? source.length;
  return source.slice(start, end);
}

function normalizeLocalConsentGates(source: string): string {
  const closureGate = "where org_id=p_org and id=p_customer and consented";
  const customerGate = "if s->'customer'='null'::jsonb or s#>'{customer,consented}' is distinct from 'true'::jsonb then raise exception 'UNAUTHORIZED';end if;";
  if (!source.includes(closureGate) || !source.includes(customerGate)) throw new Error('Expected local-only consent gates are missing.');
  return source.replace(closureGate, "where org_id=p_org and id=p_customer").replace(customerGate, "if s->'customer'='null'::jsonb then raise exception 'UNAUTHORIZED';end if;");
}

it('keeps the local portal outcome override in parity with the managed timestamp fix', () => {
  const local = outcomeFunctionSource(readFileSync(`${root}/scripts/local-portal-order-outcomes.sql`, 'utf8'));
  const managed = outcomeFunctionSource(readFileSync(`${root}/supabase/migrations/20261104181324_portal_order_outcome_timestamp_equivalence.sql`, 'utf8'));
  expect(normalizeLocalConsentGates(local)).toBe(managed);
});

describe.skipIf(!enabled)('customer order history page disposable SQL boundary', () => {
  it('keeps exact keyset ties, ownership and proof projection across page changes', () => {
    const fixture = disposableDatabase();
    let created = false;
    try {
      expect(fixture.sql("select current_database()='postgres' and inet_server_addr()='127.0.0.1'::inet and inet_server_port()=54329;", 'postgres')).toBe('t');
      expect(fixture.sql(`select 1 from pg_database where datname=${q(fixture.database)};`, 'postgres')).toBe('');
      fixture.sql(`create database ${fixture.database};`, 'postgres'); created = true;
      fixture.sql(`do $$ begin
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
      end $$;
      ${fixture.migration('0001_initial.sql')}
      ${fixture.migration('20261026180027_persisted_commerce.sql')}
      ${fixture.migration('20261104011223_bounded_staff_read_indexes.sql')}`);
      fixture.sql(fixture.local('local-portal-order-outcomes.sql'));
      fixture.sql(fixture.local('local-portal-order-history.sql'));
      // Hosted account history remains readable after recommendation/profile consent is withdrawn.
      fixture.sql(fixture.hostedOutcome());
      // The additive upgrade must repair the managed function after the historical definition.
      fixture.sql(fixture.migration('20261104181324_portal_order_outcome_timestamp_equivalence.sql'));
      fixture.sql(fixture.migration('20261103200610_portal_order_history_page.sql'));
      fixture.sql(`insert into public.organizations(id,name) values('northline','Order history fixture');
        insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values
          ('maya','northline','Maya','loyal','M',20000,true),('jordan','northline','Jordan','new','L',20000,true),
          ('skew','northline','Skew fixture','new','M',20000,true);
        insert into public.products(id,org_id,name,category,color,price_cents,is_sale) values('fixture-sku','northline','Fixture label','shirt','black',6800,false);
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at) values
          ('11111111-1111-4111-8111-111111111111','northline','maya','Fixture one','customer','needs_human','2026-11-03T00:00:00.123456Z'),
          ('22222222-2222-4222-8222-222222222222','northline','maya','Fixture two','customer','needs_human','2026-11-03T00:00:00.123456Z'),
          ('33333333-3333-4333-8333-333333333333','northline','maya','Fixture three','customer','needs_human','2026-11-03T00:00:00.123456Z');
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at) values
          ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','northline','maya','fixture-sku','11111111-1111-4111-8111-111111111111',1,6800,6800,'needs_human',true,'page-key-1','2026-11-03T00:00:00.123456Z'),
          ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','northline','maya','fixture-sku','22222222-2222-4222-8222-222222222222',1,6800,6800,'needs_human',true,'page-key-2','2026-11-03T00:00:00.123456Z'),
          ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','northline','maya','fixture-sku','33333333-3333-4333-8333-333333333333',1,6800,6800,'needs_human',true,'page-key-3','2026-11-03T00:00:00.123456Z');
        insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json) values
          ('northline','order_attempt','page-key-1',repeat('a',64),jsonb_build_object('orderId','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','run',jsonb_build_object('id','11111111-1111-4111-8111-111111111111','customerId','maya','state','needs_human'),'humanCase',jsonb_build_object('runId','11111111-1111-4111-8111-111111111111','customerId','maya','productId','fixture-sku'))),
          ('northline','order_attempt','page-key-2',repeat('b',64),jsonb_build_object('orderId','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','run',jsonb_build_object('id','22222222-2222-4222-8222-222222222222','customerId','maya','state','needs_human'),'humanCase',jsonb_build_object('runId','22222222-2222-4222-8222-222222222222','customerId','maya','productId','fixture-sku'))),
          ('northline','order_attempt','page-key-3',repeat('c',64),jsonb_build_object('orderId','cccccccc-cccc-4ccc-8ccc-cccccccccccc','run',jsonb_build_object('id','33333333-3333-4333-8333-333333333333','customerId','maya','state','needs_human'),'humanCase',jsonb_build_object('runId','33333333-3333-4333-8333-333333333333','customerId','maya','productId','fixture-sku')));`);

      // Canonical receipt creation and the saved command response are separate durable writes.
      // Both legitimate 38 ms and 65 ms earlier timestamps must remain readable, while the
      // canonical action_receipts DTO is still the only receipt returned to the customer.
      fixture.sql(`do $$
        declare i integer;v_run uuid;v_order uuid;v_key text;v_skew integer;v_requested timestamptz;v_receipt jsonb;v_response jsonb;
        begin
          for i in 1..2 loop
            v_run:=case when i=1 then '55555555-5555-4555-8555-555555555555'::uuid else '77777777-7777-4777-8777-777777777777'::uuid end;
            v_order:=case when i=1 then '66666666-6666-4666-8666-666666666666'::uuid else '88888888-8888-4888-8888-888888888888'::uuid end;
            v_key:='page-skew-'||case when i=1 then '38' else '65' end;
            v_skew:=case when i=1 then 38 else 65 end;
            v_requested:=clock_timestamp()-interval '1 second';
            insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at)
              values(v_run,'northline','skew','Fixture skew order','customer','completed',v_requested);
            insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,fulfillment_location,created_at)
              values(v_order,'northline','skew','fixture-sku',v_run,1,6800,6800,'simulated_completed',true,v_key,'ONLINE',v_requested);
            v_receipt:=public.ambassadors_create_action_receipt('northline',v_run,v_order,'simulated_order',6800,'completed','fixture-sku');
            v_response:=jsonb_build_object('orderId',v_order,'run',jsonb_build_object('id',v_run,'customerId','skew','state','completed','receiptId',v_receipt->'id'),'receipt',v_receipt);
            v_response:=jsonb_set(v_response,'{receipt,completedAt}',to_jsonb((v_receipt->>'completedAt')::timestamptz-(interval '1 millisecond'*v_skew)));
            insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json)
              values('northline','order_attempt',v_key,repeat('s',64),v_response);
          end loop;
        end $$;`);
      const skewPage = fixture.pageFor('skew', null, null, 2);
      expect(skewPage).toMatchObject({ customerId: 'skew', total: 2, limit: 2, hasMore: false });
      expect(skewPage.orders).toHaveLength(2);
      const canonicalSkewReceipts = JSON.parse(fixture.sql("select jsonb_agg(dto order by id) from public.action_receipts where org_id='northline' and order_id in ('66666666-6666-4666-8666-666666666666','88888888-8888-4888-8888-888888888888');"));
      expect(skewPage.orders.map((item: { receipt: { id: string } }) => item.receipt.id).sort()).toEqual(canonicalSkewReceipts.map((item: { id: string }) => item.id).sort());
      const savedSkewResponse = fixture.sql("select response_json::text from public.mutation_receipts where org_id='northline' and action='order_attempt' and idempotency_key='page-skew-38';");
      expect(savedSkewResponse).toContain('completedAt');
      fixture.sql("update public.mutation_receipts set response_json=jsonb_set(response_json,'{receipt,completedAt}',to_jsonb(((select dto->>'completedAt' from public.action_receipts where order_id='66666666-6666-4666-8666-666666666666')::timestamptz+interval '1 millisecond'))) where org_id='northline' and action='order_attempt' and idempotency_key='page-skew-38';");
      expect(() => fixture.pageFor('skew', null, null, 2)).toThrow(/INTERNAL_ERROR/);
      fixture.sql("update public.mutation_receipts set response_json=jsonb_set(response_json,'{receipt,completedAt}',to_jsonb('not-rfc3339'::text)) where org_id='northline' and action='order_attempt' and idempotency_key='page-skew-38';");
      expect(() => fixture.pageFor('skew', null, null, 2)).toThrow(/INTERNAL_ERROR/);
      fixture.sql("update public.mutation_receipts set response_json=jsonb_set(response_json,'{receipt,id}',to_jsonb('99999999-9999-4999-8999-999999999999'::text)) where org_id='northline' and action='order_attempt' and idempotency_key='page-skew-38';");
      expect(() => fixture.pageFor('skew', null, null, 2)).toThrow(/INTERNAL_ERROR/);
      fixture.sql("update public.mutation_receipts set response_json=jsonb_set(response_json,'{receipt,totalCents}',to_jsonb(1)) where org_id='northline' and action='order_attempt' and idempotency_key='page-skew-38';");
      expect(() => fixture.pageFor('skew', null, null, 2)).toThrow(/INTERNAL_ERROR/);
      fixture.sql(`update public.mutation_receipts set response_json=${q(savedSkewResponse)}::jsonb where org_id='northline' and action='order_attempt' and idempotency_key='page-skew-38';`);

      const first = fixture.page(null, null, 2);
      expect(first).toMatchObject({ customerId: 'maya', total: 3, limit: 2, hasMore: true });
      // The private RPC includes one lookahead; the service exposes only limit rows.
      expect(first.orders.map((item: { orderId: string }) => item.orderId)).toEqual(['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
      expect(JSON.stringify(first)).not.toContain('page-key');
      const second = fixture.page(first.orders[1].requestedAt, first.orders[1].orderId, 2);
      expect(second.orders.map((item: { orderId: string }) => item.orderId)).toEqual(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
      expect(second.hasMore).toBe(false);
      fixture.sql("update public.customers set consented=false where org_id='northline' and id='maya';");
      const withdrawn = fixture.page(null, null, 2);
      expect(withdrawn.orders.map((item: { orderId: string }) => item.orderId)).toEqual([
        'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ]);
      fixture.sql("update public.customers set consented=true where org_id='northline' and id='maya';");
      expect(() => fixture.page(null, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 2)).toThrow(/INVALID_INPUT/);
      expect(() => fixture.sql("set role service_role;select public.ambassadors_local_portal_order_history_page('other-org','maya',2,null,null);"),).toThrow(/UNAUTHORIZED/);

      fixture.sql(`delete from public.orders where id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        delete from public.agent_runs where id='22222222-2222-4222-8222-222222222222';
        insert into public.agent_runs(id,org_id,customer_id,task,initiator,state,created_at) values('44444444-4444-4444-8444-444444444444','northline','maya','Fixture four','customer','needs_human','2026-11-03T00:00:00.123456Z');
        insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,simulated,idempotency_key,created_at) values('99999999-9999-4999-8999-999999999999','northline','maya','fixture-sku','44444444-4444-4444-8444-444444444444',1,6800,6800,'needs_human',true,'page-key-4','2026-11-03T00:00:00.123456Z');
        insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json) values('northline','order_attempt','page-key-4',repeat('d',64),jsonb_build_object('orderId','99999999-9999-4999-8999-999999999999','run',jsonb_build_object('id','44444444-4444-4444-8444-444444444444','customerId','maya','state','needs_human'),'humanCase',jsonb_build_object('runId','44444444-4444-4444-8444-444444444444','customerId','maya','productId','fixture-sku')));`);
      const afterChanges = fixture.page(first.orders[1].requestedAt, first.orders[1].orderId, 2);
      // Current reads include new rows below the cursor even after its anchor is deleted.
      expect(afterChanges.orders.map((item: { orderId: string }) => item.orderId)).toEqual(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '99999999-9999-4999-8999-999999999999']);
      expect(afterChanges).toMatchObject({ total: 3, hasMore: false });
      expect(fixture.sql("select has_function_privilege('anon','public.ambassadors_local_portal_order_history_page(text,text,integer,timestamptz,uuid)','execute') is false;"),).toBe('t');
      expect(fixture.sql("select indexname from pg_indexes where indexname='idx_bounded_orders_customer_created';")).toBe('idx_bounded_orders_customer_created');
    } finally {
      if (created) fixture.sql(`drop database ${fixture.database} with (force);`, 'postgres');
      rmSync(fixture.temporary, { recursive: true, force: true });
    }
  }, 180_000);
});
