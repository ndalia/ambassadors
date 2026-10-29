begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Local context storage requires the isolated workspace database'; end if;
end $$;
create schema if not exists ambassadors_local_context;
revoke all on schema ambassadors_local_context from public,anon,authenticated;
grant usage on schema ambassadors_local_context to service_role;
create table if not exists ambassadors_local_context.profiles (
  customer_id text primary key references public.customers(id) on delete cascade,
  org_id text not null, notes text not null default '', revision integer not null default 1,
  source text not null, updated_at timestamptz not null default clock_timestamp()
);
alter table ambassadors_local_context.profiles add column if not exists message_preference text not null default 'proactive'
  check(message_preference in ('proactive','transactional','none'));
create table if not exists ambassadors_local_context.mutations (
  org_id text not null, actor_id text not null, key text not null, fingerprint text not null,
  customer_id text not null references public.customers(id) on delete cascade,
  primary key(org_id,actor_id,key)
);
alter table ambassadors_local_context.profiles enable row level security;
alter table ambassadors_local_context.mutations enable row level security;
revoke all on all tables in schema ambassadors_local_context from public,anon,authenticated;
grant select,insert,update on all tables in schema ambassadors_local_context to service_role;
do $$ declare t text; begin
  foreach t in array array['profiles','mutations'] loop
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_context' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_context.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;

create or replace function public.ambassadors_local_context_get(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c public.customers%rowtype; x ambassadors_local_context.profiles%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and p_actor<>p_customer) then raise exception 'UNAUTHORIZED'; end if;
  select * into c from public.customers where id=p_customer and org_id=p_org;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into x from ambassadors_local_context.profiles where customer_id=p_customer and org_id=p_org;
  return jsonb_build_object('customer',jsonb_build_object('id',c.id,'name',c.name,'segment',c.segment,
    'preferredStyles',to_jsonb(c.preferred_styles),'preferredColors',to_jsonb(c.preferred_colors),'size',c.size,
    'budgetCents',c.budget_cents,'consented',c.consented)||case when c.last_purchased is null then '{}'::jsonb else jsonb_build_object('lastPurchased',c.last_purchased) end,
    'notes',coalesce(x.notes,''),'revision',coalesce(x.revision,0),'updatedAt',coalesce(x.updated_at,c.created_at),'source',coalesce(x.source,'Imported profile'),
    'messagePreference',coalesce(x.message_preference,'proactive'),
    'purchaseHistory',coalesce((select jsonb_agg(jsonb_build_object('orderId',h.id,'productId',h.product_id,'productName',h.product_name,'totalCents',h.total_cents,'purchasedAt',h.created_at) order by h.created_at desc)
      from (select o.id,o.product_id,p.name as product_name,o.total_cents,o.created_at from public.orders o join public.products p on p.id=o.product_id
        where o.org_id=p_org and o.customer_id=p_customer and o.status='simulated_completed' order by o.created_at desc limit 5) h),'[]'::jsonb));
end $$;

