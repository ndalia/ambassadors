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
create temporary table fixture as select 'outcome-customer-'||gen_random_uuid() customer,'outcome-other-'||gen_random_uuid() other_customer,
 'outcome-product-'||gen_random_uuid() product,'outcome-other-product-'||gen_random_uuid() other_product;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented)
 select id,'northline','Saved outcome fixture','new','M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into public.products(id,org_id,name,category,color,price_cents,is_sale)
 select id,'northline','Saved outcome fixture','shirt','blue',6800,false from fixture cross join lateral(values(product),(other_product)) ids(id);
create temporary table saved(label text primary key,key text,run_id uuid,order_id uuid,body jsonb);
create function pg_temp.make_order(label text,completed boolean) returns void language plpgsql as $$
declare f record;v_run uuid:=gen_random_uuid();v_order uuid:=gen_random_uuid();v_case uuid:=gen_random_uuid();v_key text:='outcome-key-'||gen_random_uuid();v_receipt jsonb;v_body jsonb;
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
select pg_temp.make_order('complete',true),pg_temp.make_order('human',false),pg_temp.make_order('partial',false),pg_temp.make_order('bad-receipt',true);
-- Capture every business row before reading; the endpoint must have zero effects.
create temporary table before_reads as
 select 'order' kind,id::text id,to_jsonb(t) body from public.orders t
 union all select 'run',id::text,to_jsonb(t) from public.agent_runs t
 union all select 'action',id::text,to_jsonb(t) from public.action_receipts t
 union all select 'mutation',org_id||':'||action||':'||idempotency_key,to_jsonb(t) from public.mutation_receipts t
 union all select 'event',id::text,to_jsonb(t) from public.agent_events t
 union all select 'consent',id::text,to_jsonb(t) from public.demo_consents t;
