-- Canonical checkout and stock adjustment storage; every change rolls back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'stock-customer-'||gen_random_uuid() customer,'stock-product-'||gen_random_uuid() product,
 'stock-limit-'||gen_random_uuid() limit_product,date_trunc('milliseconds',clock_timestamp()-interval '1 minute') occurred;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select customer,'northline','Stock fixture','new','M',10000,true from fixture;
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) select id,'northline','Stock fixture shirt','shirts','olive',array['technical'],5000,false from fixture cross join lateral(values(product),(limit_product)) ids(id);
insert into public.inventory(id,org_id,product_id,location_id,qty) select id||'-online','northline',id,'ONLINE',case when id=product then 10 else 2147483647 end from fixture cross join lateral(values(product),(limit_product)) ids(id);
insert into public.inventory(id,org_id,product_id,location_id,qty) select product||'-store','northline',product,'SF-STORE',3 from fixture;
select public.ambassadors_resolve_customer_agent('northline',customer) from fixture;
create temporary table brains_before as select id,brain_revision from public.customer_agents where org_id='northline';
create temporary table untouched as select 'customer' kind,id,to_jsonb(c) body from public.customers c
 union all select 'product',id,to_jsonb(p) from public.products p
 union all select 'profile',customer_id,to_jsonb(p) from ambassadors_local_context.profiles p;
create temporary table counts_before as select (select count(*) from public.orders) orders,(select count(*) from public.demo_consents) consents,
 (select count(*) from ambassadors_local_reasoning.receipts) models,(select count(*) from ambassadors_local_telegram.receipts) messages;
