create unique index if not exists recommendation_sets_org_campaign_customer_idx
  on recommendation_sets(org_id, campaign_id, customer_id);

create or replace function public.ambassadors_launch(p_org text, p_actor text, p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_campaign_id text;
  v_idempotency_key text;
  v_request jsonb;
  v_replay jsonb;
  v_response jsonb;
  v_campaign campaigns%rowtype;
  v_customer record;
  v_event_id uuid;
  v_event_ids uuid[] := array[]::uuid[];
  v_customer_count integer := 0;
  v_target_count integer := 0;
  v_preview_count integer := 0;
begin
  if p_org is distinct from 'northline'
    or (p_actor is distinct from 'operator_demo' and p_actor is distinct from 'manager_demo') then
    raise exception using message = 'UNAUTHORIZED';
  end if;
  if jsonb_typeof(p_payload) <> 'object'
    or nullif(trim(p_payload ->> 'campaignId'), '') is null
    or nullif(trim(p_payload ->> 'idempotencyKey'), '') is null then
    raise exception using message = 'INVALID_INPUT';
  end if;

  v_campaign_id := trim(p_payload ->> 'campaignId');
  v_idempotency_key := trim(p_payload ->> 'idempotencyKey');
  v_request := jsonb_build_object('campaignId', v_campaign_id);
  v_replay := public.ambassadors_mutation_replay(p_org, 'campaign_launch', v_idempotency_key, v_request);
  if v_replay is not null then
    return v_replay;
  end if;

  select * into v_campaign
  from campaigns
  where org_id = p_org and id = v_campaign_id
  for update;
  if not found then
    raise exception using message = 'NOT_FOUND';
  end if;
  if v_campaign.status <> 'draft' then
    raise exception using message = 'CONFLICT';
  end if;

  select count(*) into v_target_count
  from customers
  where org_id = p_org and consented;
  select count(*) into v_preview_count
  from customers c
  join recommendation_sets r
    on r.org_id = c.org_id and r.customer_id = c.id and r.campaign_id = v_campaign_id
  where c.org_id = p_org and c.consented;
  if v_target_count <> v_preview_count then
    raise exception using message = 'CONFLICT', detail = 'Preview each targeted customer before launch';
  end if;

  update campaigns
  set status = 'sent', launched_at = now()
  where org_id = p_org and id = v_campaign_id;

  v_event_id := public.ambassadors_emit_event(
    p_org, null, 'campaign_launched', case when p_actor = 'operator_demo' then 'operator' else 'manager' end, 'ok', 'campaign.launch', null, null,
    'Campaign launched for the demo customer set.', jsonb_build_object('campaignId', v_campaign_id, 'actorId', p_actor)
  );
  v_event_ids := array_append(v_event_ids, v_event_id);

  for v_customer in
    select c.id as customer_id, r.id as recommendation_set_id,
      (
        select coalesce(jsonb_agg(item.product->>'productId' order by item.ordinality), '[]'::jsonb)
        from jsonb_array_elements(r.ranked_products) with ordinality as item(product, ordinality)
      ) as product_ids
    from customers c
    join recommendation_sets r
      on r.org_id = c.org_id and r.customer_id = c.id and r.campaign_id = v_campaign_id
    where c.org_id = p_org and c.consented
    order by c.id
  loop
    v_event_id := public.ambassadors_emit_event(
      p_org, null, 'offer_personalized', 'brand_agent', 'ok', 'campaign.personalize', null, null,
      'Personalized campaign offer prepared.', jsonb_build_object(
        'campaignId', v_campaign_id,
        'customerId', v_customer.customer_id,
        'recommendationSetId', v_customer.recommendation_set_id,
        'productIds', v_customer.product_ids
      )
    );
    v_event_ids := array_append(v_event_ids, v_event_id);
    v_customer_count := v_customer_count + 1;
  end loop;

  v_response := jsonb_build_object(
    'campaignId', v_campaign_id,
    'eventIds', to_jsonb(v_event_ids),
    'customersTargeted', v_customer_count,
    'simulated', true
  );
  perform public.ambassadors_save_mutation(p_org, 'campaign_launch', v_idempotency_key, v_request, v_response);
  return v_response;
end;
$$;

revoke all on function public.ambassadors_launch(text, text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.ambassadors_launch(text, text, jsonb) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.ambassadors_launch(text, text, jsonb) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ambassadors_launch(text, text, jsonb) to service_role';
  end if;
end $$;

create or replace function public.ambassadors_dashboard_metrics(p_org text)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
  select jsonb_build_object(
    'totalRequests', (select count(*) from public.agent_runs where org_id = p_org),
    'completedOutcomes', (select count(*) from public.agent_runs where org_id = p_org and state = 'completed'),
    'orders', (select count(*) from public.orders where org_id = p_org and status = 'simulated_completed'),
    'escalations', (select count(*) from public.human_cases where org_id = p_org),
    'operatorMinutes', coalesce((
      select sum(duration_minutes) from public.human_interventions where org_id = p_org
    ), 0),
    'automatedPlaybookReuses', (
      select count(*) from public.agent_events where org_id = p_org and event_type = 'playbook_reused'
    ),
    'a2aRequests', (select count(*) from public.agent_messages where org_id = p_org),
    'topFailureCodes', (
      select coalesce(jsonb_agg(
        jsonb_build_object('code', ranked.failure_code, 'count', ranked.failure_count)
        order by ranked.failure_count desc, ranked.failure_code
      ), '[]'::jsonb)
      from (
        select failure_code, count(*) as failure_count
        from public.human_cases
        where org_id = p_org
        group by failure_code
        order by count(*) desc, failure_code
        limit 5
      ) as ranked
    ),
    'dataMode', 'live_demo'
  );
$$;

revoke all on function public.ambassadors_dashboard_metrics(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.ambassadors_dashboard_metrics(text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.ambassadors_dashboard_metrics(text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ambassadors_dashboard_metrics(text) to service_role';
  end if;
end $$;