do $$ declare f record;s record;r jsonb;begin
 select * into f from fixture;select * into s from saved where label='complete';
 r:=public.ambassadors_local_portal_order_outcome('northline',f.customer,f.product,s.key);
 perform pg_temp.assert(r->>'recordedState'='completed' and r#>>'{current,state}'='completed' and r#>>'{current,orderId}'=s.order_id::text and r#>>'{current,runId}'=s.run_id::text,'exact completed outcome');
 perform pg_temp.assert(r#>>'{current,receipt,productId}'=f.product and r#>>'{current,totalCents}'='6800','receipt product and canonical total');
 perform pg_temp.assert(r::text!~'PRIVATE|task|events|humanCase|response_json|fingerprint|authorizationToken','no raw saved payload or private notes');
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.other_customer,f.product,s.key),'UNAUTHORIZED','foreign customer key');
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.customer,f.other_product,s.key),'UNAUTHORIZED','foreign product key');
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''other'',%L,%L,%L)',f.customer,f.product,s.key),'UNAUTHORIZED','foreign organization');
 select * into s from saved where label='human';r:=public.ambassadors_local_portal_order_outcome('northline',f.customer,f.product,s.key);
 perform pg_temp.assert(r->>'recordedState'='needs_human' and r#>>'{current,state}'='needs_human' and r#>'{current,receipt}'='null'::jsonb,'pending human outcome without invented receipt');
 r:=public.ambassadors_local_portal_order_outcome('northline',f.customer,'removed-product','unrecorded-key');
 perform pg_temp.assert(r->'recordedState'='null'::jsonb and r->'current'='null'::jsonb,'missing both is unconfirmed even for removed product');
end $$;
do $$ begin
 perform pg_temp.assert(not exists(
  (select 'order' kind,id::text id,to_jsonb(t) body from public.orders t union all select 'run',id::text,to_jsonb(t) from public.agent_runs t
   union all select 'action',id::text,to_jsonb(t) from public.action_receipts t union all select 'mutation',org_id||':'||action||':'||idempotency_key,to_jsonb(t) from public.mutation_receipts t
   union all select 'event',id::text,to_jsonb(t) from public.agent_events t union all select 'consent',id::text,to_jsonb(t) from public.demo_consents t)
  except select * from before_reads),'reads do not mutate or add business rows');
 perform pg_temp.assert(not exists(select * from before_reads except
  (select 'order' kind,id::text id,to_jsonb(t) body from public.orders t union all select 'run',id::text,to_jsonb(t) from public.agent_runs t
   union all select 'action',id::text,to_jsonb(t) from public.action_receipts t union all select 'mutation',org_id||':'||action||':'||idempotency_key,to_jsonb(t) from public.mutation_receipts t
   union all select 'event',id::text,to_jsonb(t) from public.agent_events t union all select 'consent',id::text,to_jsonb(t) from public.demo_consents t)),'reads do not remove business rows');
end $$;
-- A later write becomes visible on the next read, without a mutation replay call.
do $$ declare f record;s record;r jsonb;v_receipt jsonb;v_original jsonb;begin
 select * into f from fixture;select * into s from saved where label='human';v_original:=s.body;
 update public.orders set status='simulated_completed',fulfillment_location='SF-STORE' where id=s.order_id;
 update public.agent_runs set state='completed' where id=s.run_id;
 v_receipt:=public.ambassadors_create_action_receipt('northline',s.run_id,s.order_id,'simulated_store_fulfillment',6800,'completed',f.product);
 update public.products set price_cents=9900 where id=f.product;
 r:=public.ambassadors_local_portal_order_outcome('northline',f.customer,f.product,s.key);
 perform pg_temp.assert(r->>'recordedState'='needs_human' and r#>>'{current,state}'='completed' and r#>>'{current,receipt,id}'=v_receipt->>'id' and r#>>'{current,totalCents}'='6800','late human completion uses saved amount and actual receipt');
 perform pg_temp.assert((select response_json=v_original from public.mutation_receipts where org_id='northline' and action='order_attempt' and idempotency_key=s.key),'original human response stays historical');
 r:=public.ambassadors_local_portal_order_outcome('northline',f.customer,f.product,'late-visible-key');
 perform pg_temp.assert(r->'current'='null'::jsonb,'first late request read is unconfirmed');
 perform pg_temp.make_order('late',true);select * into s from saved where label='late';
 update public.orders set idempotency_key='late-visible-key' where id=s.order_id;
 update public.mutation_receipts set idempotency_key='late-visible-key' where org_id='northline' and action='order_attempt' and idempotency_key=s.key;
 r:=public.ambassadors_local_portal_order_outcome('northline',f.customer,f.product,'late-visible-key');
 perform pg_temp.assert(r#>>'{current,orderId}'=s.order_id::text,'a later saved result is visible without resubmission');
end $$;
do $$ declare f record;s record;v_body jsonb;begin
 select * into f from fixture;select * into s from saved where label='partial';
 delete from public.mutation_receipts where org_id='northline' and action='order_attempt' and idempotency_key=s.key;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.customer,f.product,s.key),'INTERNAL_ERROR','order without mutation receipt');
 insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json) values('northline','order_attempt','mutation-only-key',repeat('b',64),s.body);
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,''mutation-only-key'')',f.customer,f.product),'INTERNAL_ERROR','mutation receipt without canonical order');
 select body into v_body from saved where label='complete';
 insert into public.mutation_receipts(org_id,action,idempotency_key,request_fingerprint,response_json) values('northline','order_attempt',s.key,repeat('c',64),v_body);
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.customer,f.product,s.key),'INTERNAL_ERROR','mutation names another order and run');
 select * into s from saved where label='bad-receipt';
 update public.action_receipts set dto=jsonb_set(dto,'{productId}',to_jsonb(f.other_product)) where order_id=s.order_id;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.customer,f.product,s.key),'INTERNAL_ERROR','current receipt has wrong product');
 update public.action_receipts set dto=s.body->'receipt' where order_id=s.order_id;
 update public.agent_runs set receipt_id=null where id=s.run_id;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.customer,f.product,s.key),'INTERNAL_ERROR','current run is missing receipt pointer');
 update public.customers set consented=false where id=f.customer;
 perform pg_temp.denied(format('select public.ambassadors_local_portal_order_outcome(''northline'',%L,%L,%L)',f.customer,f.product,s.key),'UNAUTHORIZED','current customer consent withdrawn');
end $$;
do $$ begin
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_portal_order_outcome(text,text,text,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_local_portal_order_outcome(text,text,text,text)','execute'),'ordinary API roles cannot execute the private helper');
 perform pg_temp.assert(has_function_privilege('service_role','public.ambassadors_local_portal_order_outcome(text,text,text,text)','execute'),'service role can read saved outcomes');
 perform pg_temp.assert((select provolatile='s' and not prosecdef from pg_proc where oid='public.ambassadors_local_portal_order_outcome(text,text,text,text)'::regprocedure),'stable invoker read only');
end $$;
rollback;