create or replace function public.ambassadors_local_context_save(p_org text,p_actor text,p_customer text,p_key text,p_fingerprint text,p_input jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare m ambassadors_local_context.mutations%rowtype; c public.customers%rowtype; x ambassadors_local_context.profiles%rowtype;
  target text; styles text[]; colors text[]; expected integer;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or length(p_key) not between 8 and 160 or p_fingerprint is null or p_fingerprint!~'^[a-f0-9]{64}$'
    or jsonb_typeof(p_input)<>'object' or length(trim(p_input->>'name')) not between 1 and 80
    or length(p_input->>'size') not between 1 and 12 or jsonb_typeof(p_input->'consented')<>'boolean'
    or jsonb_typeof(p_input->'preferredStyles')<>'array' or jsonb_typeof(p_input->'preferredColors')<>'array'
    or jsonb_array_length(p_input->'preferredStyles')>12 or jsonb_array_length(p_input->'preferredColors')>12
    or length(coalesce(p_input->>'notes',''))>2000 or (p_input->>'budgetCents')!~'^[0-9]{1,7}$'
    or (p_input->>'budgetCents')::integer>1000000 then raise exception 'INVALID_INPUT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('context:'||p_org||':'||p_actor||':'||p_key,0));
  select * into m from ambassadors_local_context.mutations where org_id=p_org and actor_id=p_actor and key=p_key;
  if found then
    if m.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
    return m.customer_id;
  end if;
  select coalesce(array_agg(value),'{}'::text[]) into styles from jsonb_array_elements_text(p_input->'preferredStyles');
  select coalesce(array_agg(value),'{}'::text[]) into colors from jsonb_array_elements_text(p_input->'preferredColors');
  if exists(select 1 from unnest(styles||colors) v where length(v) not between 1 and 40) then raise exception 'INVALID_INPUT'; end if;
  if p_customer is null then
    target:='customer-'||gen_random_uuid()::text;
    insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
      values(target,p_org,trim(p_input->>'name'),'new',styles,colors,p_input->>'size',(p_input->>'budgetCents')::integer,(p_input->>'consented')::boolean);
  else
    target:=p_customer;
    select * into c from public.customers where id=target and org_id=p_org for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    select * into x from ambassadors_local_context.profiles where customer_id=target and org_id=p_org for update;
    expected:=coalesce(x.revision,0);
    if coalesce(p_input->>'expectedRevision','')!~'^[0-9]+$' or (p_input->>'expectedRevision')::integer<>expected then raise exception 'CONFLICT'; end if;
    update public.customers set name=trim(p_input->>'name'),preferred_styles=styles,preferred_colors=colors,
      size=p_input->>'size',budget_cents=(p_input->>'budgetCents')::integer,consented=(p_input->>'consented')::boolean where id=target and org_id=p_org;
    update public.customer_agents set brain_revision=brain_revision+1 where customer_id=target and org_id=p_org;
  end if;
  if p_input ? 'messagePreference' and p_input->>'messagePreference' not in ('proactive','transactional','none') then raise exception 'INVALID_INPUT'; end if;
  insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
    values(target,p_org,coalesce(p_input->>'notes',''),1,p_actor,coalesce(p_input->>'messagePreference',x.message_preference,'proactive'))
    on conflict(customer_id) do update set notes=excluded.notes,revision=ambassadors_local_context.profiles.revision+1,source=excluded.source,
      message_preference=excluded.message_preference,updated_at=clock_timestamp();
  insert into ambassadors_local_context.mutations values(p_org,p_actor,p_key,p_fingerprint,target);
  perform public.ambassadors_emit_event(p_org,null,'customer_context_saved',case when p_actor='manager_demo' then 'manager' else 'operator' end,'ok','context.save',null,null,
    'Customer context was saved.',jsonb_build_object('customerId',target));
  return target;
end $$;
create or replace function public.ambassadors_local_context_preference(p_org text,p_actor text,p_preference text,p_key text)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare m ambassadors_local_context.mutations%rowtype; fingerprint text;
begin
  if p_org is distinct from 'northline' or p_actor is null or not exists(select 1 from public.customers where id=p_actor and org_id=p_org) then raise exception 'UNAUTHORIZED'; end if;
  if p_preference is null or p_preference not in ('proactive','transactional','none') or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  fingerprint:='preference:'||p_preference;
  perform pg_advisory_xact_lock(hashtextextended('context:'||p_org||':'||p_actor||':'||p_key,0));
  select * into m from ambassadors_local_context.mutations where org_id=p_org and actor_id=p_actor and key=p_key;
  if found then if m.fingerprint<>fingerprint then raise exception 'CONFLICT'; end if; return p_actor; end if;
  perform 1 from public.customers where id=p_actor and org_id=p_org for update;
  if not found then raise exception 'UNAUTHORIZED'; end if;
  insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
    values(p_actor,p_org,'',1,p_actor,p_preference)
    on conflict(customer_id) do update set message_preference=excluded.message_preference,revision=ambassadors_local_context.profiles.revision+1,
      source=excluded.source,updated_at=clock_timestamp();
  insert into ambassadors_local_context.mutations values(p_org,p_actor,p_key,fingerprint,p_actor);
  perform public.ambassadors_emit_event(p_org,null,'messaging_preference_changed','customer','ok','context.preferences',null,null,
    'The customer changed their messaging preference.',jsonb_build_object('customerId',p_actor,'preference',p_preference));
  return p_actor;
end $$;
revoke all on function public.ambassadors_local_context_get(text,text,text),public.ambassadors_local_context_save(text,text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_context_get(text,text,text),public.ambassadors_local_context_save(text,text,text,text,text,jsonb) to service_role;
revoke all on function public.ambassadors_local_context_preference(text,text,text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_context_preference(text,text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
