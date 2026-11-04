-- Bounded, source-backed Dew Edit analytics.  The existing skincare overview
-- remains unchanged; this RPC keeps exact aggregates separate from receipt rows.
set local search_path = pg_catalog, public;

create index if not exists idx_skincare_analytics_receipts_page
  on public.action_receipts(org_id, created_at desc, id desc);
create index if not exists idx_skincare_analytics_recommendations
  on public.recommendation_sets(org_id, customer_id, generated_at desc, id desc);

create or replace function public.ambassadors_skincare_analytics_page(
  p_org text,
  p_actor text,
  p_limit integer default 6,
  p_as_of timestamptz default null,
  p_scenario_started_at timestamptz default null,
  p_after_timestamp timestamptz default null,
  p_after_id uuid default null
) returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_scenario_started_at timestamptz;
  v_campaign_id text;
  v_as_of timestamptz := coalesce(p_as_of, statement_timestamp());
  v_receipts jsonb;
  v_total integer;
  v_has_more boolean;
  v_next_timestamp timestamptz;
  v_next_id uuid;
  v_audience jsonb;
  v_totals jsonb;
  v_days jsonb;
begin
  if p_org is distinct from 'northline'
     or p_actor is null
     or p_actor not in ('operator_demo', 'manager_demo') then
    raise exception 'UNAUTHORIZED';
  end if;
  if p_limit is null or p_limit not between 1 and 20
     or (p_after_timestamp is null) <> (p_after_id is null)
     or (p_after_timestamp is null and (p_as_of is not null or p_scenario_started_at is not null))
     or (p_after_timestamp is not null and (p_as_of is null or p_scenario_started_at is null)) then
    raise exception 'INVALID_INPUT';
  end if;
  if v_as_of > statement_timestamp() then
    raise exception 'INVALID_INPUT';
  end if;

  select s.started_at, s.campaign_id
    into v_scenario_started_at, v_campaign_id
    from ambassadors_skincare.scenario s
   where s.org_id = p_org;
  if not found then raise exception 'NOT_CONFIGURED'; end if;
  if p_scenario_started_at is not null and p_scenario_started_at is distinct from v_scenario_started_at then
    raise exception 'INVALID_INPUT';
  end if;
  if v_scenario_started_at > v_as_of
     or p_after_timestamp is not null and (p_after_timestamp < v_scenario_started_at or p_after_timestamp > v_as_of) then
    raise exception 'INVALID_INPUT';
  end if;

  with audience as (
    select
      count(*) filter (where c.beauty is not null)::integer as total,
      count(*) filter (where c.beauty @> '{"vipEarlyAccess":true}'::jsonb)::integer as vip,
      count(*) filter (where c.beauty is not null and c.segment = 'new'
        and not coalesce((c.beauty->>'vipEarlyAccess')::boolean, false))::integer as new_count,
      count(*) filter (where c.beauty is not null and c.segment <> 'new'
        and not coalesce((c.beauty->>'vipEarlyAccess')::boolean, false))::integer as returning_count,
      count(*) filter (where c.beauty is not null and c.consented and exists (
        select 1
          from public.products p
         where p.org_id = p_org
           and p.beauty->'launch'->>'campaignId' = v_campaign_id
           and p.beauty->'launch'->>'earlyAccessAt' is not null
           and p.beauty->'launch'->>'publicReleaseAt' is not null
           and (p.beauty->'launch'->>'publicReleaseAt')::timestamptz > (p.beauty->'launch'->>'earlyAccessAt')::timestamptz
           and v_as_of >= (p.beauty->'launch'->>'earlyAccessAt')::timestamptz
           and (v_as_of >= (p.beauty->'launch'->>'publicReleaseAt')::timestamptz
             or c.beauty @> '{"vipEarlyAccess":true}'::jsonb)
      ))::integer as eligible
    from public.customers c
   where c.org_id = p_org
  )
  select jsonb_build_object(
    'total', total,
    'vip', vip,
    'returning', returning_count,
    'new', new_count,
    'eligible', eligible
  ) into v_audience
  from audience;

  with canonical as (
    select o.id as order_id,
           o.customer_id,
           o.product_id,
           p.name as product_name,
           o.total_cents,
           r.id as receipt_id,
           r.run_id,
           r.created_at as completed_at,
           o.created_at as order_created_at,
           attribution.campaign_id,
           attribution.generated_at,
           recovery.receipt_id is not null as recovery
      from public.orders o
      join public.action_receipts r
        on r.org_id = p_org
       and r.order_id = o.id
       and r.run_id = o.run_id
      join public.agent_runs run
        on run.org_id = p_org
       and run.id = o.run_id
       and run.customer_id = o.customer_id
       and run.state = 'completed'
       and run.receipt_id = r.id
      join public.products p
        on p.org_id = p_org
       and p.id = o.product_id
      left join lateral (
        select rs.campaign_id, rs.generated_at
          from public.recommendation_sets rs
          join public.campaigns c
            on c.org_id = p_org
           and c.id = rs.campaign_id
         where rs.org_id = p_org
           and rs.customer_id = o.customer_id
           and rs.generated_at <= o.created_at
           and c.status = 'sent'
           and c.launched_at is not null
           and c.launched_at <= o.created_at
           and exists (
             select 1
               from jsonb_array_elements(coalesce(rs.ranked_products, '[]'::jsonb)) item
              where item->>'productId' = o.product_id
           )
         order by rs.generated_at desc, rs.id desc
         limit 1
      ) attribution on true
      left join lateral (
        select r2.redemption_receipt_id as receipt_id
          from ambassadors_local_recovery.offers r2
          join ambassadors_local_recovery.cases rc
            on rc.org_id = p_org
           and rc.id = r2.case_id
           and rc.customer_id = o.customer_id
           and r2.product_id = o.product_id
         where r2.org_id = p_org
           and r2.customer_id = o.customer_id
           and r2.status = 'redeemed'
           and r2.redemption_order_id = o.id
           and r2.redemption_receipt_id = r.id
           and r2.redemption_receipt_id is not null
         limit 1
      ) recovery on true
     where o.org_id = p_org
       and o.status = 'simulated_completed'
       and o.simulated
       and r.kind in ('simulated_order', 'simulated_store_fulfillment')
       and r.dto->>'id' = r.id::text
       and r.dto->>'runId' = o.run_id::text
       and r.dto->>'productId' = o.product_id
       and r.dto->>'totalCents' = o.total_cents::text
       and r.dto->>'kind' = r.kind
       and r.dto->>'status' = 'completed'
       and r.dto->>'simulated' = 'true'
       and r.created_at >= v_scenario_started_at
       and r.created_at <= v_as_of
  ), counts as (
    select count(*)::integer as completed_orders,
           coalesce(sum(total_cents), 0)::bigint as revenue_cents,
           count(*) filter (where campaign_id is not null)::integer as linked_orders,
           coalesce(sum(total_cents) filter (where campaign_id is not null), 0)::bigint as linked_revenue_cents,
           count(*) filter (where campaign_id is null)::integer as other_orders,
           coalesce(sum(total_cents) filter (where campaign_id is null), 0)::bigint as other_revenue_cents,
           count(distinct receipt_id) filter (where recovery)::integer as recovery_orders,
           coalesce(sum(total_cents) filter (where recovery), 0)::bigint as recovery_revenue_cents
      from canonical
  ), seed_history as (
    select count(*)::integer as seed_history_orders
      from public.orders o
      join public.action_receipts r
        on r.org_id = p_org
       and r.order_id = o.id
       and r.run_id = o.run_id
      join public.agent_runs run
        on run.org_id = p_org
       and run.id = o.run_id
       and run.customer_id = o.customer_id
       and run.state = 'completed'
       and run.receipt_id = r.id
     where o.org_id = p_org
       and o.status = 'simulated_completed'
       and o.simulated
       and r.kind in ('simulated_order', 'simulated_store_fulfillment')
       and r.dto->>'id' = r.id::text
       and r.dto->>'runId' = o.run_id::text
       and r.dto->>'productId' = o.product_id
       and r.dto->>'totalCents' = o.total_cents::text
       and r.dto->>'kind' = r.kind
       and r.dto->>'status' = 'completed'
       and r.dto->>'simulated' = 'true'
       and r.created_at < v_scenario_started_at
       and r.created_at <= v_as_of
  ), attempts as (
    select count(*) filter (where run.created_at >= v_scenario_started_at and run.created_at <= v_as_of)::integer as total_attempts,
           count(*) filter (where run.created_at >= v_scenario_started_at and run.created_at <= v_as_of
             and run.state = 'completed'
             and exists (
               select 1
                 from public.orders completed_order
                 join public.action_receipts completed_receipt
                   on completed_receipt.org_id = p_org
                  and completed_receipt.order_id = completed_order.id
                  and completed_receipt.run_id = completed_order.run_id
                where completed_order.org_id = p_org
                  and completed_order.run_id = run.id
                  and completed_order.customer_id = run.customer_id
                  and completed_order.status = 'simulated_completed'
                  and completed_order.simulated
                  and completed_receipt.id = run.receipt_id
                  and completed_receipt.kind in ('simulated_order', 'simulated_store_fulfillment')
                  and completed_receipt.created_at >= v_scenario_started_at
                  and completed_receipt.created_at <= v_as_of
                  and completed_receipt.dto->>'id' = completed_receipt.id::text
                  and completed_receipt.dto->>'runId' = run.id::text
                  and completed_receipt.dto->>'productId' = completed_order.product_id
                  and completed_receipt.dto->>'totalCents' = completed_order.total_cents::text
                  and completed_receipt.dto->>'kind' = completed_receipt.kind
                  and completed_receipt.dto->>'status' = 'completed'
                  and completed_receipt.dto->>'simulated' = 'true'
             ))::integer as completed_attempts
      from public.agent_runs run
     where run.org_id = p_org
       and run.task like 'Simulated purchase:%'
  ), resolved as (
    select count(*)::integer as resolved_cases
      from public.human_cases c
     where c.org_id = p_org
       and c.state = 'resolved'
       and c.resolved_at >= v_scenario_started_at
       and c.resolved_at <= v_as_of
  ), reuses as (
    select count(*)::integer as playbook_reuses
      from public.agent_events e
     where e.org_id = p_org
       and e.event_type = 'playbook_reused'
       and e.created_at >= v_scenario_started_at
       and e.created_at <= v_as_of
  )
  select jsonb_build_object(
    'completedOrders', counts.completed_orders,
    'revenueCents', counts.revenue_cents,
    'linkedOrders', counts.linked_orders,
    'linkedRevenueCents', counts.linked_revenue_cents,
    'otherOrders', counts.other_orders,
    'otherRevenueCents', counts.other_revenue_cents,
    'recoveryOrders', counts.recovery_orders,
    'recoveryRevenueCents', counts.recovery_revenue_cents,
    'resolvedCases', resolved.resolved_cases,
    'playbookReuses', reuses.playbook_reuses,
    'seedHistoryOrders', seed_history.seed_history_orders,
    'totalAttempts', attempts.total_attempts,
    'completedAttempts', attempts.completed_attempts
  ) into v_totals
  from counts, seed_history, attempts, resolved, reuses;

  with canonical as (
    select r.id as receipt_id, r.created_at as completed_at, o.total_cents
      from public.orders o
      join public.action_receipts r
        on r.org_id = p_org and r.order_id = o.id and r.run_id = o.run_id
      join public.agent_runs run
        on run.org_id = p_org and run.id = o.run_id and run.customer_id = o.customer_id
       and run.state = 'completed' and run.receipt_id = r.id
     where o.org_id = p_org and o.status = 'simulated_completed' and o.simulated
       and r.kind in ('simulated_order', 'simulated_store_fulfillment')
       and r.dto->>'id' = r.id::text and r.dto->>'runId' = o.run_id::text
       and r.dto->>'productId' = o.product_id
       and r.dto->>'totalCents' = o.total_cents::text
       and r.dto->>'kind' = r.kind and r.dto->>'status' = 'completed'
       and r.dto->>'simulated' = 'true'
       and r.created_at >= v_scenario_started_at and r.created_at <= v_as_of
  ), days as (
    select generate_series(
      date_trunc('day', v_as_of at time zone 'UTC') - interval '6 days',
      date_trunc('day', v_as_of at time zone 'UTC'),
      interval '1 day'
    ) as day
  ), daily as (
    select d.day,
           count(c.receipt_id)::integer as orders,
           coalesce(sum(c.total_cents), 0)::bigint as revenue_cents
      from days d
      left join canonical c on (c.completed_at at time zone 'UTC')::date = d.day::date
     group by d.day
  )
  select jsonb_agg(jsonb_build_object(
           'date', to_char(day, 'YYYY-MM-DD'),
           'orders', orders,
           'revenueCents', revenue_cents
         ) order by day)
    into v_days
    from daily;

  with page_candidates as (
    select o.id as order_id, o.customer_id, o.product_id, o.total_cents,
           o.created_at as order_created_at, r.id as receipt_id, r.run_id,
           r.created_at as completed_at
      from public.orders o
      join public.action_receipts r
        on r.org_id = p_org and r.order_id = o.id and r.run_id = o.run_id
      join public.agent_runs run
        on run.org_id = p_org and run.id = o.run_id and run.customer_id = o.customer_id
       and run.state = 'completed' and run.receipt_id = r.id
     where o.org_id = p_org and o.status = 'simulated_completed' and o.simulated
       and r.kind in ('simulated_order', 'simulated_store_fulfillment')
       and r.dto->>'id' = r.id::text and r.dto->>'runId' = o.run_id::text
       and r.dto->>'productId' = o.product_id
       and r.dto->>'totalCents' = o.total_cents::text
       and r.dto->>'kind' = r.kind and r.dto->>'status' = 'completed'
       and r.dto->>'simulated' = 'true'
       and r.created_at >= v_scenario_started_at and r.created_at <= v_as_of
       and (p_after_timestamp is null or (r.created_at, r.id) < (p_after_timestamp, p_after_id))
     order by r.created_at desc, r.id desc
     limit p_limit + 1
  ), page_rows as (
    select pc.order_id, pc.product_id, p.name as product_name, pc.total_cents,
           pc.receipt_id, pc.run_id, pc.completed_at,
           attribution.campaign_id, attribution.generated_at
      from page_candidates pc
      join public.products p on p.org_id = p_org and p.id = pc.product_id
      left join lateral (
        select rs.campaign_id, rs.generated_at
          from public.recommendation_sets rs
          join public.campaigns c on c.org_id = p_org and c.id = rs.campaign_id
         where rs.org_id = p_org and rs.customer_id = pc.customer_id and rs.generated_at <= pc.order_created_at
           and c.status = 'sent' and c.launched_at is not null and c.launched_at <= pc.order_created_at
           and exists (select 1 from jsonb_array_elements(coalesce(rs.ranked_products, '[]'::jsonb)) item where item->>'productId' = pc.product_id)
         order by rs.generated_at desc, rs.id desc limit 1
      ) attribution on true
  ), picked as (
    select * from page_rows order by completed_at desc, receipt_id desc limit p_limit
  )
  select coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'id', receipt_id,
             'runId', run_id,
             'productId', product_id,
             'productName', product_name,
             'totalCents', total_cents,
             'completedAt', completed_at,
             'offer', case when campaign_id is null then null else jsonb_build_object('campaignId', campaign_id, 'generatedAt', generated_at) end
           )) order by completed_at desc, receipt_id desc
         ), '[]'::jsonb),
         (select count(*) > p_limit from page_rows),
         case when (select count(*) > p_limit from page_rows)
           then (select completed_at from picked order by completed_at asc, receipt_id asc limit 1) end,
         case when (select count(*) > p_limit from page_rows)
           then (select receipt_id from picked order by completed_at asc, receipt_id asc limit 1) end,
         (v_totals->>'completedOrders')::integer
    into v_receipts, v_has_more, v_next_timestamp, v_next_id, v_total
    from picked;

  return jsonb_build_object(
    'asOf', v_as_of,
    'scenarioStartedAt', v_scenario_started_at,
    'audience', v_audience,
    'totals', v_totals,
    'days', coalesce(v_days, '[]'::jsonb),
    'receipts', jsonb_build_object(
      'items', v_receipts,
      'total', v_total,
      'nextCursor', case when v_has_more then jsonb_build_object('createdAt', v_next_timestamp, 'id', v_next_id) else null end,
      'limit', p_limit
    )
  );
end;
$$;

revoke all on function public.ambassadors_skincare_analytics_page(text, text, integer, timestamptz, timestamptz, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.ambassadors_skincare_analytics_page(text, text, integer, timestamptz, timestamptz, timestamptz, uuid)
  to service_role;

notify pgrst, 'reload schema';
