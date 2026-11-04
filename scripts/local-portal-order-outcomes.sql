-- Saved checkout outcomes are read-only; the correlation key grants no authority.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Order outcomes require the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_portal_orders;
revoke all on schema ambassadors_local_portal_orders from public,anon,authenticated;
grant usage on schema ambassadors_local_portal_orders to service_role;
create table if not exists ambassadors_local_portal_orders.closures(
 org_id text not null check(org_id='northline'),customer_id text not null,order_key text not null,
 product_id text not null,id uuid not null unique default gen_random_uuid(),closed_at timestamptz not null default clock_timestamp(),
 primary key(org_id,customer_id,order_key)
);
alter table ambassadors_local_portal_orders.closures enable row level security;
revoke all on ambassadors_local_portal_orders.closures from public,anon,authenticated;
grant select,insert on ambassadors_local_portal_orders.closures to service_role;
create or replace function public.ambassadors_local_portal_order_outcome(p_org text,p_customer text,p_product text,p_key text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare s jsonb;m jsonb;o jsonb;r jsonb;a jsonb;d jsonb;original jsonb;recorded text;v_receipt jsonb:=null;v_original_completed_at timestamptz;v_canonical_completed_at timestamptz;v_action_created_at timestamptz;v_order_requested_at timestamptz;v_closure ambassadors_local_portal_orders.closures%rowtype;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or length(p_customer) not between 1 and 120 or p_product is null or length(p_product) not between 1 and 120
  or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 -- Own closure takes precedence over a later foreign order sharing the global key.
 select * into v_closure from ambassadors_local_portal_orders.closures where org_id=p_org and customer_id=p_customer and order_key=p_key;
 if found then
  if v_closure.product_id is distinct from p_product then raise exception 'CONFLICT';end if;
  if not exists(select 1 from public.customers where org_id=p_org and id=p_customer and consented) then raise exception 'UNAUTHORIZED';end if;
  if exists(select 1 from public.orders where org_id=p_org and idempotency_key=p_key and customer_id=p_customer)
   or exists(select 1 from public.mutation_receipts where org_id=p_org and action='order_attempt' and idempotency_key=p_key and (nullif(response_json#>>'{run,customerId}','') is null or response_json#>>'{run,customerId}'=p_customer)) then raise exception 'INTERNAL_ERROR';end if;
  return jsonb_build_object('customerId',p_customer,'productId',p_product,'orderKey',p_key,'checkedAt',statement_timestamp(),
   'recordedState',null,'current',null,'closure',jsonb_build_object('id',v_closure.id,'closedAt',v_closure.closed_at));
 end if;
 -- One statement snapshot, including proof rows reached through any saved pointer.
 select jsonb_build_object('customer',to_jsonb(c),'mutation',to_jsonb(mr),'order',to_jsonb(ord),'run',to_jsonb(ar),
  'receipts',coalesce((select jsonb_agg(to_jsonb(ac)) from public.action_receipts ac
   where ac.order_id=ord.id or ac.run_id=ord.run_id or ac.id=ar.receipt_id),'[]'::jsonb)) into s
 from (values(1)) singleton(n)
 left join public.customers c on c.org_id=p_org and c.id=p_customer
 left join public.mutation_receipts mr on mr.org_id=p_org and mr.action='order_attempt' and mr.idempotency_key=p_key
 left join public.orders ord on ord.org_id=p_org and ord.idempotency_key=p_key
 left join public.agent_runs ar on ar.id=ord.run_id;
 if s->'customer'='null'::jsonb or s#>'{customer,consented}' is distinct from 'true'::jsonb then raise exception 'UNAUTHORIZED';end if;
 m:=nullif(s->'mutation','null'::jsonb);o:=nullif(s->'order','null'::jsonb);r:=nullif(s->'run','null'::jsonb);original:=m->'response_json';
 if (o is not null and (o->>'customer_id' is distinct from p_customer or o->>'product_id' is distinct from p_product))
  or (original#>>'{run,customerId}' is not null and original#>>'{run,customerId}'<>p_customer)
  or (original#>>'{receipt,productId}' is not null and original#>>'{receipt,productId}'<>p_product)
  or (original#>>'{humanCase,productId}' is not null and original#>>'{humanCase,productId}'<>p_product) then raise exception 'UNAUTHORIZED';end if;
 if m is null and o is null then
  return jsonb_build_object('customerId',p_customer,'productId',p_product,'orderKey',p_key,'checkedAt',statement_timestamp(),'recordedState',null,'current',null,'closure',null);
 end if;
 if m is null or o is null or r is null or jsonb_typeof(original) is distinct from 'object' or jsonb_typeof(original->'run') is distinct from 'object'
  or original->>'orderId' is distinct from o->>'id' or original#>>'{run,id}' is distinct from r->>'id'
  or original#>>'{run,customerId}' is distinct from p_customer or r->>'org_id' is distinct from p_org or r->>'customer_id' is distinct from p_customer
  or o->>'run_id' is distinct from r->>'id' or o->'simulated' is distinct from 'true'::jsonb
  or (o->>'total_cents')::bigint<>(o->>'unit_price_cents')::bigint*(o->>'quantity')::bigint then raise exception 'INTERNAL_ERROR';end if;
 recorded:=original#>>'{run,state}';
 if recorded is null or recorded not in ('requested','running','needs_human','completed','failed')
  or not ((o->>'status'='simulated_completed' and r->>'state'='completed') or (o->>'status'='needs_human' and r->>'state'='needs_human')
   or (o->>'status'='pending' and r->>'state' in ('requested','running')) or (o->>'status'='failed' and r->>'state'='failed')) then raise exception 'INTERNAL_ERROR';end if;
 if recorded='needs_human' and (jsonb_typeof(original->'humanCase') is distinct from 'object'
  or original#>>'{humanCase,runId}' is distinct from r->>'id' or original#>>'{humanCase,customerId}' is distinct from p_customer
  or original#>>'{humanCase,productId}' is distinct from p_product or r->>'state' not in ('needs_human','completed','failed')) then raise exception 'INTERNAL_ERROR';end if;
 if r->>'state'='completed' then
  if jsonb_array_length(s->'receipts')<>1 then raise exception 'INTERNAL_ERROR';end if;
  a:=s#>'{receipts,0}';d:=a->'dto';
  if a->>'org_id' is distinct from p_org or a->>'order_id' is distinct from o->>'id' or a->>'run_id' is distinct from r->>'id'
   or a->>'id' is distinct from r->>'receipt_id' or jsonb_typeof(d) is distinct from 'object'
   or a->>'kind' is distinct from (case o->>'fulfillment_location' when 'ONLINE' then 'simulated_order' when 'SF-STORE' then 'simulated_store_fulfillment' else null end)
   or d->>'id' is distinct from a->>'id' or d->>'runId' is distinct from r->>'id' or d->>'kind' is distinct from a->>'kind'
   or d->>'kind' not in ('simulated_order','simulated_store_fulfillment') or d->>'productId' is distinct from p_product
   or d->'totalCents' is distinct from o->'total_cents' or d->'simulated' is distinct from 'true'::jsonb
   or d->>'status' is distinct from 'completed' or d->>'completedAt' is null
   or d->>'completedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
   or a->>'created_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
   or o->>'created_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
   or (recorded='completed' and (jsonb_typeof(original->'receipt') is distinct from 'object'
    or original#>>'{receipt,completedAt}' is null
    or original#>>'{receipt,completedAt}' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$')) then raise exception 'INTERNAL_ERROR';end if;
  begin
   v_original_completed_at:=(original#>>'{receipt,completedAt}')::timestamptz;
   v_canonical_completed_at:=(d->>'completedAt')::timestamptz;
   v_action_created_at:=(a->>'created_at')::timestamptz;
   v_order_requested_at:=(o->>'created_at')::timestamptz;
  exception when others then raise exception 'INTERNAL_ERROR';
  end;
  if v_canonical_completed_at is null or v_action_created_at is null or v_order_requested_at is null
   or not isfinite(v_canonical_completed_at) or not isfinite(v_action_created_at) or not isfinite(v_order_requested_at)
   or v_canonical_completed_at is distinct from v_action_created_at
   or (recorded='completed' and (v_original_completed_at is null or not isfinite(v_original_completed_at)
    or v_original_completed_at>v_canonical_completed_at or v_original_completed_at<v_order_requested_at
    or ((original->'receipt') - 'completedAt'::text) is distinct from (d - 'completedAt'::text))) then raise exception 'INTERNAL_ERROR';end if;
  v_receipt:=jsonb_build_object('id',d->'id','runId',d->'runId','kind',d->'kind','completedAt',d->'completedAt',
   'simulated',true,'totalCents',d->'totalCents','status',d->'status','productId',d->'productId');
 elsif jsonb_array_length(s->'receipts')<>0 or r->>'receipt_id' is not null then raise exception 'INTERNAL_ERROR';end if;
 if recorded='completed' then
  if v_receipt is null or ((original->'receipt') - 'completedAt'::text) is distinct from (d - 'completedAt'::text) or original#>>'{run,receiptId}' is distinct from r->>'receipt_id' then raise exception 'INTERNAL_ERROR';end if;
 elsif nullif(original->'receipt','null'::jsonb) is not null or original#>>'{run,receiptId}' is not null then raise exception 'INTERNAL_ERROR';end if;
 return jsonb_build_object('customerId',p_customer,'productId',p_product,'orderKey',p_key,'checkedAt',statement_timestamp(),'recordedState',recorded,'closure',null,
  'current',jsonb_build_object('orderId',o->'id','runId',r->'id','state',r->'state','totalCents',o->'total_cents','receipt',v_receipt));
end $$;
create or replace function public.ambassadors_local_portal_order_close(p_org text,p_customer text,p_product text,p_key text)
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare v_result jsonb;v_closure ambassadors_local_portal_orders.closures%rowtype;begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception using message='CONFLICT',detail='READ_COMMITTED_REQUIRED';end if;
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or length(p_customer) not between 1 and 120 or p_product is null or length(p_product) not between 1 and 120
  or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org||':order_attempt:'||p_key,0));
 -- This separate statement takes a fresh snapshot after any wait for checkout commit.
 select public.ambassadors_local_portal_order_outcome(p_org,p_customer,p_product,p_key) into v_result;
 if v_result->'closure'<>'null'::jsonb or v_result->'current'<>'null'::jsonb then return v_result||jsonb_build_object('checkedAt',clock_timestamp());end if;
 insert into ambassadors_local_portal_orders.closures(org_id,customer_id,order_key,product_id) values(p_org,p_customer,p_key,p_product) returning * into v_closure;
 perform public.ambassadors_emit_event(p_org,null,'checkout_request_closed','customer','ok',null,null,null,
  'Customer closed an unrecorded checkout request.',jsonb_build_object('closureId',v_closure.id,'customerId',p_customer));
 return jsonb_build_object('customerId',p_customer,'productId',p_product,'orderKey',p_key,'checkedAt',clock_timestamp(),
  'recordedState',null,'current',null,'closure',jsonb_build_object('id',v_closure.id,'closedAt',v_closure.closed_at));
end $$;
revoke all on function public.ambassadors_local_portal_order_close(text,text,text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_portal_order_close(text,text,text,text) to service_role;
revoke all on function public.ambassadors_local_portal_order_outcome(text,text,text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_portal_order_outcome(text,text,text,text) to service_role;
commit;
