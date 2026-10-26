-- Serialize recommendation preview persistence with campaign launch. Both paths
-- lock the campaign row, so a preview either commits before launch or is rejected.
create or replace function public.ambassadors_save_recommendation_set(
  p_org text,
  p_actor text,
  p_campaign_id text,
  p_customer_id text,
  p_generated_at timestamptz,
  p_provenance jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_campaign_status text;
  v_customer_consented boolean;
  v_saved_at timestamptz;
begin
  if p_org is distinct from 'northline'
     or (p_actor is distinct from 'operator_demo' and p_actor is distinct from 'manager_demo') then
    raise exception using message = 'UNAUTHORIZED', detail = 'Campaign preview is restricted to Northline staff.';
  end if;
  if coalesce(trim(p_campaign_id), '') = '' or coalesce(trim(p_customer_id), '') = ''
     or p_generated_at is null or jsonb_typeof(p_provenance) is distinct from 'array' then
    raise exception using message = 'INVALID_INPUT', detail = 'Campaign, customer, timestamp, and ranked provenance are required.';
  end if;

  select c.status into v_campaign_status
    from public.campaigns c
   where c.org_id = p_org and c.id = p_campaign_id
   for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Campaign not found.';
  end if;
  if v_campaign_status <> 'draft' then
    raise exception using message = 'CONFLICT', detail = 'A launched campaign cannot be previewed again.';
  end if;

  select c.consented into v_customer_consented
    from public.customers c
   where c.org_id = p_org and c.id = p_customer_id;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Customer not found.';
  end if;
  if v_customer_consented is distinct from true then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer is not eligible for this campaign.';
  end if;

  insert into public.recommendation_sets(
    org_id, campaign_id, customer_id, ranked_products, generated_at
  ) values (
    p_org, p_campaign_id, p_customer_id, p_provenance, p_generated_at
  )
  on conflict (org_id, campaign_id, customer_id) do update
    set ranked_products = excluded.ranked_products,
        generated_at = excluded.generated_at
  returning generated_at into v_saved_at;

  return jsonb_build_object('generatedAt', v_saved_at);
end;
$$;

comment on function public.ambassadors_save_recommendation_set(text, text, text, text, timestamptz, jsonb) is
  'Persists a preview only while the campaign is draft and returns the saved generatedAt timestamp.';

revoke all on function public.ambassadors_save_recommendation_set(text, text, text, text, timestamptz, jsonb) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.ambassadors_save_recommendation_set(text, text, text, text, timestamptz, jsonb) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.ambassadors_save_recommendation_set(text, text, text, text, timestamptz, jsonb) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ambassadors_save_recommendation_set(text, text, text, text, timestamptz, jsonb) to service_role';
  end if;
end;
$$;
