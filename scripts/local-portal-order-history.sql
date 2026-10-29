-- Canonical customer order history; labels are current, totals and receipts are saved proof.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Order history requires the isolated loopback database on port 54329';end if;
end $$;
create or replace function public.ambassadors_local_portal_order_history(p_org text,p_customer text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare v_order record;v_proof jsonb;v_orders jsonb:='[]'::jsonb;v_total bigint;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or length(p_customer) not between 1 and 120 then raise exception 'INVALID_INPUT';end if;
 if not exists(select 1 from public.customers where org_id=p_org and id=p_customer and consented) then raise exception 'UNAUTHORIZED';end if;
 select count(*) into v_total from public.orders where org_id=p_org and customer_id=p_customer;
 for v_order in select o.*,p.name as current_product_name from public.orders o
  left join public.products p on p.org_id=o.org_id and p.id=o.product_id
  where o.org_id=p_org and o.customer_id=p_customer order by o.created_at desc,o.id desc limit 20 loop
  v_proof:=public.ambassadors_local_portal_order_outcome(p_org,p_customer,v_order.product_id,v_order.idempotency_key);
  if v_proof->'closure' is distinct from 'null'::jsonb or v_proof->'recordedState' is null or v_proof->'recordedState'='null'::jsonb
   or jsonb_typeof(v_proof->'current') is distinct from 'object'
   or v_proof->>'customerId' is distinct from p_customer or v_proof->>'productId' is distinct from v_order.product_id
   or v_proof->>'orderKey' is distinct from v_order.idempotency_key
   or v_proof#>>'{current,orderId}' is distinct from v_order.id::text or v_proof#>>'{current,runId}' is distinct from v_order.run_id::text
   or v_proof#>'{current,totalCents}' is distinct from to_jsonb(v_order.total_cents)
   or v_order.quantity is null or v_order.quantity<=0 or v_order.created_at is null then raise exception 'INTERNAL_ERROR';end if;
  v_orders:=v_orders||jsonb_build_array((v_proof->'current')||jsonb_build_object('productId',v_order.product_id,
   'productName',v_order.current_product_name,'quantity',v_order.quantity,'requestedAt',v_order.created_at));
 end loop;
 return jsonb_build_object('customerId',p_customer,'asOf',statement_timestamp(),'limit',20,'total',v_total,'orders',v_orders);
end $$;
revoke all on function public.ambassadors_local_portal_order_history(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_portal_order_history(text,text) to service_role;
commit;
