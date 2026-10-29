-- Guarded rollback-only proof fixtures. Run only after the parent installs the read helper.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create function pg_temp.denied(statement text,expected text,label text) returns void language plpgsql as $$
begin
 begin execute statement;exception when others then
  if sqlerrm=expected then return;end if;raise exception 'Wrong denial for %: %',label,sqlerrm;
 end;
 raise exception 'Expected denial for %',label;
end $$;
create temporary table fixture as select 'history-customer-'||gen_random_uuid() customer,'history-other-'||gen_random_uuid() other_customer,
 'history-product-'||gen_random_uuid() product,'history-other-product-'||gen_random_uuid() other_product;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented)
 select id,'northline','Order history fixture','new','M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into public.products(id,org_id,name,category,color,price_cents,is_sale)
 select id,'northline','Order history fixture','shirt','blue',6800,false from fixture cross join lateral(values(product),(other_product)) ids(id);
create temporary table saved(label text primary key,key text,run_id uuid,order_id uuid,body jsonb);
create function pg_temp.make_order(label text,completed boolean) returns void language plpgsql as $$
declare f record;v_run uuid:=gen_random_uuid();v_order uuid:=gen_random_uuid();v_case uuid:=gen_random_uuid();v_key text:='history-key-'||gen_random_uuid();v_receipt jsonb;v_body jsonb;
begin
 select * into f from fixture;
 insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(v_run,'northline',f.customer,'PRIVATE saved task','customer',case when completed then 'completed' else 'needs_human' end);
 insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key,fulfillment_location)
 values(v_order,'northline',f.customer,f.product,v_run,1,6800,6800,case when completed then 'simulated_completed' else 'needs_human' end,v_key,case when completed then 'ONLINE' else null end);
 if completed then v_receipt:=public.ambassadors_create_action_receipt('northline',v_run,v_order,'simulated_order',6800,'completed',f.product);end if;
 v_body:=jsonb_build_object('orderId',v_order,'run',jsonb_build_object('id',v_run,'customerId',f.customer,'state',case when completed then 'completed' else 'needs_human' end,
  'task','PRIVATE saved task','events',jsonb_build_array(jsonb_build_object('summary','PRIVATE historical notes'))));
 if completed then
  v_body:=jsonb_set(v_body,'{run,receiptId}',v_receipt->'id')||jsonb_build_object('receipt',v_receipt);
 else
  insert into public.human_cases(id,org_id,run_id,customer_id,product_id,failure_code,state,summary) values(v_case,'northline',v_run,f.customer,f.product,'STORE_FULFILLMENT_RULE_MISSING','pending','PRIVATE case notes');
  v_body:=v_body||jsonb_build_object('humanCase',jsonb_build_object('id',v_case,'runId',v_run,'customerId',f.customer,'productId',f.product,'summary','PRIVATE case notes'));
 end if;
 insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json) values('northline','order_attempt',v_key,repeat('a',64),v_body);
 insert into saved values(label,v_key,v_run,v_order,v_body);
end $$;
-- Merchant facts are separate evidence and must not create canonical history.
insert into ambassadors_local_merchant.facts(org_id,customer_id,external_order_id,product_id,product_name,quantity,paid_total_cents,currency,occurred_at,fingerprint)
 select 'northline',customer,'PRIVATE-external-'||gen_random_uuid(),product,'Merchant label',1,1,'USD',statement_timestamp(),repeat('d',64) from fixture;
