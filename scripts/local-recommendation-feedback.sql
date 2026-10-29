-- Explicit customer votes. Local-only state; no model, message, profile or purchase effect.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then raise exception 'Recommendation feedback requires the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_feedback;
revoke all on schema ambassadors_local_feedback from public,anon,authenticated;
grant usage on schema ambassadors_local_feedback to service_role;
create table if not exists ambassadors_local_feedback.revisions(
  customer_id text primary key references public.customers(id) on delete cascade,org_id text not null,
  revision integer not null default 0 check(revision>=0)
);
create table if not exists ambassadors_local_feedback.votes(
  customer_id text not null references public.customers(id) on delete cascade,org_id text not null,
  product_id text not null references public.products(id) on delete cascade,
  value text not null check(value in ('more_like_this','not_for_me')),
  updated_at timestamptz not null default clock_timestamp(),primary key(customer_id,product_id)
);
create table if not exists ambassadors_local_feedback.commands(
  org_id text not null,customer_id text not null references public.customers(id) on delete cascade,key text not null,
  fingerprint text not null,response_json jsonb not null,created_at timestamptz not null default clock_timestamp(),
  primary key(org_id,customer_id,key)
);
create or replace function ambassadors_local_feedback.immutable_command() returns trigger language plpgsql set search_path=pg_catalog as $$
begin raise exception 'CONFLICT';end $$;
drop trigger if exists feedback_command_immutable on ambassadors_local_feedback.commands;
create trigger feedback_command_immutable before update on ambassadors_local_feedback.commands for each row execute function ambassadors_local_feedback.immutable_command();
do $$ declare v_table text;begin
  foreach v_table in array array['revisions','votes','commands'] loop
    execute format('alter table ambassadors_local_feedback.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_feedback.%I from public,anon,authenticated',v_table);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_feedback' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_feedback.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