create temporary table saved(label text primary key,body jsonb);
create temporary table delete_probe(receipt_id uuid);
create function pg_temp.attempt_delete() returns trigger language plpgsql as $$ begin delete from ambassadors_local_stock.receipts where id=new.receipt_id;return new;end $$;
create trigger attempt_delete after insert on delete_probe for each row execute function pg_temp.attempt_delete();
-- A pending task is invalidated without rewriting its snapshot or calling a provider.
do $$ declare f record;t jsonb;begin
 select * into f from fixture;t:=public.ambassadors_create_agent_task('northline',f.customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey','stock-prepared-task'));
 insert into saved values('task',t);
end $$;
do $$ declare f record;r jsonb;v_time timestamptz;begin
 select * into f from fixture;
 perform pg_temp.assert(public.ambassadors_local_zapier_stock_revision('northline',f.product,'ONLINE')=jsonb_build_object('productId',f.product,'locationId','ONLINE','revision',0,'quantity',10),'insert trigger starts canonical revision zero');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-first',f.product,'ONLINE',f.occurred,0,5);insert into saved values('first',r);
 perform pg_temp.assert(r->>'status'='applied' and r->>'quantityBefore'='10' and r->>'quantityAfter'='15' and r->>'revision'='1','signed movement adds exactly once');
 perform pg_temp.assert(public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-first',f.product,'ONLINE',f.occurred,0,5)=r,'exact replay returns original receipt');
 begin perform public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-first',f.product,'ONLINE',f.occurred,0,6);raise exception 'changed replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform pg_temp.assert(not exists(select 1 from brains_before b join public.customer_agents a using(id) where a.brain_revision<>b.brain_revision+1),'effective movement invalidates each existing brain exactly once');
 perform pg_temp.assert((select t.brain_revision<a.brain_revision from public.agent_tasks t join public.customer_agents a on a.id=t.customer_agent_id where t.id=(select (body->>'id')::uuid from saved where label='task')),'old task authority is stale after stock movement');
 -- Older additive movements are valid, and do not lower the source-time watermark.
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-older',f.product,'ONLINE',f.occurred-interval '1 hour',1,-2);
 perform pg_temp.assert(r->>'status'='applied' and r->>'quantityAfter'='13' and r->>'revision'='2','older distinct movement is not discarded');
 perform pg_temp.assert((select last_source_at=f.occurred from ambassadors_local_stock.inventory where inventory_id=f.product||'-online'),'greatest accepted source timestamp retained');
 update public.inventory set qty=qty where id=f.product||'-online';
 perform pg_temp.assert((select revision=2 from ambassadors_local_stock.inventory where inventory_id=f.product||'-online'),'zero-change canonical write does not increment revision');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-stale-cas',f.product,'ONLINE',f.occurred,1,5);
 perform pg_temp.assert(r->>'status'='conflict' and r->>'reason'='REVISION_MISMATCH' and r->>'quantityBefore'='13' and r->>'quantityAfter'='13' and r->>'revision'='2','stale CAS persists unchanged quantity');
 perform pg_temp.assert(public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-stale-cas',f.product,'ONLINE',f.occurred,1,5)=r,'conflict replay is exact');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-negative',f.product,'ONLINE',f.occurred,2,-14);perform pg_temp.assert(r->>'reason'='INSUFFICIENT_STOCK','negative result rejected durably');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-overflow',f.limit_product,'ONLINE',f.occurred,0,1);perform pg_temp.assert(r->>'reason'='QUANTITY_LIMIT','int32 overflow rejected durably');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-future',f.product,'ONLINE',clock_timestamp()+interval '6 minutes',2,1);perform pg_temp.assert(r->>'reason'='EVENT_TIME_IN_FUTURE','future beyond tolerance rejected durably');
 perform pg_temp.assert(not exists(select 1 from brains_before b join public.customer_agents a using(id) where a.brain_revision<>b.brain_revision+2),'replay and every conflict leave brains unchanged');
 perform pg_temp.assert((select qty=3 from public.inventory where id=f.product||'-store'),'ONLINE adjustment cannot change store stock');
 perform pg_temp.assert(exists(select 1 from pg_locks where pid=pg_backend_pid() and relation='public.customers'::regclass and mode='ExclusiveLock' and granted),'customer insertion fence held');
end $$;
select pg_temp.assert(not exists(select 1 from untouched b join public.customers c on b.kind='customer' and b.id=c.id where b.body<>to_jsonb(c))
 and not exists(select 1 from untouched b join public.products p on b.kind='product' and b.id=p.id where b.body<>to_jsonb(p))
 and not exists(select 1 from untouched b join ambassadors_local_context.profiles p on b.kind='profile' and b.id=p.customer_id where b.body<>to_jsonb(p)),'stock movements preserve profiles customers product metadata and consent choices');
select pg_temp.assert((select count(*) from public.orders)=orders and (select count(*) from public.demo_consents)=consents
 and (select count(*) from ambassadors_local_reasoning.receipts)=models and (select count(*) from ambassadors_local_telegram.receipts)=messages,'stock movements create no orders consents or provider receipts') from counts_before;
-- A real canonical checkout consumes a unit and advances the same inventory revision.
do $$ declare f record;v_consent jsonb;r jsonb;v_brain bigint;begin
 select * into f from fixture;select brain_revision into v_brain from public.customer_agents where customer_id=f.customer;
 v_consent:=public.ambassadors_consent('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'maxPriceCents',5000,'idempotencyKey','stock-consent'));
 perform public.ambassadors_order('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'qty',1,'authorizationToken',v_consent->>'authorizationToken','idempotencyKey','stock-order'),false);
 r:=public.ambassadors_local_zapier_stock_revision('northline',f.product,'ONLINE');perform pg_temp.assert(r->>'quantity'='12' and r->>'revision'='3','canonical checkout and revision advance atomically');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-after-purchase-stale',f.product,'ONLINE',f.occurred,2,5);perform pg_temp.assert(r->>'reason'='REVISION_MISMATCH' and r->>'quantityAfter'='12','pre-purchase revision cannot overwrite consumption');
 r:=public.ambassadors_local_zapier_stock_adjustment('northline','stock-after-purchase-current',f.product,'ONLINE',f.occurred,3,5);perform pg_temp.assert(r->>'status'='applied' and r->>'quantityAfter'='17' and r->>'revision'='4','current delta preserves the consumed unit');
 perform pg_temp.assert((select brain_revision=v_brain+1 from public.customer_agents where customer_id=f.customer),'checkout revision trigger does not broadly mutate brains');
 perform pg_temp.assert(public.ambassadors_local_zapier_stock_adjustment('northline','stock-event-first',f.product,'ONLINE',f.occurred,0,5)=(select body from saved where label='first'),'original success remains exact after later purchase');
end $$;
-- Both security-invoker trigger contexts and private grants are exercised.
grant select on fixture to service_role;
set local role service_role;
update public.inventory set qty=qty+1 where id=(select product||'-store' from fixture);
reset role;
select pg_temp.assert((select s.revision=1 and i.qty=4 from fixture f join public.inventory i on i.id=f.product||'-store' join ambassadors_local_stock.inventory s on s.inventory_id=i.id),'service_role canonical writer can run revision trigger');
do $$ declare f record;r jsonb;v_id uuid;begin
 select * into f from fixture;select (body->>'id')::uuid into v_id from saved where label='first';
 begin update ambassadors_local_stock.receipts set quantity_after=0 where id=v_id;raise exception 'receipt mutated';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin delete from ambassadors_local_stock.receipts where id=v_id;raise exception 'receipt deleted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin insert into delete_probe values(v_id);raise exception 'nested deletion bypass';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_stock_adjustment('northline','stock-missing-map',f.limit_product,'SF-STORE',f.occurred,0,1);raise exception 'new mapping created';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_stock_adjustment('northline','stock-invalid-location',f.product,'WAREHOUSE',f.occurred,0,1);raise exception 'unknown location';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_stock_adjustment('northline','stock-zero-delta',f.product,'ONLINE',f.occurred,4,0);raise exception 'zero movement';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_stock_source('northline',f.customer);raise exception 'customer staff read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 r:=public.ambassadors_local_zapier_stock_source('northline','operator_demo');perform pg_temp.assert(r->>'limit'='400' and jsonb_array_length(r->'rows')<=400 and jsonb_array_length(r->'receipts')<=20,'bounded staff metadata');
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_zapier_stock_adjustment(text,text,text,text,timestamp with time zone,integer,integer)','execute') and not has_table_privilege('authenticated','ambassadors_local_stock.receipts','select'),'RPC and receipts are service-only');
 -- Exact inventory deletion cascade is permitted; unrelated nested deletion above is not.
 delete from public.inventory where id=f.product||'-online';
 perform pg_temp.assert(not exists(select 1 from ambassadors_local_stock.inventory where inventory_id=f.product||'-online') and not exists(select 1 from ambassadors_local_stock.receipts where inventory_id=f.product||'-online'),'canonical inventory deletion cleans exact source ownership');
end $$;
rollback;
select 'stock adjustment SQL regression passed';