do $$ declare f record;r jsonb;begin
 select * into f from fixture;
 r:=public.ambassadors_local_portal_order_history('northline',f.customer);
 perform pg_temp.assert(r->>'total'='0' and r->'orders'='[]'::jsonb and r->>'limit'='20','merchant facts are not canonical orders; verified empty');
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_history(''wrong-org'',%L)',f.customer),'UNAUTHORIZED','wrong organization');
end $$;
select pg_temp.make_order('human',false);
do $$ declare f record;s record;r jsonb;v_receipt jsonb;begin
 select * into f from fixture;select * into s from saved where label='human';
 r:=public.ambassadors_local_portal_order_history('northline',f.customer);
 perform pg_temp.assert(r->>'total'='1' and r#>>'{orders,0,state}'='needs_human' and r#>'{orders,0,receipt}'='null'::jsonb,'pending human order is durable');
 perform pg_temp.assert(r#>>'{orders,0,orderId}'=s.order_id::text and r#>>'{orders,0,quantity}'='1','canonical identity and quantity');
 perform pg_temp.assert(r::text!~'PRIVATE|orderKey|idempotency|authorization|humanCase|response_json|external_order','history excludes private keys, bodies and merchant facts');
 r:=public.ambassadors_local_portal_order_history('northline',f.other_customer);
 perform pg_temp.assert(r->>'total'='0' and r->'orders'='[]'::jsonb,'another customer cannot see own history');
 update public.orders set status='simulated_completed',fulfillment_location='SF-STORE' where id=s.order_id;
 update public.agent_runs set state='completed' where id=s.run_id;
 v_receipt:=public.ambassadors_create_action_receipt('northline',s.run_id,s.order_id,'simulated_store_fulfillment',6800,'completed',f.product);
 update public.products set price_cents=9900,name='Renamed current label' where id=f.product;
 r:=public.ambassadors_local_portal_order_history('northline',f.customer);
 perform pg_temp.assert(r#>>'{orders,0,state}'='completed' and r#>>'{orders,0,receipt,id}'=v_receipt->>'id','pending becomes completed using current canonical proof');
 perform pg_temp.assert(r#>>'{orders,0,productName}'='Renamed current label' and r#>>'{orders,0,totalCents}'='6800','current label does not rewrite historical amount');
 perform pg_temp.assert((select response_json=s.body from public.mutation_receipts where org_id='northline' and action='order_attempt' and idempotency_key=s.key),'original pending receipt remains immutable');
 update public.customers set consented=false where id=f.customer;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_history(''northline'',%L)',f.customer),'UNAUTHORIZED','withdrawn customer consent');
 update public.customers set consented=true where id=f.customer;
end $$;
-- Deliberate timestamp ties exercise the canonical UUID descending tiebreaker.
do $$ begin for i in 1..22 loop perform pg_temp.make_order('extra-'||i,false);end loop;end $$;
create temporary table expected_history as
 select o.id,row_number() over(order by o.created_at desc,o.id desc) position from public.orders o join fixture f on o.customer_id=f.customer where o.org_id='northline';
do $$ declare f record;r jsonb;begin
 select * into f from fixture;r:=public.ambassadors_local_portal_order_history('northline',f.customer);
 perform pg_temp.assert(r->>'total'='23' and jsonb_array_length(r->'orders')=20,'bounded newest twenty and full independent total');
 perform pg_temp.assert(not exists(select 1 from jsonb_array_elements(r->'orders') with ordinality e(value,position)
  join expected_history x using(position) where e.value->>'orderId' is distinct from x.id::text),'newest-first canonical timestamp and UUID order');
end $$;
-- Exact business snapshots make zero-effect reads observable, including leases/approvals/consents.
create function pg_temp.business_snapshot() returns jsonb language sql as $$
 select jsonb_object_agg(name,rows) from (
  select 'orders' name,coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) rows from public.orders t
  union all select 'runs',coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) from public.agent_runs t
  union all select 'receipts',coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) from public.action_receipts t
  union all select 'mutations',coalesce(jsonb_agg(to_jsonb(t) order by org_id,action,idempotency_key),'[]'::jsonb) from public.mutation_receipts t
  union all select 'events',coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) from public.agent_events t
  union all select 'consents',coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) from public.demo_consents t
  union all select 'jobs',coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) from ambassadors_local_workflow_jobs.jobs t
  union all select 'merchant',coalesce(jsonb_agg(to_jsonb(t) order by id),'[]'::jsonb) from ambassadors_local_merchant.facts t
 ) snapshot;
$$;
do $$ declare before_read jsonb;r jsonb;begin
 before_read:=pg_temp.business_snapshot();
 select public.ambassadors_local_portal_order_history('northline',customer) into r from fixture;
 perform pg_temp.assert(pg_temp.business_snapshot()=before_read,'history read changes no business rows');
end $$;
-- Corrupt one selected proof and require a failed whole read, never a partial list.
do $$ declare f record;s record;v_before jsonb;begin
 select * into f from fixture;select saved_row.* into s from saved saved_row join expected_history e on e.id=saved_row.order_id where e.position=1;
 delete from public.mutation_receipts where org_id='northline' and action='order_attempt' and idempotency_key=s.key;
 v_before:=pg_temp.business_snapshot();
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_history(''northline'',%L)',f.customer),'INTERNAL_ERROR','partial selected order proof');
 perform pg_temp.assert(pg_temp.business_snapshot()=v_before,'failed read has zero effects');
 insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json) values('northline','order_attempt',s.key,repeat('a',64),s.body);
 update public.agent_runs set customer_id=f.other_customer where id=s.run_id;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_history(''northline'',%L)',f.customer),'INTERNAL_ERROR','selected run scope is inconsistent');
 update public.agent_runs set customer_id=f.customer where id=s.run_id;
end $$;
do $$ declare f record;s record;v_dto jsonb;begin
 select * into f from fixture;select * into s from saved where label='human';
 update public.orders set created_at=clock_timestamp()-interval '1 microsecond' where id=s.order_id;
 select dto into v_dto from public.action_receipts where order_id=s.order_id;
 update public.action_receipts set dto=jsonb_set(dto,'{totalCents}','1'::jsonb) where order_id=s.order_id;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_history(''northline'',%L)',f.customer),'INTERNAL_ERROR','selected completed receipt has wrong amount');
 update public.action_receipts set dto=v_dto where order_id=s.order_id;
end $$;
do $$ begin
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_portal_order_history(text,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_local_portal_order_history(text,text)','execute'),'ordinary roles cannot execute history');
 perform pg_temp.assert(has_function_privilege('service_role','public.ambassadors_local_portal_order_history(text,text)','execute'),'service role may read history');
 perform pg_temp.assert((select provolatile='s' and not prosecdef from pg_proc where oid='public.ambassadors_local_portal_order_history(text,text)'::regprocedure),'one stable invoker snapshot');
end $$;
rollback;