grant select,insert,update on ambassadors_local_feedback.revisions to service_role;
grant select,insert,update,delete on ambassadors_local_feedback.votes to service_role;
grant select,insert on ambassadors_local_feedback.commands to service_role;
create or replace function ambassadors_local_feedback.workspace(p_org text,p_customer text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,public as $$
  select jsonb_build_object('customerId',p_customer,'revision',coalesce((select r.revision from ambassadors_local_feedback.revisions r where r.org_id=p_org and r.customer_id=p_customer),0),
    'feedback',coalesce((select jsonb_agg(jsonb_build_object('productId',v.product_id,'productName',p.name,'value',v.value,'updatedAt',v.updated_at) order by v.updated_at desc,v.product_id)
      from ambassadors_local_feedback.votes v join public.products p on p.id=v.product_id and p.org_id=v.org_id where v.org_id=p_org and v.customer_id=p_customer),'[]'::jsonb));
$$;
create or replace function public.ambassadors_local_recommendation_feedback_get(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_org is distinct from 'northline' or p_actor is null or p_customer is null
    or (p_actor not in ('operator_demo','manager_demo') and p_actor<>p_customer) then raise exception 'UNAUTHORIZED';end if;
  if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
  return ambassadors_local_feedback.workspace(p_org,p_customer);
end $$;
create or replace function public.ambassadors_local_recommendation_feedback_set(p_org text,p_actor text,p_product text,p_value text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_fingerprint text;v_command ambassadors_local_feedback.commands%rowtype;v_customer public.customers%rowtype;
  v_revision integer;v_value text;v_changed boolean;v_result jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where id=p_actor and org_id=p_org) then raise exception 'UNAUTHORIZED';end if;
  if p_product is null or p_value is null or p_value not in ('more_like_this','not_for_me','clear') or p_expected_revision is null or p_expected_revision<0
    or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key) then raise exception 'INVALID_INPUT';end if;
  v_fingerprint:=encode(public.digest(jsonb_build_object('customerId',p_actor,'productId',p_product,'value',p_value,'expectedRevision',p_expected_revision)::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('recommendation-feedback:'||p_org||':'||p_actor||':'||p_key,0));
  select * into v_command from ambassadors_local_feedback.commands where org_id=p_org and customer_id=p_actor and key=p_key;
  if found then
    if v_command.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;
    return v_command.response_json;
  end if;
  select * into v_customer from public.customers where id=p_actor and org_id=p_org for update;
  if not found then raise exception 'UNAUTHORIZED';end if;
  if not v_customer.consented then raise exception 'CONSENT_REQUIRED';end if;
  if not exists(select 1 from public.products where id=p_product and org_id=p_org) then raise exception 'NOT_FOUND';end if;
  insert into ambassadors_local_feedback.revisions(customer_id,org_id) values(p_actor,p_org) on conflict(customer_id) do nothing;
  select revision into v_revision from ambassadors_local_feedback.revisions where customer_id=p_actor and org_id=p_org for update;
  if v_revision is distinct from p_expected_revision then raise exception 'CONFLICT';end if;
  select value into v_value from ambassadors_local_feedback.votes where customer_id=p_actor and product_id=p_product and org_id=p_org;
  v_changed:=v_value is distinct from case when p_value='clear' then null else p_value end;
  if v_changed then
    -- All task writers use customer first. No task locks or agent bootstrap here.
    perform 1 from public.customer_agents where org_id=p_org and customer_id=p_actor for update;
    if p_value='clear' then delete from ambassadors_local_feedback.votes where customer_id=p_actor and product_id=p_product and org_id=p_org;
    else insert into ambassadors_local_feedback.votes(customer_id,org_id,product_id,value) values(p_actor,p_org,p_product,p_value)
      on conflict(customer_id,product_id) do update set value=excluded.value,updated_at=clock_timestamp();end if;
    update ambassadors_local_feedback.revisions set revision=revision+1 where customer_id=p_actor and org_id=p_org;
    update public.customer_agents set brain_revision=brain_revision+1 where org_id=p_org and customer_id=p_actor;
    perform public.ambassadors_emit_event(p_org,null,'recommendation_feedback_saved','customer','ok','recommendations.feedback',null,null,
      'Explicit recommendation feedback was saved.',jsonb_build_object('customerId',p_actor,'productId',p_product,'revision',v_revision+1));
  end if;
  v_result:=ambassadors_local_feedback.workspace(p_org,p_actor);
  insert into ambassadors_local_feedback.commands(org_id,customer_id,key,fingerprint,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_result);
  return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_feedback from public,anon,authenticated;
grant execute on function ambassadors_local_feedback.workspace(text,text) to service_role;
revoke all on function public.ambassadors_local_recommendation_feedback_get(text,text,text),public.ambassadors_local_recommendation_feedback_set(text,text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_recommendation_feedback_get(text,text,text),public.ambassadors_local_recommendation_feedback_set(text,text,text,text,integer,text) to service_role;
-- Trusted-server customer scoping only; canonical A2A guards own execution authority.
create or replace function public.ambassadors_local_a2a_feedback_get(p_org text,p_customer text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_org is distinct from 'northline' or p_customer is null then raise exception 'UNAUTHORIZED';end if;
  perform 1 from public.customers where org_id=p_org and id=p_customer and consented for share;
  if not found then raise exception 'UNAUTHORIZED';end if;
  return ambassadors_local_feedback.workspace(p_org,p_customer);
end $$;

-- Local-only finalization extension; keep canonical response validation intact.
create or replace function public.ambassadors_a2a_proposals_valid(
  p_org text, p_customer text, p_input jsonb, p_response jsonb
) returns boolean
language plpgsql stable security invoker
set search_path = public, extensions, pg_temp
as $$
declare
  v_budget integer;
  v_proposals jsonb;
begin
  -- Customer SHARE lock is acquired by canonical advance before this call.
  if current_setting('transaction_isolation') <> 'read committed' then return false; end if;
  if jsonb_typeof(p_response) is distinct from 'object'
     or (p_response - array['proposals','requiresCustomerApproval','simulated']) <> '{}'::jsonb
     or p_response->'requiresCustomerApproval' is distinct from 'true'::jsonb
     or p_response->'simulated' is distinct from 'true'::jsonb
     or jsonb_typeof(p_response->'proposals') is distinct from 'array' then
    return false;
  end if;
  v_proposals := p_response->'proposals';
  if jsonb_array_length(v_proposals) > 3 then return false; end if;
  select c.budget_cents into v_budget from public.customers c
   where c.org_id = p_org and c.id = p_customer and c.consented;
  if not found then return false; end if;
  if (p_input->>'budgetCents')::integer > v_budget then return false; end if;
  if exists (
    select 1 from jsonb_array_elements(v_proposals) e(item)
     where jsonb_typeof(e.item) is distinct from 'object'
        or (e.item - array['productId','priceCents','rationale']) <> '{}'::jsonb
        or jsonb_typeof(e.item->'productId') is distinct from 'string'
        or coalesce(length(e.item->>'productId'), 0) not between 1 and 100
        or jsonb_typeof(e.item->'priceCents') is distinct from 'number'
        or coalesce(e.item->>'priceCents','') !~ '^[1-9][0-9]{0,7}$'
        or jsonb_typeof(e.item->'rationale') is distinct from 'string'
        or length(coalesce(e.item->>'rationale','')) not between 1 and 300
        or not exists (
          select 1 from public.products p
           where p.org_id = p_org and p.id = e.item->>'productId'
             and p.price_cents = case when coalesce(e.item->>'priceCents','') ~ '^[1-9][0-9]{0,7}$'
               then (e.item->>'priceCents')::integer else -1 end
             and p.price_cents <= (p_input->>'budgetCents')::integer
             and p.price_cents <= v_budget
             and exists (select 1 from public.inventory i
               where i.org_id = p_org and i.product_id = p.id and i.qty > 0)
        )
  ) then return false; end if;
  if (select count(distinct e.item->>'productId') from jsonb_array_elements(v_proposals) e(item))
       <> jsonb_array_length(v_proposals) then
    return false;
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_proposals) e(item)
      join ambassadors_local_feedback.votes v on v.product_id = e.item->>'productId'
     where v.org_id = p_org and v.customer_id = p_customer and v.value = 'not_for_me'
  ) then return false; end if;
  return true;
end;
$$;
revoke all on function public.ambassadors_local_a2a_feedback_get(text,text),public.ambassadors_a2a_proposals_valid(text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_a2a_feedback_get(text,text),public.ambassadors_a2a_proposals_valid(text,text,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
