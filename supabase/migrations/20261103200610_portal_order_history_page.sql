-- Additive, service-role-only keyset pagination for the customer-owned simulated order history.
create or replace function public.ambassadors_local_portal_order_history_page(
  p_org text,
  p_customer text,
  p_limit integer default 20,
  p_page_after_timestamp timestamptz default null,
  p_page_after_order_id uuid default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_result jsonb;
  v_valid boolean;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  if p_customer is null or length(p_customer) not between 1 and 120 then raise exception 'INVALID_INPUT'; end if;
  if p_limit is null or p_limit not between 1 and 50 then raise exception 'INVALID_INPUT'; end if;
  if (p_page_after_timestamp is null) <> (p_page_after_order_id is null) then raise exception 'INVALID_INPUT'; end if;
  if not exists (
    select 1 from public.customers c
    where c.org_id = p_org and c.id = p_customer
  ) then raise exception 'UNAUTHORIZED'; end if;

  with anchor as materialized (
    select statement_timestamp() as as_of
  ), page_rows as materialized (
    select o.*
    from public.orders o
    where o.org_id = p_org and o.customer_id = p_customer
      and (p_page_after_timestamp is null
        or (o.created_at, o.id) < (p_page_after_timestamp, p_page_after_order_id))
    order by o.created_at desc, o.id desc
    limit p_limit + 1
  ), proofs as materialized (
    select m.*, public.ambassadors_local_portal_order_outcome(
      p_org, p_customer, m.product_id, m.idempotency_key
    ) as proof
    from page_rows m
  ), projected as (
    select r.*,
      (r.proof->'current') || jsonb_build_object(
        'productId', r.product_id,
        'productName', p.name,
        'quantity', r.quantity,
        'requestedAt', r.created_at
      ) as dto,
      coalesce((
        r.proof->'closure' = 'null'::jsonb
        and r.proof->>'recordedState' is not null
        and jsonb_typeof(r.proof->'current') = 'object'
        and r.proof->>'customerId' = p_customer
        and r.proof->>'productId' = r.product_id
        and r.proof->>'orderKey' = r.idempotency_key
        and r.proof#>>'{current,orderId}' = r.id::text
        and r.proof#>>'{current,runId}' = r.run_id::text
        and r.proof#>>'{current,totalCents}' = r.total_cents::text
        and r.created_at <= (select as_of from anchor)
      ), false) as is_valid
    from proofs r
    left join public.products p on p.org_id = r.org_id and p.id = r.product_id
  )
  select jsonb_build_object(
      'customerId', p_customer,
      'asOf', (select as_of from anchor),
      'limit', p_limit,
      'total', (select count(*) from public.orders o where o.org_id = p_org and o.customer_id = p_customer),
      'orders', coalesce(jsonb_agg(p.dto order by p.created_at desc, p.id desc) filter (where p.id is not null), '[]'::jsonb),
      'hasMore', count(*) > p_limit
    ),
    coalesce(bool_and(p.is_valid), true)
  into v_result, v_valid
  from projected p;

  if not coalesce(v_valid, false) then raise exception 'INTERNAL_ERROR'; end if;
  return v_result;
end;
$$;

revoke all on function public.ambassadors_local_portal_order_history_page(text, text, integer, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.ambassadors_local_portal_order_history_page(text, text, integer, timestamptz, uuid)
  to service_role;

notify pgrst, 'reload schema';
