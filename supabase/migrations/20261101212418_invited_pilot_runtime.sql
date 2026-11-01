-- Invited single-tenant simulated MVP operational dependency closure.
-- Ported definitions preserve canonical policies and ACLs. Local installers remain guarded.
-- No customer/product seeds, resets, provider calls, backfill or pending-work settlement.

-- BEGIN PORTED local-customer-context.sql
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
-- END PORTED local-customer-context.sql

-- BEGIN PORTED local-recommendation-feedback.sql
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
-- END PORTED local-recommendation-feedback.sql

-- BEGIN PORTED local-zapier-customer-updates.sql
create schema if not exists ambassadors_local_zapier;
revoke all on schema ambassadors_local_zapier from public,anon,authenticated;
grant usage on schema ambassadors_local_zapier to service_role;
create table if not exists ambassadors_local_zapier.receipts(
  id uuid primary key default gen_random_uuid(),org_id text not null,connection text not null default 'zapier_customer_updates' check(connection='zapier_customer_updates'),
  event_id text not null,customer_id text not null references public.customers(id) on delete cascade,fingerprint text not null,
  status text not null check(status in ('applied','ignored_stale','conflict')),
  reason text check(reason in ('SOURCE_EVENT_NOT_NEWER','REVISION_MISMATCH','CONTEXT_CHANGED_AFTER_EVENT','EVENT_TIME_IN_FUTURE')),
  expected_revision integer not null,revision integer not null,applied_fields text[] not null default '{}',
  occurred_at timestamptz(3) not null,received_at timestamptz not null,applied_at timestamptz,
  unique(org_id,connection,event_id),check((status='applied')=(reason is null)),check((status='applied')=(applied_at is not null))
);
create table if not exists ambassadors_local_zapier.watermarks(
  org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  occurred_at timestamptz(3) not null,receipt_id uuid not null references ambassadors_local_zapier.receipts(id),primary key(org_id,customer_id)
);
create index if not exists zapier_receipts_customer_time on ambassadors_local_zapier.receipts(org_id,customer_id,received_at desc);
do $$ declare v_table text;begin
  foreach v_table in array array['receipts','watermarks'] loop
    execute format('alter table ambassadors_local_zapier.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_zapier.%I from public,anon,authenticated',v_table);
    execute format('grant select,insert on ambassadors_local_zapier.%I to service_role',v_table);
    if v_table='watermarks' then execute format('grant update on ambassadors_local_zapier.%I to service_role',v_table);end if;
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_zapier' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_zapier.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
drop trigger if exists zapier_receipts_immutable on ambassadors_local_zapier.receipts;
create trigger zapier_receipts_immutable before update or delete on ambassadors_local_zapier.receipts for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_zapier.dto(p ambassadors_local_zapier.receipts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'eventId',p.event_id,'customerId',p.customer_id,'status',p.status,'reason',p.reason,
    'expectedRevision',p.expected_revision,'revision',p.revision,'appliedFields',to_jsonb(p.applied_fields),
    'occurredAt',p.occurred_at,'receivedAt',p.received_at,'appliedAt',p.applied_at);
$$;
create or replace function public.ambassadors_local_zapier_customer_revision(p_org text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
  return jsonb_build_object('customerId',p_customer,'revision',coalesce((select revision from ambassadors_local_context.profiles where customer_id=p_customer and org_id=p_org),0));
end $$;
create or replace function public.ambassadors_local_zapier_customer_source(p_org text,p_actor text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  v_result:=public.ambassadors_local_zapier_customer_revision(p_org,p_customer);
  return v_result||jsonb_build_object('receipts',coalesce((select jsonb_agg(r.body order by r.received_at desc,r.id)
    from (select ambassadors_local_zapier.dto(saved) as body,saved.received_at,saved.id from ambassadors_local_zapier.receipts saved
      where saved.org_id=p_org and saved.customer_id=p_customer order by saved.received_at desc,saved.id limit 20) r),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_zapier_customer_update(p_org text,p_event_id text,p_customer text,p_occurred_at timestamptz,p_expected_revision integer,p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_customer public.customers%rowtype;v_profile ambassadors_local_context.profiles%rowtype;v_receipt ambassadors_local_zapier.receipts%rowtype;
  v_patch jsonb:='{}';v_key text;v_array jsonb;v_fingerprint text;v_revision integer;v_watermark timestamptz;v_reason text;v_status text;
  v_occurred timestamptz;v_received timestamptz:=clock_timestamp();v_fields text[]:='{}';v_applied timestamptz;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_event_id is null or length(p_event_id) not between 8 and 160 or length(trim(p_event_id))=0 or p_customer is null
    or p_expected_revision is null or p_expected_revision<0 or p_occurred_at is null or not isfinite(p_occurred_at)
    or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
  if p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('preferredStyles','preferredColors','size','budgetCents')) then raise exception 'INVALID_INPUT';end if;
  foreach v_key in array array['preferredStyles','preferredColors'] loop
    if p_patch ? v_key then
      if jsonb_typeof(p_patch->v_key) is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
      if jsonb_array_length(p_patch->v_key)>12 or exists(select 1 from jsonb_array_elements(p_patch->v_key) e where jsonb_typeof(e) is distinct from 'string' or length(trim(e#>>'{}')) not between 1 and 40) then raise exception 'INVALID_INPUT';end if;
      select coalesce(jsonb_agg(lower(trim(e.value)) order by e.ordinality),'[]'::jsonb) into v_array from jsonb_array_elements_text(p_patch->v_key) with ordinality e(value,ordinality);
      v_patch:=v_patch||jsonb_build_object(v_key,v_array);
    end if;
  end loop;
  if p_patch ? 'size' then
    if jsonb_typeof(p_patch->'size') is distinct from 'string' or length(trim(p_patch->>'size')) not between 1 and 12 then raise exception 'INVALID_INPUT';end if;
    v_patch:=v_patch||jsonb_build_object('size',trim(p_patch->>'size'));
  end if;
  if p_patch ? 'budgetCents' then
    if jsonb_typeof(p_patch->'budgetCents') is distinct from 'number' or (p_patch->>'budgetCents')!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;
    if (p_patch->>'budgetCents')::integer>1000000 then raise exception 'INVALID_INPUT';end if;
    v_patch:=v_patch||jsonb_build_object('budgetCents',(p_patch->>'budgetCents')::integer);
  end if;
  v_occurred:=date_trunc('milliseconds',p_occurred_at);
  v_fingerprint:=encode(public.digest(jsonb_build_object('org',p_org,'connection','zapier_customer_updates','eventId',p_event_id,'customerId',p_customer,
    'occurredAt',to_char(v_occurred at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expectedRevision',p_expected_revision,'patch',v_patch)::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('zapier-event:'||p_org||':'||p_event_id,0));
  select * into v_receipt from ambassadors_local_zapier.receipts where org_id=p_org and connection='zapier_customer_updates' and event_id=p_event_id;
  if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_zapier.dto(v_receipt);end if;
  -- The canonical preference writer takes this same lock before first-profile insertion.
  select * into v_customer from public.customers where id=p_customer and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into v_profile from ambassadors_local_context.profiles where customer_id=p_customer and org_id=p_org for update;
  v_revision:=coalesce(v_profile.revision,0);
  select occurred_at into v_watermark from ambassadors_local_zapier.watermarks where org_id=p_org and customer_id=p_customer;
  v_reason:=case when v_watermark is not null and v_occurred<=v_watermark then 'SOURCE_EVENT_NOT_NEWER'
    when p_expected_revision<>v_revision then 'REVISION_MISMATCH'
    when v_profile.customer_id is not null and v_profile.source<>'zapier_customer_updates' and v_occurred<=date_trunc('milliseconds',v_profile.updated_at) then 'CONTEXT_CHANGED_AFTER_EVENT'
    when v_occurred>v_received then 'EVENT_TIME_IN_FUTURE' else null end;
  v_status:=case when v_reason is null then 'applied' when v_reason='SOURCE_EVENT_NOT_NEWER' then 'ignored_stale' else 'conflict' end;
  if v_reason is null then
    update public.customers set
      preferred_styles=case when v_patch ? 'preferredStyles' then array(select jsonb_array_elements_text(v_patch->'preferredStyles')) else preferred_styles end,
      preferred_colors=case when v_patch ? 'preferredColors' then array(select jsonb_array_elements_text(v_patch->'preferredColors')) else preferred_colors end,
      size=case when v_patch ? 'size' then v_patch->>'size' else size end,
      budget_cents=case when v_patch ? 'budgetCents' then (v_patch->>'budgetCents')::integer else budget_cents end
      where id=p_customer and org_id=p_org;
    insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
      values(p_customer,p_org,'',1,'zapier_customer_updates','proactive')
      on conflict(customer_id) do update set revision=profiles.revision+1,source='zapier_customer_updates',updated_at=clock_timestamp();
    update public.customer_agents set brain_revision=brain_revision+1 where customer_id=p_customer and org_id=p_org;
    v_revision:=v_revision+1;v_applied:=clock_timestamp();
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_patch) k;
  end if;
  insert into ambassadors_local_zapier.receipts(org_id,event_id,customer_id,fingerprint,status,reason,expected_revision,revision,applied_fields,occurred_at,received_at,applied_at)
    values(p_org,p_event_id,p_customer,v_fingerprint,v_status,v_reason,p_expected_revision,v_revision,v_fields,v_occurred,v_received,v_applied) returning * into v_receipt;
  if v_reason is null then
    insert into ambassadors_local_zapier.watermarks(org_id,customer_id,occurred_at,receipt_id) values(p_org,p_customer,v_occurred,v_receipt.id)
      on conflict(org_id,customer_id) do update set occurred_at=excluded.occurred_at,receipt_id=excluded.receipt_id;
  end if;
  perform public.ambassadors_emit_event(p_org,null,'zapier_customer_update_'||v_status,'integration',case when v_status='applied' then 'ok' else 'blocked' end,'zapier.customer_update',null,null,
    'A customer preference integration event was recorded.',jsonb_build_object('receiptId',v_receipt.id,'customerId',p_customer,'status',v_status,'reason',v_reason,'revision',v_revision,'appliedFields',to_jsonb(v_fields)));
  return ambassadors_local_zapier.dto(v_receipt);
end $$;
revoke all on all functions in schema ambassadors_local_zapier from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_zapier to service_role;
do $$ declare f record;begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_zapier_customer_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-zapier-customer-updates.sql

-- BEGIN PORTED local-zapier-catalog-updates.sql
create schema if not exists ambassadors_local_catalog;
revoke all on schema ambassadors_local_catalog from public,anon,authenticated;
grant usage on schema ambassadors_local_catalog to service_role;
create table if not exists ambassadors_local_catalog.products(
 product_id text primary key references public.products(id) on delete cascade,org_id text not null,
 revision integer not null default 0 check(revision>=0),fingerprint text not null,
 last_source_at timestamptz(3),updated_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_catalog.receipts(
 id uuid primary key default gen_random_uuid(),org_id text not null,event_id text not null,
 product_id text not null references public.products(id) on delete cascade,fingerprint text not null,
 status text not null check(status in ('applied','ignored_stale','conflict')),
 reason text check(reason in ('SOURCE_EVENT_NOT_NEWER','REVISION_MISMATCH','EVENT_TIME_IN_FUTURE','CATALOG_DRIFT')),
 expected_revision integer not null check(expected_revision>=0),revision integer not null check(revision>=0),
 applied_fields text[] not null default '{}' check(applied_fields <@ array['priceCents','isSale','tags']::text[]),
 occurred_at timestamptz(3) not null,received_at timestamptz not null,applied_at timestamptz,
 unique(org_id,event_id),check((status='applied')=(reason is null)),check((status='applied')=(applied_at is not null))
);
create index if not exists catalog_receipts_time on ambassadors_local_catalog.receipts(org_id,received_at desc,id);
do $$ declare t text;begin
 foreach t in array array['products','receipts'] loop
  execute format('alter table ambassadors_local_catalog.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_catalog.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_catalog.%I to service_role',t);
  if t='products' then execute format('grant update on ambassadors_local_catalog.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_catalog' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_catalog.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
-- Direct receipt mutations remain immutable; PostgreSQL invokes this row trigger
-- at depth 2 for a canonical-product FK cascade, which must be allowed.
create or replace function ambassadors_local_catalog.reject_receipt_mutation()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if tg_op='DELETE' and pg_trigger_depth()>1 and not exists(select 1 from public.products p where p.id=old.product_id and p.org_id=old.org_id) then return old;end if;
 raise exception 'CONFLICT';
end $$;
drop trigger if exists catalog_receipts_immutable on ambassadors_local_catalog.receipts;
create trigger catalog_receipts_immutable before update or delete on ambassadors_local_catalog.receipts for each row execute function ambassadors_local_catalog.reject_receipt_mutation();
create or replace function ambassadors_local_catalog.product_fingerprint(p public.products)
returns text language sql immutable security invoker set search_path=pg_catalog,public as $$
 select encode(public.digest(jsonb_build_object('id',p.id,'orgId',p.org_id,'name',p.name,'category',p.category,'color',p.color,
  'tags',to_jsonb(p.tags),'priceCents',p.price_cents,'isSale',p.is_sale)::text,'sha256'),'hex');
$$;
create or replace function ambassadors_local_catalog.initialize_product() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if new.org_id='northline' then
  insert into ambassadors_local_catalog.products(product_id,org_id,fingerprint) values(new.id,new.org_id,ambassadors_local_catalog.product_fingerprint(new)) on conflict(product_id) do nothing;
 end if;return new;
end $$;
-- Baselines are insert-only, including after canonical TRUNCATE/seed reset. No
-- product update trigger, brain mutation, permission grant or receipt rewrite.
drop trigger if exists ambassadors_catalog_baseline on public.products;
create trigger ambassadors_catalog_baseline after insert on public.products for each row execute function ambassadors_local_catalog.initialize_product();
insert into ambassadors_local_catalog.products(product_id,org_id,fingerprint)
 select p.id,p.org_id,ambassadors_local_catalog.product_fingerprint(p) from public.products p where p.org_id='northline' on conflict(product_id) do nothing;
create or replace function ambassadors_local_catalog.dto(r ambassadors_local_catalog.receipts)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'eventId',r.event_id,'productId',r.product_id,'status',r.status,'reason',r.reason,
  'expectedRevision',r.expected_revision,'revision',r.revision,'appliedFields',to_jsonb(r.applied_fields),
  'occurredAt',r.occurred_at,'receivedAt',r.received_at,'appliedAt',r.applied_at);
$$;
create or replace function public.ambassadors_local_zapier_catalog_revision(p_org text,p_product text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_product is null or length(p_product) not between 1 and 120 then raise exception 'INVALID_INPUT';end if;
 select jsonb_build_object('productId',p.id,'revision',coalesce(s.revision,0)) into v_result
  from public.products p left join ambassadors_local_catalog.products s on s.product_id=p.id and s.org_id=p.org_id where p.org_id=p_org and p.id=p_product;
 if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_zapier_catalog_source(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 with scoped as materialized(select p.*,coalesce(s.revision,0) revision,s.last_source_at from public.products p
  left join ambassadors_local_catalog.products s on s.product_id=p.id and s.org_id=p.org_id where p.org_id=p_org),
 limited as(select * from scoped order by name,id limit 200),
 recent as(select r.* from ambassadors_local_catalog.receipts r where r.org_id=p_org order by r.received_at desc,r.id limit 20)
 select jsonb_build_object('products',coalesce((select jsonb_agg(jsonb_build_object('product',jsonb_build_object('id',p.id,'name',p.name,'category',p.category,'color',p.color,
  'tags',to_jsonb(p.tags),'priceCents',p.price_cents,'isSale',p.is_sale,'imageHint',p.color||' '||p.category),'revision',p.revision,'lastSourceAt',p.last_source_at) order by p.name,p.id) from limited p),'[]'::jsonb),
  'total',(select count(*) from scoped),'limit',200,'receipts',coalesce((select jsonb_agg(ambassadors_local_catalog.dto(r) order by r.received_at desc,r.id) from recent r),'[]'::jsonb)) into v_result;
 return v_result;
end $$;
create or replace function public.ambassadors_local_zapier_catalog_update(p_org text,p_event_id text,p_product text,p_occurred_at timestamptz,p_expected_revision integer,p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_product public.products%rowtype;v_state ambassadors_local_catalog.products%rowtype;v_receipt ambassadors_local_catalog.receipts%rowtype;
 v_patch jsonb:='{}';v_tags text[];v_existing_tags text[];v_fingerprint text;v_occurred timestamptz;v_received timestamptz:=clock_timestamp();v_applied timestamptz;
 v_revision integer;v_reason text;v_status text;v_fields text[]:='{}';
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id) or p_product is null or length(p_product) not between 1 and 120
  or p_expected_revision is null or p_expected_revision<0 or p_occurred_at is null or not isfinite(p_occurred_at) or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
 if p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('priceCents','isSale','tags')) then raise exception 'INVALID_INPUT';end if;
 if p_patch ? 'priceCents' then
  if jsonb_typeof(p_patch->'priceCents') is distinct from 'number' or (p_patch->>'priceCents')!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;
  if (p_patch->>'priceCents')::integer not between 1 and 1000000 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('priceCents',(p_patch->>'priceCents')::integer);
 end if;
 if p_patch ? 'isSale' then
  if jsonb_typeof(p_patch->'isSale') is distinct from 'boolean' then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('isSale',(p_patch->>'isSale')::boolean);
 end if;
 if p_patch ? 'tags' then
  if jsonb_typeof(p_patch->'tags') is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
  if jsonb_array_length(p_patch->'tags')>12 or exists(select 1 from jsonb_array_elements(p_patch->'tags') e where jsonb_typeof(e) is distinct from 'string' or length(trim(e#>>'{}')) not between 1 and 40) then raise exception 'INVALID_INPUT';end if;
  select coalesce(array_agg(t order by t collate "C"),'{}') into v_tags from (select distinct lower(trim(value)) t from jsonb_array_elements_text(p_patch->'tags')) normalized;
  v_patch:=v_patch||jsonb_build_object('tags',to_jsonb(v_tags));
 end if;
 v_occurred:=date_trunc('milliseconds',p_occurred_at);
 v_fingerprint:=encode(public.digest(jsonb_build_object('org',p_org,'connection','zapier_catalog_updates','eventId',p_event_id,'productId',p_product,
  'occurredAt',to_char(v_occurred at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expectedRevision',p_expected_revision,'patch',v_patch)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('zapier-catalog-event:'||p_org||':'||p_event_id,0));
 select * into v_receipt from ambassadors_local_catalog.receipts where org_id=p_org and event_id=p_event_id;
 if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_catalog.dto(v_receipt);end if;
 -- Local-only broad invalidation. Acquire no product/agent lock before these locks.
 -- EXCLUSIVE also prevents a row owner from waiting to upgrade its table lock.
 -- The table lock closes the concurrent-new-customer gap; row locks preserve the
 -- canonical customer -> product/agent ordering, including checkout and dispatch.
 lock table public.customers in exclusive mode;
 perform 1 from public.customers where org_id=p_org order by id for update;
 select * into v_product from public.products where org_id=p_org and id=p_product for update;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into v_state from ambassadors_local_catalog.products where org_id=p_org and product_id=p_product for update;
 v_revision:=coalesce(v_state.revision,0);
 v_reason:=case when v_state.last_source_at is not null and v_occurred<=v_state.last_source_at then 'SOURCE_EVENT_NOT_NEWER'
  when p_expected_revision<>v_revision then 'REVISION_MISMATCH'
  when v_occurred>v_received then 'EVENT_TIME_IN_FUTURE'
  when v_state.product_id is null or v_state.fingerprint is distinct from ambassadors_local_catalog.product_fingerprint(v_product) then 'CATALOG_DRIFT' else null end;
 v_status:=case when v_reason is null then 'applied' when v_reason='SOURCE_EVENT_NOT_NEWER' then 'ignored_stale' else 'conflict' end;
 if v_reason is null then
  if v_patch ? 'priceCents' and (v_patch->>'priceCents')::integer<>v_product.price_cents then v_fields:=array_append(v_fields,'priceCents');end if;
  if v_patch ? 'isSale' and (v_patch->>'isSale')::boolean<>v_product.is_sale then v_fields:=array_append(v_fields,'isSale');end if;
  select coalesce(array_agg(t order by t collate "C"),'{}') into v_existing_tags from (select distinct tag t from unnest(v_product.tags) tag) normalized;
  if v_patch ? 'tags' and v_tags is distinct from v_existing_tags then v_fields:=array_append(v_fields,'tags');end if;
  if cardinality(v_fields)>0 then
   update public.products set price_cents=case when 'priceCents'=any(v_fields) then (v_patch->>'priceCents')::integer else price_cents end,
    is_sale=case when 'isSale'=any(v_fields) then (v_patch->>'isSale')::boolean else is_sale end,
    tags=case when 'tags'=any(v_fields) then v_tags else tags end where id=p_product and org_id=p_org returning * into v_product;
   perform 1 from public.customer_agents where org_id=p_org order by customer_id,id for update;
   update public.customer_agents set brain_revision=brain_revision+1 where org_id=p_org;
  end if;
  v_revision:=v_revision+1;v_applied:=clock_timestamp();
  update ambassadors_local_catalog.products set revision=v_revision,fingerprint=ambassadors_local_catalog.product_fingerprint(v_product),last_source_at=v_occurred,updated_at=v_applied where product_id=p_product and org_id=p_org;
 end if;
 insert into ambassadors_local_catalog.receipts(org_id,event_id,product_id,fingerprint,status,reason,expected_revision,revision,applied_fields,occurred_at,received_at,applied_at)
  values(p_org,p_event_id,p_product,v_fingerprint,v_status,v_reason,p_expected_revision,v_revision,v_fields,v_occurred,v_received,v_applied) returning * into v_receipt;
 perform public.ambassadors_emit_event(p_org,null,'zapier_catalog_update_'||v_status,'integration',case when v_status='applied' then 'ok' else 'blocked' end,'zapier.catalog_update',null,null,
  'A merchant catalog integration event was recorded.',jsonb_build_object('receiptId',v_receipt.id,'productId',p_product,'status',v_status,'reason',v_reason,'revision',v_revision,'appliedFields',to_jsonb(v_fields)));
 return ambassadors_local_catalog.dto(v_receipt);
end $$;
revoke all on all functions in schema ambassadors_local_catalog from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_catalog to service_role;
do $$ declare f regprocedure;begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('ambassadors_local_zapier_catalog_update','ambassadors_local_zapier_catalog_revision','ambassadors_local_zapier_catalog_source') loop
  execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-zapier-catalog-updates.sql

-- BEGIN PORTED local-zapier-stock-adjustments.sql
create schema if not exists ambassadors_local_stock;
revoke all on schema ambassadors_local_stock from public,anon,authenticated;
grant usage on schema ambassadors_local_stock to service_role;
create table if not exists ambassadors_local_stock.inventory(
 inventory_id text primary key references public.inventory(id) on delete cascade,
 org_id text not null,product_id text not null,location_id text not null,
 revision integer not null default 0 check(revision>=0),last_source_at timestamptz(3),updated_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_stock.receipts(
 id uuid primary key default gen_random_uuid(),org_id text not null,event_id text not null,
 inventory_id text not null references public.inventory(id) on delete cascade,product_id text not null,location_id text not null,
 fingerprint text not null,status text not null check(status in ('applied','conflict')),
 reason text check(reason in ('REVISION_MISMATCH','EVENT_TIME_IN_FUTURE','INSUFFICIENT_STOCK','QUANTITY_LIMIT')),
 adjustment integer not null check(adjustment between -1000000 and 1000000 and adjustment<>0),expected_revision integer not null check(expected_revision>=0),revision integer not null check(revision>=0),
 quantity_before integer not null check(quantity_before>=0),quantity_after integer not null check(quantity_after>=0),
 occurred_at timestamptz(3) not null,received_at timestamptz not null,applied_at timestamptz,
 unique(org_id,event_id),check((status='applied')=(reason is null)),check((status='applied')=(applied_at is not null)),
 check((status='applied' and quantity_after::bigint=quantity_before::bigint+adjustment and revision::bigint=expected_revision::bigint+1)
  or (status='conflict' and quantity_after=quantity_before))
);
create index if not exists stock_receipts_time on ambassadors_local_stock.receipts(org_id,received_at desc,id);
do $$ declare t text;begin
 foreach t in array array['inventory','receipts'] loop
  execute format('alter table ambassadors_local_stock.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_stock.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_stock.%I to service_role',t);
  if t='inventory' then execute format('grant update on ambassadors_local_stock.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_stock' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_stock.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
create or replace function ambassadors_local_stock.reject_receipt_mutation() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if tg_op='DELETE' and pg_trigger_depth()>1 and not exists(select 1 from public.inventory i where i.id=old.inventory_id and i.org_id=old.org_id) then return old;end if;
 raise exception 'CONFLICT';
end $$;
drop trigger if exists stock_receipts_immutable on ambassadors_local_stock.receipts;
create trigger stock_receipts_immutable before update or delete on ambassadors_local_stock.receipts for each row execute function ambassadors_local_stock.reject_receipt_mutation();
create or replace function ambassadors_local_stock.track_quantity() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
declare v_revision integer;begin
 if tg_op='UPDATE' and (new.id,new.org_id,new.product_id,new.location_id) is distinct from (old.id,old.org_id,old.product_id,old.location_id) then raise exception 'CONFLICT';end if;
 if new.org_id<>'northline' then return new;end if;
 if tg_op='INSERT' then
  insert into ambassadors_local_stock.inventory(inventory_id,org_id,product_id,location_id) values(new.id,new.org_id,new.product_id,new.location_id) on conflict(inventory_id) do nothing;
 elsif old.qty is distinct from new.qty then
  select revision into v_revision from ambassadors_local_stock.inventory where inventory_id=new.id and org_id=new.org_id for update;
  if not found then raise exception 'NOT_CONFIGURED';end if;
  if v_revision=2147483647 then raise exception 'CONFLICT';end if;
  update ambassadors_local_stock.inventory set revision=revision+1,updated_at=clock_timestamp() where inventory_id=new.id and org_id=new.org_id;
 end if;return new;
end $$;
-- No rebase on reinstall. This table lock closes the initial baseline/trigger gap.
lock table public.inventory in share row exclusive mode;
insert into ambassadors_local_stock.inventory(inventory_id,org_id,product_id,location_id)
 select id,org_id,product_id,location_id from public.inventory where org_id='northline' on conflict(inventory_id) do nothing;
drop trigger if exists ambassadors_stock_revision on public.inventory;
create trigger ambassadors_stock_revision after insert or update on public.inventory for each row execute function ambassadors_local_stock.track_quantity();
create or replace function ambassadors_local_stock.dto(r ambassadors_local_stock.receipts)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'eventId',r.event_id,'productId',r.product_id,'locationId',r.location_id,'status',r.status,'reason',r.reason,
  'adjustment',r.adjustment,'expectedRevision',r.expected_revision,'revision',r.revision,'quantityBefore',r.quantity_before,'quantityAfter',r.quantity_after,
  'occurredAt',r.occurred_at,'receivedAt',r.received_at,'appliedAt',r.applied_at);
$$;
create or replace function public.ambassadors_local_zapier_stock_revision(p_org text,p_product text,p_location text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare r jsonb;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_product is null or length(p_product) not between 1 and 120 or p_location is null or p_location not in ('ONLINE','SF-STORE') then raise exception 'INVALID_INPUT';end if;
 select jsonb_build_object('productId',i.product_id,'locationId',i.location_id,'revision',s.revision,'quantity',i.qty) into r
 from public.inventory i join ambassadors_local_stock.inventory s on s.inventory_id=i.id and s.org_id=i.org_id and s.product_id=i.product_id and s.location_id=i.location_id
 where i.org_id=p_org and i.product_id=p_product and i.location_id=p_location;
 if r is null then raise exception 'NOT_FOUND';end if;return r;
end $$;
create or replace function public.ambassadors_local_zapier_stock_source(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare r jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 with scoped as materialized(select i.product_id,i.location_id,i.qty,s.revision,s.last_source_at,p.name from public.inventory i
  join public.products p on p.id=i.product_id and p.org_id=i.org_id join ambassadors_local_stock.inventory s on s.inventory_id=i.id and s.org_id=i.org_id and s.product_id=i.product_id and s.location_id=i.location_id
  where i.org_id=p_org and i.location_id in ('ONLINE','SF-STORE')),
 limited as(select * from scoped order by name,product_id,location_id limit 400),
 recent as(select * from ambassadors_local_stock.receipts where org_id=p_org order by received_at desc,id limit 20)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(jsonb_build_object('productId',x.product_id,'locationId',x.location_id,'quantity',x.qty,'revision',x.revision,'productName',x.name,'lastSourceAt',x.last_source_at) order by x.name,x.product_id,x.location_id) from limited x),'[]'::jsonb),
  'total',(select count(*) from scoped),'limit',400,'receipts',coalesce((select jsonb_agg(ambassadors_local_stock.dto(x) order by x.received_at desc,x.id) from recent x),'[]'::jsonb)) into r;return r;
end $$;
create or replace function public.ambassadors_local_zapier_stock_adjustment(p_org text,p_event_id text,p_product text,p_location text,p_occurred_at timestamptz,p_expected_revision integer,p_adjustment integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_inventory public.inventory%rowtype;v_source ambassadors_local_stock.inventory%rowtype;v_receipt ambassadors_local_stock.receipts%rowtype;
 v_fingerprint text;v_occurred timestamptz;v_received timestamptz:=clock_timestamp();v_applied timestamptz;v_reason text;v_revision integer;v_after bigint;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id) or p_product is null or length(p_product) not between 1 and 120
  or p_location is null or p_location not in ('ONLINE','SF-STORE') or p_occurred_at is null or not isfinite(p_occurred_at) or p_expected_revision is null or p_expected_revision<0
  or p_adjustment is null or p_adjustment=0 or p_adjustment not between -1000000 and 1000000 then raise exception 'INVALID_INPUT';end if;
 v_occurred:=date_trunc('milliseconds',p_occurred_at);
 v_fingerprint:=encode(public.digest(jsonb_build_object('org',p_org,'connection','zapier_stock_adjustments','eventId',p_event_id,'productId',p_product,'locationId',p_location,
  'occurredAt',to_char(v_occurred at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expectedRevision',p_expected_revision,'adjustment',p_adjustment)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('zapier-stock-event:'||p_org||':'||p_event_id,0));
 select * into v_receipt from ambassadors_local_stock.receipts where org_id=p_org and event_id=p_event_id;
 if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_stock.dto(v_receipt);end if;
 -- EXCLUSIVE precedes row locks so an existing context writer can upgrade its
 -- ROW SHARE lock to ROW EXCLUSIVE without a table/row deadlock.
 lock table public.customers in exclusive mode;
 perform 1 from public.customers where org_id=p_org order by id for update;
 perform 1 from public.products where org_id=p_org and id=p_product for share;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into v_inventory from public.inventory where org_id=p_org and product_id=p_product and location_id=p_location for update;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into v_source from ambassadors_local_stock.inventory where inventory_id=v_inventory.id and org_id=p_org and product_id=p_product and location_id=p_location for update;
 if not found then raise exception 'NOT_CONFIGURED';end if;
 v_revision:=v_source.revision;v_after:=v_inventory.qty::bigint+p_adjustment;
 v_reason:=case when p_expected_revision<>v_revision then 'REVISION_MISMATCH' when v_occurred>v_received+interval '5 minutes' then 'EVENT_TIME_IN_FUTURE'
  when v_after<0 then 'INSUFFICIENT_STOCK' when v_after>2147483647 or v_revision=2147483647 then 'QUANTITY_LIMIT' else null end;
 if v_reason is null then
  update public.inventory set qty=v_after::integer where id=v_inventory.id and org_id=p_org;
  select revision into v_revision from ambassadors_local_stock.inventory where inventory_id=v_inventory.id and org_id=p_org;
  v_applied:=clock_timestamp();
  update ambassadors_local_stock.inventory set last_source_at=greatest(last_source_at,v_occurred) where inventory_id=v_inventory.id and org_id=p_org;
  perform 1 from public.customer_agents where org_id=p_org order by customer_id,id for update;
  update public.customer_agents set brain_revision=brain_revision+1 where org_id=p_org;
 else v_after:=v_inventory.qty;end if;
 insert into ambassadors_local_stock.receipts(org_id,event_id,inventory_id,product_id,location_id,fingerprint,status,reason,adjustment,expected_revision,revision,quantity_before,quantity_after,occurred_at,received_at,applied_at)
 values(p_org,p_event_id,v_inventory.id,p_product,p_location,v_fingerprint,case when v_reason is null then 'applied' else 'conflict' end,v_reason,p_adjustment,p_expected_revision,v_revision,v_inventory.qty,v_after::integer,v_occurred,v_received,v_applied) returning * into v_receipt;
 perform public.ambassadors_emit_event(p_org,null,'zapier_stock_adjustment_'||v_receipt.status,'integration',case when v_reason is null then 'ok' else 'blocked' end,'zapier.stock_adjustment',null,null,
  'A merchant stock movement was recorded.',jsonb_build_object('receiptId',v_receipt.id,'productId',p_product,'locationId',p_location,'status',v_receipt.status,'reason',v_reason,'revision',v_revision,'adjustment',p_adjustment));
 return ambassadors_local_stock.dto(v_receipt);
end $$;
revoke all on all functions in schema ambassadors_local_stock from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_stock to service_role;
do $$ declare f regprocedure;begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('ambassadors_local_zapier_stock_adjustment','ambassadors_local_zapier_stock_revision','ambassadors_local_zapier_stock_source') loop
  execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-zapier-stock-adjustments.sql

-- BEGIN PORTED local-stock-ingress-diagnostics.sql
create schema if not exists ambassadors_local_stock_ingress;
revoke all on schema ambassadors_local_stock_ingress from public,anon,authenticated;
grant usage on schema ambassadors_local_stock_ingress to service_role;
create table if not exists ambassadors_local_stock_ingress.diagnostics(
 id uuid primary key default gen_random_uuid(),received_at timestamptz not null default clock_timestamp(),
 capability text not null default 'stock_adjustments' check(capability='stock_adjustments'),
 stage text not null default 'validation' check(stage='validation'),reason text not null default 'INVALID_INPUT' check(reason='INVALID_INPUT'),
 http_status integer not null default 400 check(http_status=400)
);
alter table ambassadors_local_stock_ingress.diagnostics enable row level security;
revoke all on ambassadors_local_stock_ingress.diagnostics from public,anon,authenticated;
grant select,insert,delete on ambassadors_local_stock_ingress.diagnostics to service_role;
create or replace function public.ambassadors_local_stock_ingress_diagnostic_append()
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_stock_ingress.diagnostics%rowtype;begin
 perform pg_advisory_xact_lock(172947,21);
 insert into ambassadors_local_stock_ingress.diagnostics default values returning * into r;
 delete from ambassadors_local_stock_ingress.diagnostics where id not in(select id from ambassadors_local_stock_ingress.diagnostics order by received_at desc,id desc limit 20);
 return jsonb_build_object('id',r.id,'receivedAt',r.received_at,'capability',r.capability,'stage',r.stage,'reason',r.reason,'httpStatus',r.http_status);
end $$;
create or replace function public.ambassadors_local_stock_ingress_diagnostics()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('asOf',statement_timestamp(),'limit',20,'entries',coalesce((select jsonb_agg(jsonb_build_object('id',id,'receivedAt',received_at,'capability',capability,'stage',stage,'reason',reason,'httpStatus',http_status) order by received_at desc,id desc) from ambassadors_local_stock_ingress.diagnostics),'[]'::jsonb));
$$;
revoke all on function public.ambassadors_local_stock_ingress_diagnostic_append(),public.ambassadors_local_stock_ingress_diagnostics() from public,anon,authenticated;
grant execute on function public.ambassadors_local_stock_ingress_diagnostic_append(),public.ambassadors_local_stock_ingress_diagnostics() to service_role;
-- END PORTED local-stock-ingress-diagnostics.sql

-- BEGIN PORTED local-staff-agent.sql
create or replace function public.ambassadors_local_staff_agent_audit(p_org text,p_staff text,p_customer text,p_task uuid,p_action text,p_key text,p_request jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare request jsonb;replay jsonb;result jsonb;event_id uuid;
begin
  if p_org is distinct from 'northline' or p_staff not in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where org_id=p_org and id=p_customer and consented) then raise exception 'UNAUTHORIZED'; end if;
  if p_task is not null and not exists(select 1 from public.agent_tasks where org_id=p_org and id=p_task and customer_id=p_customer) then raise exception 'NOT_FOUND'; end if;
  request:=jsonb_build_object('staff',p_staff,'customerId',p_customer,'taskId',p_task,'action',p_action,'input',p_request);
  replay:=public.ambassadors_mutation_replay(p_org,'staff_agent_audit',p_key,request);
  if replay is not null then return replay; end if;
  event_id:=public.ambassadors_emit_event(p_org,null,'staff_agent_action',case when p_staff='operator_demo' then 'operator' else 'manager' end,'ok','customer_agent.'||p_action,null,null,
    'Staff initiated an authorized customer-agent action.',jsonb_build_object('initiatingStaff',p_staff,'customerId',p_customer,'taskId',p_task,'action',p_action));
  result:=jsonb_build_object('eventId',event_id,'customerId',p_customer,'taskId',p_task,'initiatingStaff',p_staff);
  perform public.ambassadors_save_mutation(p_org,'staff_agent_audit',p_key,request,result);
  return result;
end $$;
revoke all on function public.ambassadors_local_staff_agent_audit(text,text,text,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_staff_agent_audit(text,text,text,uuid,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-staff-agent.sql

-- BEGIN PORTED local-telegram-contacts.sql
create schema if not exists ambassadors_local_contacts;
revoke all on schema ambassadors_local_contacts from public,anon,authenticated;
grant usage on schema ambassadors_local_contacts to service_role;
create table if not exists ambassadors_local_contacts.contacts(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),chat_id text not null,sender_id text,
  mode text not null check(mode in ('shared_demo','customer_linked')),status text not null check(status in ('active','revoked')),
  purpose text not null check(purpose in ('transactional','transactional_and_proactive')),revision integer not null check(revision>0),
  verified_at timestamptz,updated_at timestamptz not null default clock_timestamp(),unique(org_id,customer_id)
);
create unique index if not exists telegram_contact_private_owner on ambassadors_local_contacts.contacts(bot_digest,chat_id) where status='active' and mode='customer_linked';
create table if not exists ambassadors_local_contacts.challenges(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),challenge_hash text not null unique check(challenge_hash ~ '^[a-f0-9]{64}$'),
  browser_hash text not null check(browser_hash ~ '^[a-f0-9]{64}$'),purpose text not null check(purpose in ('transactional','transactional_and_proactive')),
  expected_contact_revision integer,issue_key text not null,state text not null default 'waiting_for_telegram' check(state in ('waiting_for_telegram','telegram_verified','confirmed','superseded')),
  expires_at timestamptz not null default clock_timestamp()+interval '10 minutes',chat_id text,sender_id text,verified_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),unique(org_id,customer_id,issue_key)
);
do $$ declare t text; begin
  foreach t in array array['contacts','challenges'] loop
    execute format('alter table ambassadors_local_contacts.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_contacts.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_contacts.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_contacts' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_contacts.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_contacts.customer(p_org text,p_actor text) returns void language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers where org_id=p_org and id=p_actor and consented) then raise exception 'UNAUTHORIZED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('telegram-contact:'||p_org||':'||p_actor,0));
end $$;
create or replace function ambassadors_local_contacts.dto(c ambassadors_local_contacts.contacts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',c.id,'mode',c.mode,'status',c.status,'purpose',c.purpose,'revision',c.revision,
    'recipientLabel',case when c.mode='shared_demo' then 'Workspace Telegram chat' else 'Your connected private Telegram chat' end,'verifiedAt',c.verified_at,'updatedAt',c.updated_at));
$$;
create or replace function public.ambassadors_local_telegram_contact_workspace(p_org text,p_actor text,p_browser_hash text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;l ambassadors_local_contacts.challenges%rowtype;result jsonb;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor;
  result:=jsonb_build_object('customerId',p_actor,'contact',case when c.id is null then null else ambassadors_local_contacts.dto(c) end);
  select * into l from ambassadors_local_contacts.challenges where org_id=p_org and customer_id=p_actor and browser_hash=p_browser_hash and expires_at>clock_timestamp()
    and state in ('waiting_for_telegram','telegram_verified') order by created_at desc limit 1;
  if found then result:=result||jsonb_build_object('pendingLink',jsonb_build_object('id',l.id,'state',l.state,'purpose',l.purpose,'expiresAt',l.expires_at)); end if;
  return result;
end $$;
create or replace function public.ambassadors_local_telegram_link_issue(p_org text,p_actor text,p_bot_digest text,p_browser_hash text,p_challenge_hash text,p_purpose text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;l ambassadors_local_contacts.challenges%rowtype;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  if p_bot_digest !~ '^[a-f0-9]{64}$' or p_browser_hash !~ '^[a-f0-9]{64}$' or p_challenge_hash !~ '^[a-f0-9]{64}$'
    or p_purpose not in ('transactional','transactional_and_proactive') or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  select * into l from ambassadors_local_contacts.challenges where org_id=p_org and customer_id=p_actor and issue_key=p_key;
  if found then
    if l.bot_digest<>p_bot_digest or l.browser_hash<>p_browser_hash or l.purpose<>p_purpose or l.expected_contact_revision is distinct from p_expected_revision then raise exception 'CONFLICT'; end if;
    raise exception using message='CONFLICT',detail=jsonb_build_object('reason','CREDENTIAL_ALREADY_ISSUED','receipt',jsonb_build_object('id',l.id,'customerId',l.customer_id,'expiresAt',l.expires_at))::text;
  end if;
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor for update;
  if c.revision is distinct from p_expected_revision then raise exception 'CONFLICT'; end if;
  update ambassadors_local_contacts.challenges set state='superseded' where org_id=p_org and customer_id=p_actor and state in ('waiting_for_telegram','telegram_verified');
  insert into ambassadors_local_contacts.challenges(org_id,customer_id,bot_digest,challenge_hash,browser_hash,purpose,expected_contact_revision,issue_key)
    values(p_org,p_actor,p_bot_digest,p_challenge_hash,p_browser_hash,p_purpose,p_expected_revision,p_key) returning * into l;
  return jsonb_build_object('customerId',p_actor,'id',l.id,'state',l.state,'expiresAt',l.expires_at);
end $$;
create or replace function public.ambassadors_local_telegram_link_proof(p_bot_digest text,p_challenge_hash text,p_chat_id text,p_sender_id text,p_private boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare l ambassadors_local_contacts.challenges%rowtype;begin
  if p_private is distinct from true or p_chat_id is null or p_sender_id is null or p_chat_id<>p_sender_id or p_chat_id !~ '^[1-9][0-9]{0,19}$' then return '{"verified":false}'::jsonb; end if;
  select * into l from ambassadors_local_contacts.challenges where challenge_hash=p_challenge_hash and bot_digest=p_bot_digest;
  if not found then return '{"verified":false}'::jsonb; end if;
  perform ambassadors_local_contacts.customer(l.org_id,l.customer_id);
  select * into l from ambassadors_local_contacts.challenges where id=l.id for update;
  if l.expires_at<=clock_timestamp() or l.state not in ('waiting_for_telegram','telegram_verified') then return '{"verified":false}'::jsonb; end if;
  if l.state='telegram_verified' then return jsonb_build_object('verified',l.chat_id=p_chat_id and l.sender_id=p_sender_id); end if;
  update ambassadors_local_contacts.challenges set state='telegram_verified',chat_id=p_chat_id,sender_id=p_sender_id,verified_at=clock_timestamp() where id=l.id;
  return '{"verified":true}'::jsonb;
end $$;
create or replace function public.ambassadors_local_telegram_link_confirm(p_org text,p_actor text,p_id uuid,p_browser_hash text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;l ambassadors_local_contacts.challenges%rowtype;request jsonb;replay jsonb;result jsonb;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  request:=jsonb_build_object('customerId',p_actor,'linkId',p_id,'browserHash',p_browser_hash,'expectedRevision',p_expected_revision);
  replay:=public.ambassadors_mutation_replay(p_org,'telegram_contact_confirm',p_key,request); if replay is not null then return replay; end if;
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor for update;
  select * into l from ambassadors_local_contacts.challenges where id=p_id and org_id=p_org and customer_id=p_actor and browser_hash=p_browser_hash for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if l.state<>'telegram_verified' or l.expires_at<=clock_timestamp() or c.revision is distinct from p_expected_revision or l.expected_contact_revision is distinct from p_expected_revision then raise exception 'CONFLICT'; end if;
  -- Serialize competing ownership claims even before a unique-index conflict can occur.
  perform pg_advisory_xact_lock(hashtextextended('telegram-chat:'||l.bot_digest||':'||l.chat_id,0));
  if exists(select 1 from ambassadors_local_contacts.contacts where bot_digest=l.bot_digest and chat_id=l.chat_id and mode='customer_linked' and status='active' and customer_id<>p_actor) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
    values(p_org,p_actor,l.bot_digest,l.chat_id,l.sender_id,'customer_linked','active',l.purpose,coalesce(c.revision,0)+1,l.verified_at)
    on conflict(org_id,customer_id) do update set bot_digest=excluded.bot_digest,chat_id=excluded.chat_id,sender_id=excluded.sender_id,mode=excluded.mode,status='active',purpose=excluded.purpose,
      revision=excluded.revision,verified_at=excluded.verified_at,updated_at=clock_timestamp();
  update ambassadors_local_contacts.challenges set state='confirmed' where id=l.id;
  result:=public.ambassadors_local_telegram_contact_workspace(p_org,p_actor,p_browser_hash);
  perform public.ambassadors_save_mutation(p_org,'telegram_contact_confirm',p_key,request,result); return result;
end $$;
create or replace function public.ambassadors_local_telegram_contact_change(p_org text,p_actor text,p_id uuid,p_action text,p_purpose text,p_expected_revision integer,p_key text,p_browser_hash text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;request jsonb;replay jsonb;result jsonb;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  if p_action not in ('revoke','purpose') or (p_action='purpose' and p_purpose not in ('transactional','transactional_and_proactive')) then raise exception 'INVALID_INPUT'; end if;
  request:=jsonb_build_object('customerId',p_actor,'contactId',p_id,'action',p_action,'purpose',p_purpose,'expectedRevision',p_expected_revision,'browserHash',p_browser_hash);
  replay:=public.ambassadors_mutation_replay(p_org,'telegram_contact_change',p_key,request); if replay is not null then return replay; end if;
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor and id=p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if c.revision<>p_expected_revision or c.status<>'active' then raise exception 'CONFLICT'; end if;
  update ambassadors_local_contacts.contacts set status=case when p_action='revoke' then 'revoked' else status end,purpose=case when p_action='purpose' then p_purpose else purpose end,
    revision=revision+1,updated_at=clock_timestamp() where id=c.id;
  update ambassadors_local_contacts.challenges set state='superseded' where org_id=p_org and customer_id=p_actor and state in ('waiting_for_telegram','telegram_verified');
  result:=public.ambassadors_local_telegram_contact_workspace(p_org,p_actor,p_browser_hash);
  perform public.ambassadors_save_mutation(p_org,'telegram_contact_change',p_key,request,result); return result;
end $$;
create or replace function public.ambassadors_local_telegram_contact_resolve(p_org text,p_customer text,p_bot_digest text,p_purpose text,p_contact_id uuid default null,p_revision integer default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;pref text;begin
  if p_org is distinct from 'northline' or p_purpose not in ('transactional','proactive') then raise exception 'INVALID_INPUT'; end if;
  select x.* into c from ambassadors_local_contacts.contacts x join public.customers customer on customer.id=x.customer_id and customer.org_id=x.org_id
    where x.org_id=p_org and x.customer_id=p_customer and x.bot_digest=p_bot_digest and x.status='active' and customer.consented;
  if not found or (p_contact_id is not null and (c.id<>p_contact_id or c.revision is distinct from p_revision)) then return null; end if;
  select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive') into pref;
  if pref='none' or (p_purpose='proactive' and (pref<>'proactive' or c.purpose<>'transactional_and_proactive')) then return null; end if;
  return ambassadors_local_contacts.dto(c)||jsonb_build_object('customerId',p_customer,'botDigest',c.bot_digest,'chatId',c.chat_id);
end $$;
create or replace function public.ambassadors_local_telegram_contact_seed_demo(p_org text,p_bot_digest text,p_chat_id text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_id !~ '^[1-9][0-9]{0,19}$' then raise exception 'INVALID_INPUT'; end if;
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
    select p_org,id,p_bot_digest,p_chat_id,'shared_demo','active','transactional_and_proactive',1 from public.customers where org_id=p_org and id in ('maya','jordan','priya')
    on conflict(org_id,customer_id) do nothing;
end $$;
revoke all on all functions in schema ambassadors_local_contacts from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_contacts to service_role;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and (proname like 'ambassadors_local_telegram_contact_%' or proname like 'ambassadors_local_telegram_link_%') loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature); execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-telegram-contacts.sql

-- BEGIN PORTED local-workflows.sql
create schema if not exists ambassadors_local_workflows;
revoke all on schema ambassadors_local_workflows from public,anon,authenticated;
grant usage on schema ambassadors_local_workflows to service_role;
create table if not exists ambassadors_local_workflows.rules (
  id text primary key check(id in ('purchase_confirmation','personalized_followup')),
  name text not null,description text not null,contact_policy text not null,
  enabled boolean not null default true,revision integer not null default 1,updated_at timestamptz not null default clock_timestamp()
);
insert into ambassadors_local_workflows.rules(id,name,description,contact_policy) values
  ('purchase_confirmation','Purchase confirmation','Send an order receipt after a completed purchase.','transactional_or_proactive'),
  ('personalized_followup','Personalized follow-up','Prepare model-backed recommendations after a completed purchase.','proactive_only')
on conflict(id) do nothing;
create table if not exists ambassadors_local_workflows.deliveries (
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null,workflow_id text not null references ambassadors_local_workflows.rules(id),
  receipt_id uuid not null,order_id uuid not null,chat_hash text not null,
  status text not null check(status in ('sending','accepted','failed','unknown','skipped')),reason text,
  result_json jsonb,message_id text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,workflow_id,receipt_id)
);
alter table ambassadors_local_workflows.deliveries add column if not exists contact_id uuid;
alter table ambassadors_local_workflows.deliveries add column if not exists contact_revision integer;
alter table ambassadors_local_workflows.deliveries add column if not exists contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive'));
alter table ambassadors_local_workflows.deliveries add column if not exists bot_digest text;
create table if not exists ambassadors_local_workflows.manual_runs (
  id uuid primary key default gen_random_uuid(),org_id text not null,actor_id text not null,customer_id text not null,idempotency_key text not null,
  status text not null check(status in ('running','accepted','failed','unknown','skipped')),task_id uuid,receipt_id uuid,reason text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),unique(org_id,actor_id,idempotency_key)
);
do $$ declare t text; begin
  foreach t in array array['rules','deliveries','manual_runs'] loop
    execute format('alter table ambassadors_local_workflows.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_workflows.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_workflows.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_workflows' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_workflows.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function public.ambassadors_local_workflow_promotion_reserve(p_org text,p_actor text,p_customer text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.manual_runs%rowtype;pref text;consent boolean;is_new boolean:=false;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  select consented into consent from public.customers where org_id=p_org and id=p_customer for share;
  if not found or not consent then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('manual-promotion:'||p_org||':'||p_actor||':'||p_key,0));
  select * into r from ambassadors_local_workflows.manual_runs where org_id=p_org and actor_id=p_actor and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_customer then raise exception 'CONFLICT'; end if;
  else
    select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive') into pref;
    insert into ambassadors_local_workflows.manual_runs(org_id,actor_id,customer_id,idempotency_key,status,reason)
      values(p_org,p_actor,p_customer,p_key,case when pref='proactive' then 'running' else 'skipped' end,
        case when pref='proactive' then null else 'The customer does not permit proactive recommendations.' end) returning * into r;
    is_new:=true;
    perform public.ambassadors_emit_event(p_org,null,'promotion_workflow_'||r.status,case when p_actor='operator_demo' then 'operator' else 'manager' end,'ok','workflow.promotion_recommendations',null,null,
      'Staff explicitly triggered a customer-scoped promotion workflow.',jsonb_build_object('workflowId','promotion_recommendations','workflowRunId',r.id,'customerId',p_customer,'status',r.status));
  end if;
  return jsonb_strip_nulls(jsonb_build_object('id',r.id,'status',r.status,'newlyReserved',is_new,'taskId',r.task_id,'receiptId',r.receipt_id,'reason',r.reason));
end $$;
create or replace function public.ambassadors_local_workflow_promotion_settle(p_org text,p_actor text,p_id uuid,p_status text,p_task uuid,p_receipt uuid,p_reason text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.manual_runs%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('accepted','failed','unknown','skipped') then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_workflows.manual_runs where id=p_id and org_id=p_org and actor_id=p_actor for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status<>'running' then return; end if;
  update ambassadors_local_workflows.manual_runs set status=p_status,task_id=p_task,receipt_id=p_receipt,reason=p_reason,updated_at=clock_timestamp() where id=r.id;
  perform public.ambassadors_emit_event(p_org,null,'promotion_workflow_'||p_status,case when p_actor='operator_demo' then 'operator' else 'manager' end,p_status,'workflow.promotion_recommendations',null,null,
    'The staff-triggered promotion has a persisted outcome.',jsonb_build_object('workflowId','promotion_recommendations','workflowRunId',r.id,'customerId',r.customer_id,'taskId',p_task,'status',p_status));
end $$;
create or replace function ambassadors_local_workflows.rule_json(r ambassadors_local_workflows.rules)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'name',r.name,'description',r.description,'trigger','purchase_completed','enabled',r.enabled,
    'revision',r.revision,'contactPolicy',r.contact_policy,'updatedAt',r.updated_at);
$$;
revoke all on function ambassadors_local_workflows.rule_json(ambassadors_local_workflows.rules) from public;
grant execute on function ambassadors_local_workflows.rule_json(ambassadors_local_workflows.rules) to service_role;
create or replace function public.ambassadors_local_workflow_list(p_org text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  return (select jsonb_agg(ambassadors_local_workflows.rule_json(r) order by r.id) from ambassadors_local_workflows.rules r);
end $$;
create or replace function public.ambassadors_local_workflow_update(p_org text,p_actor text,p_id text,p_expected_revision integer,p_enabled boolean,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.rules%rowtype;request jsonb;replay jsonb;result jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or length(p_key) not between 8 and 160 or p_enabled is null or p_expected_revision is null then raise exception 'INVALID_INPUT'; end if;
  request:=jsonb_build_object('id',p_id,'expectedRevision',p_expected_revision,'enabled',p_enabled);
  replay:=public.ambassadors_mutation_replay(p_org,'workflow_update',p_key,request);
  if replay is not null then return replay; end if;
  select * into r from ambassadors_local_workflows.rules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.revision<>p_expected_revision then raise exception 'CONFLICT'; end if;
  update ambassadors_local_workflows.rules set enabled=p_enabled,revision=revision+1,updated_at=clock_timestamp() where id=p_id returning * into r;
  result:=ambassadors_local_workflows.rule_json(r);
  perform public.ambassadors_save_mutation(p_org,'workflow_update',p_key,request,result);
  perform public.ambassadors_emit_event(p_org,null,'workflow_updated','manager','ok','workflow.update',null,null,
    'A manager explicitly changed an event workflow.',jsonb_build_object('workflowId',p_id,'enabled',p_enabled,'revision',r.revision));
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_signals(p_org text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  with anchor as (select statement_timestamp() as as_of,statement_timestamp()-interval '24 hours' as window_start),
    accepted as (select * from ambassadors_local_outcomes.accepted_workflows(p_org)),
    failed as (select * from ambassadors_local_outcomes.failed_workflows(p_org))
  select jsonb_build_object('periodHours',24,
    'completedPurchases',(select count(distinct o.id) from public.orders o join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id where o.org_id=p_org and o.status='simulated_completed' and r.created_at between a.window_start and a.as_of),
    'proactiveCustomers',(select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.consented and coalesce(x.message_preference,'proactive')='proactive'),
    'transactionalCustomers',(select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.consented and x.message_preference='transactional'),
    'optedOutCustomers',(select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.consented and x.message_preference='none'),
    'confirmationsAccepted',(select count(*) from accepted where workflow_id='purchase_confirmation' and accepted_at between a.window_start and a.as_of),
    'followupsAccepted',(select count(*) from accepted where workflow_id='personalized_followup' and accepted_at between a.window_start and a.as_of),
    'failedDeliveries',(select count(*) from failed where failed_at between a.window_start and a.as_of)) into v_result from anchor a;
  return v_result;
end $$;
drop function if exists public.ambassadors_local_workflow_reserve(text,text,text,uuid,text);
create or replace function public.ambassadors_local_workflow_reserve(p_org text,p_customer text,p_workflow text,p_receipt uuid,p_chat_hash text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.deliveries%rowtype;rule ambassadors_local_workflows.rules%rowtype;contact_row ambassadors_local_contacts.contacts%rowtype;o record;pref text;why text;is_new boolean:=false;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  if p_contact_purpose is not null and p_contact_purpose not in ('transactional','transactional_and_proactive') then raise exception 'INVALID_INPUT'; end if;
  select ord.id,ord.product_id,ord.quantity,ord.total_cents,c.name,c.consented,p.name as product_name into o
    from public.action_receipts a join public.orders ord on ord.id=a.order_id and ord.org_id=a.org_id
    join public.customers c on c.id=ord.customer_id and c.org_id=ord.org_id
    join public.products p on p.id=ord.product_id and p.org_id=ord.org_id
    where a.id=p_receipt and a.org_id=p_org and ord.customer_id=p_customer and ord.status='simulated_completed' for share of ord,c;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('workflow:'||p_workflow||':'||p_receipt::text,0));
  select * into r from ambassadors_local_workflows.deliveries where org_id=p_org and workflow_id=p_workflow and receipt_id=p_receipt for update;
  if found then
    if r.customer_id<>p_customer then raise exception 'CONFLICT'; end if;
    if r.status='sending' and (r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision
      or r.contact_purpose is distinct from p_contact_purpose or r.chat_hash is distinct from p_chat_hash) then
      raise exception 'CONFLICT';
    end if;
  else
    select * into rule from ambassadors_local_workflows.rules where id=p_workflow for share;
    if not found then raise exception 'NOT_FOUND'; end if;
    select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive') into pref;
    select * into contact_row from ambassadors_local_contacts.contacts where id=p_contact_id and org_id=p_org and customer_id=p_customer for share;
    why:=case when not o.consented then 'Profile consent is withdrawn.' when not rule.enabled then 'The workflow is disabled.'
      when pref='none' then 'The customer has disabled messages.' when p_workflow='personalized_followup' and pref<>'proactive' then 'The customer permits transactional messages only.'
      when contact_row.id is null or contact_row.status<>'active' or contact_row.revision is distinct from p_contact_revision or contact_row.purpose is distinct from p_contact_purpose
        or encode(public.digest(contact_row.chat_id,'sha256'),'hex') is distinct from p_chat_hash then 'The Telegram contact changed or is not configured.'
      when p_workflow='personalized_followup' and contact_row.purpose<>'transactional_and_proactive' then 'The Telegram contact permits transactional messages only.' else null end;
    insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,reason,contact_id,contact_revision,contact_purpose,bot_digest)
      values(p_org,p_customer,p_workflow,p_receipt,o.id,coalesce(p_chat_hash,''),case when why is null then 'sending' else 'skipped' end,why,p_contact_id,p_contact_revision,p_contact_purpose,contact_row.bot_digest) returning * into r;
    is_new:=true;
    perform public.ambassadors_emit_event(p_org,null,'workflow_'||case when why is null then 'triggered' else 'skipped' end,'brand_agent','ok','workflow.'||p_workflow,null,null,
      'A persisted purchase triggered an event-workflow decision.',jsonb_build_object('workflowId',p_workflow,'workflowReceiptId',r.id,'orderId',o.id,'status',r.status));
  end if;
  return jsonb_strip_nulls(jsonb_build_object('id',r.id,'workflowId',r.workflow_id,'orderId',r.order_id,'status',r.status,'reason',r.reason,'result',r.result_json,
    'newlyReserved',is_new,'customerName',o.name,'productName',o.product_name,'productId',o.product_id,'quantity',o.quantity,'totalCents',o.total_cents,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'chatHash',r.chat_hash));
end $$;
create or replace function public.ambassadors_local_workflow_settle(p_org text,p_customer text,p_id uuid,p_status text,p_result jsonb,p_message_id text,p_reason text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.deliveries%rowtype;
begin
  if p_org is distinct from 'northline' or p_status not in ('accepted','failed','unknown','skipped') or coalesce(length(p_reason),0)>400 then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_workflows.deliveries where id=p_id and org_id=p_org and customer_id=p_customer for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status<>'sending' then return; end if;
  update ambassadors_local_workflows.deliveries set status=p_status,result_json=p_result,message_id=p_message_id,reason=p_reason,updated_at=clock_timestamp() where id=r.id;
  perform public.ambassadors_emit_event(p_org,null,'workflow_'||p_status,'brand_agent',case when p_status='accepted' then 'ok' else p_status end,'workflow.'||r.workflow_id,null,null,
    'An event workflow has a persisted outcome.',jsonb_build_object('workflowId',r.workflow_id,'workflowReceiptId',r.id,'orderId',r.order_id,'status',p_status));
end $$;
create or replace function public.ambassadors_local_workflow_authorize(p_org text,p_customer text,p_id uuid)
returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.deliveries%rowtype;rule ambassadors_local_workflows.rules%rowtype;contact_row ambassadors_local_contacts.contacts%rowtype;consent boolean;pref text;why text;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  select * into r from ambassadors_local_workflows.deliveries where id=p_id and org_id=p_org and customer_id=p_customer for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status<>'sending' then return false; end if;
  select * into rule from ambassadors_local_workflows.rules where id=r.workflow_id for share;
  select consented into consent from public.customers where org_id=p_org and id=p_customer for share;
  select message_preference into pref from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer for share;
  pref:=coalesce(pref,'proactive');
  select * into contact_row from ambassadors_local_contacts.contacts where id=r.contact_id and org_id=p_org and customer_id=p_customer for share;
  why:=case when not coalesce(consent,false) then 'Profile consent is withdrawn.' when not rule.enabled then 'The workflow is disabled.'
    when pref='none' then 'The customer has disabled messages.' when r.workflow_id='personalized_followup' and pref<>'proactive' then 'The customer permits transactional messages only.'
    when contact_row.id is null or contact_row.status<>'active' or contact_row.revision is distinct from r.contact_revision or contact_row.purpose is distinct from r.contact_purpose
      or contact_row.bot_digest is distinct from r.bot_digest or encode(public.digest(contact_row.chat_id,'sha256'),'hex') is distinct from r.chat_hash then 'The Telegram contact changed or is no longer active.'
    when r.workflow_id='personalized_followup' and contact_row.purpose<>'transactional_and_proactive' then 'The Telegram contact permits transactional messages only.' else null end;
  if why is not null then
    update ambassadors_local_workflows.deliveries set status='skipped',reason=why,updated_at=clock_timestamp() where id=r.id;
    perform public.ambassadors_emit_event(p_org,null,'workflow_skipped','brand_agent','skipped','workflow.'||r.workflow_id,null,null,
      'A current workflow or contact policy prevented delivery.',jsonb_build_object('workflowId',r.workflow_id,'workflowReceiptId',r.id,'orderId',r.order_id,'status','skipped'));
    return false;
  end if;
  return true;
end $$;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_workflow_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-workflows.sql

-- BEGIN PORTED local-task-reasoning.sql
create schema if not exists ambassadors_local_reasoning;
revoke all on schema ambassadors_local_reasoning from public,anon,authenticated;
grant usage on schema ambassadors_local_reasoning to service_role;
create table if not exists ambassadors_local_reasoning.receipts (
  id uuid primary key default gen_random_uuid(), org_id text not null, customer_id text not null,
  task_id uuid not null, task_version integer not null, brain_revision bigint not null,
  idempotency_key text not null, fingerprint text not null,
  status text not null default 'generating' check(status in ('generating','ready','failed','unknown')),
  result_json jsonb, error_code text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key),unique(org_id,customer_id,task_id,task_version)
);
alter table ambassadors_local_reasoning.receipts enable row level security;
revoke all on ambassadors_local_reasoning.receipts from public,anon,authenticated;
grant select,insert,update on ambassadors_local_reasoning.receipts to service_role;
do $$ begin
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_reasoning' and tablename='receipts' and policyname='service_only') then
    create policy service_only on ambassadors_local_reasoning.receipts for all to service_role using(true) with check(true);
  end if;
end $$;
create or replace function ambassadors_local_reasoning.receipt_json(r ambassadors_local_reasoning.receipts,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',r.id,'taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'status',r.status,'result',r.result_json,'errorCode',r.error_code,'createdAt',r.created_at,'updatedAt',r.updated_at,'newlyReserved',p_new));
$$;
revoke all on function ambassadors_local_reasoning.receipt_json(ambassadors_local_reasoning.receipts,boolean) from public;
grant execute on function ambassadors_local_reasoning.receipt_json(ambassadors_local_reasoning.receipts,boolean) to service_role;
create or replace function public.ambassadors_local_reasoning_reserve(p_org text,p_actor text,p_task uuid,p_task_version integer,p_key text,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare t record; r ambassadors_local_reasoning.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_task_version is null or p_task_version<0 or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key)
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select x.*,c.consented,a.status as agent_status,a.brain_revision as current_brain into t
    from public.agent_tasks x join public.customers c on c.org_id=x.org_id and c.id=x.customer_id
    join public.customer_agents a on a.id=x.customer_agent_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,c,a;
  if not found or not t.consented or t.agent_status<>'active' then raise exception 'NOT_FOUND'; end if;
  if t.version<>p_task_version or t.state<>'input_required' or t.checkpoint_json->>'step'<>'proposals_ready' or t.brain_revision<>t.current_brain then raise exception 'CONFLICT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('local-reasoning:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_reasoning.receipts where org_id=p_org and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.task_version<>p_task_version or r.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
    return ambassadors_local_reasoning.receipt_json(r,false);
  end if;
  if exists(select 1 from ambassadors_local_reasoning.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and task_version=p_task_version) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_reasoning.receipts(org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint)
    values(p_org,p_actor,p_task,p_task_version,t.brain_revision,p_key,p_fingerprint) returning * into r;
  perform public.ambassadors_emit_event(p_org,null,'reasoning_requested','customer','ok','openai.reasoning',null,null,
    'A bounded model analysis was requested.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'taskVersion',p_task_version));
  return ambassadors_local_reasoning.receipt_json(r,true);
end $$;
create or replace function public.ambassadors_local_reasoning_settle(p_org text,p_actor text,p_task uuid,p_key text,p_fingerprint text,p_status text,p_result jsonb,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_reasoning.receipts%rowtype; t record;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('ready','failed','unknown') or coalesce(length(p_error_code),0)>80 then raise exception 'INVALID_INPUT'; end if;
  -- Match the reserve lock order before taking the receipt lock.
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select x.version,x.brain_revision,x.state,c.consented,a.brain_revision as current_brain,a.status as agent_status into t
    from public.agent_tasks x join public.customers c on c.org_id=x.org_id and c.id=x.customer_id
    join public.customer_agents a on a.id=x.customer_agent_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,c,a;
  select * into r from ambassadors_local_reasoning.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and idempotency_key=p_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
  if r.status<>'generating' then return ambassadors_local_reasoning.receipt_json(r,false); end if;
  if p_status='ready' then
    if t.version is null or not t.consented or t.agent_status<>'active' or t.state<>'input_required'
      or t.version<>r.task_version or t.brain_revision<>r.brain_revision or t.current_brain<>r.brain_revision then raise exception 'CONFLICT'; end if;
    if p_result is null or jsonb_typeof(p_result)<>'object' or length(p_result->>'summary') not between 1 and 2000
      or length(p_result->>'message') not between 1 and 4096 then raise exception 'INVALID_INPUT'; end if;
  elsif p_result is not null then raise exception 'INVALID_INPUT'; end if;
  update ambassadors_local_reasoning.receipts set status=p_status,result_json=p_result,error_code=p_error_code,updated_at=clock_timestamp() where id=r.id returning * into r;
  perform public.ambassadors_emit_event(p_org,null,'reasoning_'||p_status,'customer',case when p_status='ready' then 'ok' else 'failed' end,'openai.reasoning',null,null,
    'The bounded model analysis has a persisted outcome.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'status',p_status));
  return ambassadors_local_reasoning.receipt_json(r,false);
end $$;
create or replace function public.ambassadors_local_reasoning_get(p_org text,p_actor text,p_task uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_reasoning.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  select r0.* into r from ambassadors_local_reasoning.receipts r0
    join public.agent_tasks t on t.id=r0.task_id and t.org_id=r0.org_id and t.customer_id=r0.customer_id
    join public.customers c on c.id=t.customer_id and c.org_id=t.org_id
    join public.customer_agents a on a.id=t.customer_agent_id
    where r0.org_id=p_org and r0.customer_id=p_actor and r0.task_id=p_task and c.consented and a.status='active'
      and t.version=r0.task_version and t.brain_revision=r0.brain_revision and a.brain_revision=r0.brain_revision
    order by r0.created_at desc limit 1;
  if not found then raise exception 'NOT_FOUND'; end if;
  return ambassadors_local_reasoning.receipt_json(r,false);
end $$;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_reasoning_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-task-reasoning.sql

-- BEGIN PORTED local-outreach-telegram.sql
create schema if not exists ambassadors_local_telegram;
revoke all on schema ambassadors_local_telegram from public, anon, authenticated;
grant usage on schema ambassadors_local_telegram to service_role;
create table if not exists ambassadors_local_telegram.receipts (
  id uuid primary key default gen_random_uuid(), org_id text not null,
  customer_id text not null,
  task_id uuid not null, task_version integer not null check(task_version>=0),
  idempotency_key text not null, fingerprint text not null, chat_hash text not null,
  contact_id uuid, contact_revision integer, contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive')),
  status text not null default 'sending' check(status in ('sending','accepted','failed','unknown')),
  message_id text, provider_status text, error_code text,
  created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key), unique(org_id,customer_id,task_id,task_version)
);
alter table ambassadors_local_telegram.receipts add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.receipts add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.receipts add column if not exists contact_purpose text;
alter table ambassadors_local_telegram.receipts drop constraint if exists receipts_customer_id_check;
create table if not exists ambassadors_local_telegram.callbacks (
  handle_hash text primary key, receipt_id uuid not null references ambassadors_local_telegram.receipts(id),
  source_component_id text not null, action_name text not null check(action_name in ('resume_task','cancel_task')),
  expires_at timestamptz not null, contact_id uuid, contact_revision integer, contact_purpose text
);
alter table ambassadors_local_telegram.callbacks add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.callbacks add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.callbacks add column if not exists contact_purpose text;
create table if not exists ambassadors_local_telegram.offsets (bot_digest text primary key, update_offset bigint not null default 0);
alter table ambassadors_local_telegram.receipts enable row level security;
alter table ambassadors_local_telegram.callbacks enable row level security;
alter table ambassadors_local_telegram.offsets enable row level security;
revoke all on all tables in schema ambassadors_local_telegram from public,anon,authenticated;
grant select,insert,update on all tables in schema ambassadors_local_telegram to service_role;
do $$ declare t text; begin
  foreach t in array array['receipts','callbacks','offsets'] loop
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram.%I for all to service_role using (true) with check (true)',t);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_telegram.receipt_json(r ambassadors_local_telegram.receipts, p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,
    'status',r.status,'messageId',r.message_id,'providerStatus',r.provider_status,'errorCode',r.error_code,
    'createdAt',r.created_at,'updatedAt',r.updated_at,'newlyReserved',p_new);
$$;
revoke all on function ambassadors_local_telegram.receipt_json(ambassadors_local_telegram.receipts,boolean) from public;
grant execute on function ambassadors_local_telegram.receipt_json(ambassadors_local_telegram.receipts,boolean) to service_role;
drop function if exists public.ambassadors_local_telegram_reserve(text,text,uuid,integer,text,text,text,jsonb);
create or replace function public.ambassadors_local_telegram_reserve(
  p_org text,p_actor text,p_task uuid,p_task_version integer,p_key text,p_fingerprint text,p_chat_hash text,p_callbacks jsonb,
  p_bot_digest text default null,p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype; cb jsonb; task_row record; message_preference text;contact jsonb;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select p.message_preference into message_preference from ambassadors_local_context.profiles p
    where p.org_id=p_org and p.customer_id=p_actor for update;
  if found and message_preference<>'proactive' then raise exception 'CONSENT_REQUIRED'; end if;
  if p_task_version is null or p_task_version<0 or length(p_key) not between 8 and 160 or p_key<>trim(p_key)
    or p_fingerprint !~ '^[a-f0-9]{64}$' or p_chat_hash !~ '^[a-f0-9]{64}$' or p_bot_digest !~ '^[a-f0-9]{64}$'
    or p_contact_id is null or p_contact_revision is null or p_contact_revision<1 or p_contact_purpose is distinct from 'transactional_and_proactive'
    or jsonb_typeof(p_callbacks)<>'array' or jsonb_array_length(p_callbacks)>2 then raise exception 'INVALID_INPUT'; end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_actor,p_bot_digest,'proactive',p_contact_id,p_contact_revision);
  if contact is null or contact->>'purpose' is distinct from p_contact_purpose
    or encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat_hash then raise exception 'CONSENT_REQUIRED'; end if;
  select t.*,a.status as agent_status,a.brain_revision as current_brain,c.consented into task_row
    from public.agent_tasks t join public.customer_agents a on a.id=t.customer_agent_id
    join public.customers c on c.id=t.customer_id and c.org_id=t.org_id
    where t.id=p_task and t.org_id=p_org and t.customer_id=p_actor for update of t,a,c;
  if not found or not task_row.consented or task_row.agent_status<>'active' then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('local-telegram:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.task_version<>p_task_version or r.fingerprint<>p_fingerprint or r.chat_hash<>p_chat_hash
      or r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
    if r.status='sending' and r.contact_id is null then raise exception 'CONFLICT'; end if;
    return ambassadors_local_telegram.receipt_json(r,false);
  end if;
  if task_row.version<>p_task_version or task_row.state='canceled' or task_row.brain_revision<>task_row.current_brain then raise exception 'CONFLICT'; end if;
  if exists(select 1 from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and task_version=p_task_version) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose)
    values(p_org,p_actor,p_task,p_task_version,p_key,p_fingerprint,p_chat_hash,p_contact_id,p_contact_revision,p_contact_purpose) returning * into r;
  for cb in select value from jsonb_array_elements(p_callbacks) loop
    if cb->>'handleHash' !~ '^[a-f0-9]{64}$' or cb->>'actionName' not in ('resume_task','cancel_task')
      or cb->>'sourceComponentId' <> (case when cb->>'actionName'='resume_task' then 'resume-task' else 'cancel-task' end)
      or (cb->>'expiresAt')::timestamptz<=clock_timestamp() or (cb->>'expiresAt')::timestamptz>clock_timestamp()+interval '1 hour'
      or (cb->>'actionName'='resume_task' and task_row.state='input_required') then raise exception 'INVALID_INPUT'; end if;
    insert into ambassadors_local_telegram.callbacks(handle_hash,receipt_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose)
      values(cb->>'handleHash',r.id,cb->>'sourceComponentId',cb->>'actionName',(cb->>'expiresAt')::timestamptz,p_contact_id,p_contact_revision,p_contact_purpose);
  end loop;
  perform public.ambassadors_emit_event(p_org,null,'telegram_send_reserved','customer','ok','telegram.send',null,null,
    'A local Telegram message was reserved.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'taskVersion',p_task_version));
  return ambassadors_local_telegram.receipt_json(r,true);
end $$;
drop function if exists public.ambassadors_local_telegram_settle(text,text,uuid,text,text,text,text,text);
create or replace function public.ambassadors_local_telegram_settle(
  p_org text,p_actor text,p_task uuid,p_key text,p_fingerprint text,p_status text,p_message_id text,p_error_code text,
  p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('accepted','failed','unknown') or (p_status='accepted' and coalesce(length(p_message_id),0)=0)
    or coalesce(length(p_message_id),0)>128 or coalesce(length(p_error_code),0)>80 then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and idempotency_key=p_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
  if r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
  if r.status<>'sending' then return ambassadors_local_telegram.receipt_json(r,false); end if;
  update ambassadors_local_telegram.receipts set status=p_status,provider_status=p_status,message_id=coalesce(p_message_id,message_id),error_code=p_error_code,updated_at=clock_timestamp() where id=r.id returning * into r;
  perform public.ambassadors_emit_event(p_org,null,'telegram_send_'||p_status,'customer','ok','telegram.send',null,null,
    'The local Telegram attempt has a persisted provider outcome.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'status',p_status));
  return ambassadors_local_telegram.receipt_json(r,false);
end $$;
create or replace function public.ambassadors_local_telegram_note_intro(p_org text,p_actor text,p_task uuid,p_key text,p_fingerprint text,p_message_id text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or p_message_id is null or length(p_message_id)>128 then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and idempotency_key=p_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.fingerprint<>p_fingerprint or (r.message_id is not null and r.message_id<>p_message_id) then raise exception 'CONFLICT'; end if;
  update ambassadors_local_telegram.receipts set message_id=p_message_id,provider_status='intro_accepted',updated_at=clock_timestamp() where id=r.id and status='sending';
end $$;
create or replace function public.ambassadors_local_telegram_get(p_org text,p_actor text,p_task uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and id=p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return ambassadors_local_telegram.receipt_json(r,false);
end $$;
create or replace function public.ambassadors_local_telegram_resolve_callback(p_org text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,
    'sourceComponentId',c.source_component_id,'actionName',c.action_name,'receiptId',r.id,'expiresAt',c.expires_at,'messageId',r.message_id)
    into result from ambassadors_local_telegram.callbacks c join ambassadors_local_telegram.receipts r on r.id=c.receipt_id
    where r.org_id=p_org and r.chat_hash=p_chat_hash and c.handle_hash=p_handle_hash and c.expires_at>clock_timestamp()
      and r.status='accepted' and r.message_id is not null
      and exists(select 1 from ambassadors_local_contacts.contacts contact join public.customers customer on customer.id=contact.customer_id and customer.org_id=contact.org_id
        where contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id and contact.status='active'
          and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.purpose='transactional_and_proactive'
          and customer.consented and coalesce((select profile.message_preference from ambassadors_local_context.profiles profile
            where profile.org_id=contact.org_id and profile.customer_id=contact.customer_id),'proactive')='proactive'
          and encode(public.digest(contact.chat_id,'sha256'),'hex')=r.chat_hash);
  if result is null then raise exception 'NOT_FOUND'; end if;
  return result;
end $$;
create or replace function public.ambassadors_local_telegram_get_offset(p_bot_digest text)
returns bigint language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_bot_digest !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  return coalesce((select update_offset from ambassadors_local_telegram.offsets where bot_digest=p_bot_digest),0);
end $$;
create or replace function public.ambassadors_local_telegram_set_offset(p_bot_digest text,p_offset bigint)
returns bigint language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result bigint;
begin
  if p_bot_digest !~ '^[a-f0-9]{64}$' or p_offset is null or p_offset<0 then raise exception 'INVALID_INPUT'; end if;
  insert into ambassadors_local_telegram.offsets(bot_digest,update_offset) values(p_bot_digest,p_offset)
    on conflict(bot_digest) do update set update_offset=greatest(ambassadors_local_telegram.offsets.update_offset,excluded.update_offset)
    returning update_offset into result;
  return result;
end $$;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_telegram_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-outreach-telegram.sql

-- BEGIN PORTED local-telegram-shopping.sql
create table if not exists ambassadors_local_telegram.children (
  id uuid primary key default gen_random_uuid(),parent_id uuid not null references ambassadors_local_telegram.receipts(id),
  org_id text not null,customer_id text not null,task_id uuid not null,task_version integer not null,product_id text not null,
  chat_hash text not null,idempotency_key text not null,fingerprint text not null,
  contact_id uuid,contact_revision integer,contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive')),
  status text not null default 'sending' check(status in ('sending','accepted','failed','unknown')),
  message_id text,provider_status text,error_code text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key),unique(parent_id,product_id)
);
alter table ambassadors_local_telegram.children add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.children add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.children add column if not exists contact_purpose text;
alter table ambassadors_local_telegram.children add column if not exists feedback_revision integer;
alter table ambassadors_local_telegram.children add column if not exists brain_revision bigint;
create table if not exists ambassadors_local_telegram.product_callbacks (
  handle_hash text primary key,child_id uuid not null references ambassadors_local_telegram.children(id),
  source_component_id text not null,action_name text not null check(action_name in ('explain_product','choose_product','more_options')),
  expires_at timestamptz not null,contact_id uuid,contact_revision integer,contact_purpose text
);
alter table ambassadors_local_telegram.product_callbacks add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.product_callbacks add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.product_callbacks add column if not exists contact_purpose text;
alter table ambassadors_local_telegram.product_callbacks add column if not exists expected_feedback_revision integer;
alter table ambassadors_local_telegram.product_callbacks drop constraint if exists product_callbacks_action_name_check;
alter table ambassadors_local_telegram.product_callbacks add constraint product_callbacks_action_name_check check(action_name in ('explain_product','choose_product','more_options','feedback_more_like_this','feedback_not_for_me','feedback_clear','show_updated_picks','pause_recommendations','request_fresh_recommendations'));
create table if not exists ambassadors_local_telegram.selections (
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null,task_id uuid not null,task_version integer not null,
  product_id text not null,price_cents integer not null,idempotency_key text not null,created_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key)
);
do $$ declare t text; begin
  foreach t in array array['children','product_callbacks','selections'] loop
    execute format('alter table ambassadors_local_telegram.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_telegram.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_telegram.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_telegram.child_json(r ambassadors_local_telegram.children,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'parentReceiptId',r.parent_id,'taskId',r.task_id,'customerId',r.customer_id,
    'taskVersion',r.task_version,'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,
    'productId',r.product_id,'status',r.status,'messageId',r.message_id,'providerStatus',r.provider_status,
    'errorCode',r.error_code,'createdAt',r.created_at,'updatedAt',r.updated_at,'newlyReserved',p_new);
$$;
revoke all on function ambassadors_local_telegram.child_json(ambassadors_local_telegram.children,boolean) from public;
grant execute on function ambassadors_local_telegram.child_json(ambassadors_local_telegram.children,boolean) to service_role;
drop function if exists public.ambassadors_local_telegram_child_reserve(text,text,uuid,uuid,integer,text,text,text,text,jsonb);
create or replace function public.ambassadors_local_telegram_child_reserve(
  p_org text,p_actor text,p_task uuid,p_parent_id uuid,p_task_version integer,p_product_id text,p_key text,p_fingerprint text,p_chat_hash text,p_callbacks jsonb,
  p_bot_digest text default null,p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare parent ambassadors_local_telegram.receipts%rowtype;r ambassadors_local_telegram.children%rowtype;cb jsonb;t record;message_preference text;contact jsonb;feedback_revision integer;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select p.message_preference into message_preference from ambassadors_local_context.profiles p
    where p.org_id=p_org and p.customer_id=p_actor for update;
  if found and message_preference<>'proactive' then raise exception 'CONSENT_REQUIRED'; end if;
  if length(p_key) not between 8 and 160 or p_fingerprint !~ '^[a-f0-9]{64}$' or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_bot_digest !~ '^[a-f0-9]{64}$' or p_contact_id is null or p_contact_revision is null or p_contact_revision<1
    or p_contact_purpose is distinct from 'transactional_and_proactive'
    or jsonb_typeof(p_callbacks)<>'array' or jsonb_array_length(p_callbacks)>7 then raise exception 'INVALID_INPUT'; end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_actor,p_bot_digest,'proactive',p_contact_id,p_contact_revision);
  if contact is null or contact->>'purpose' is distinct from p_contact_purpose
    or encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat_hash then raise exception 'CONSENT_REQUIRED'; end if;
  if exists(select 1 from jsonb_array_elements(p_callbacks) c where c->>'actionName'='pause_recommendations') and
    (contact->>'mode' is distinct from 'customer_linked' or contact->>'verifiedAt' is null
      or not exists(select 1 from ambassadors_local_contacts.contacts c where c.id=p_contact_id and c.mode='customer_linked'
        and c.verified_at is not null and c.sender_id=c.chat_id)
      or (select count(*) from jsonb_array_elements(p_callbacks) c where c->>'actionName'='pause_recommendations')<>1
      or exists(select 1 from jsonb_array_elements(p_callbacks) c where c->>'actionName'='pause_recommendations' and c->>'sourceComponentId' is distinct from 'pause-recommendations-0'))
    then raise exception 'INVALID_INPUT'; end if;
  if exists(select 1 from jsonb_array_elements(p_callbacks) c where c->>'actionName'='request_fresh_recommendations') and
    (contact->>'mode' is distinct from 'customer_linked' or contact->>'verifiedAt' is null
      or not exists(select 1 from ambassadors_local_contacts.contacts c where c.id=p_contact_id and c.mode='customer_linked' and c.verified_at is not null and c.sender_id=c.chat_id)
      or (select count(*) from jsonb_array_elements(p_callbacks) c where c->>'actionName'='request_fresh_recommendations')<>1
      or exists(select 1 from jsonb_array_elements(p_callbacks) c where c->>'actionName'='request_fresh_recommendations' and c->>'sourceComponentId' is distinct from 'fresh-recommendations-0'))
    then raise exception 'INVALID_INPUT';end if;
  select x.version,x.state,x.brain_revision,a.brain_revision as current_brain,c.consented,c.budget_cents into t from public.agent_tasks x
    join public.customer_agents a on a.id=x.customer_agent_id join public.customers c on c.id=x.customer_id and c.org_id=x.org_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,a,c;
  if not found or not t.consented then raise exception 'NOT_FOUND'; end if;
  select * into parent from ambassadors_local_telegram.receipts where id=p_parent_id and org_id=p_org and customer_id=p_actor and task_id=p_task for update;
  if not found or parent.chat_hash<>p_chat_hash or parent.task_version<>p_task_version
    or parent.contact_id is distinct from p_contact_id or parent.contact_revision is distinct from p_contact_revision or parent.contact_purpose is distinct from p_contact_purpose then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('telegram-child:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_telegram.children where org_id=p_org and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.parent_id<>p_parent_id or r.product_id<>p_product_id or r.fingerprint<>p_fingerprint or r.chat_hash<>p_chat_hash
      or r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
    return ambassadors_local_telegram.child_json(r,false);
  end if;
  if t.version<>p_task_version or t.state<>'input_required' or t.brain_revision<>t.current_brain or parent.status not in ('sending','accepted') then raise exception 'CONFLICT'; end if;
  if not exists(select 1 from ambassadors_local_reasoning.receipts rr,jsonb_array_elements(rr.result_json->'candidateRationales') item
    join public.products p on p.id=item->>'productId' and p.org_id=p_org
    where rr.org_id=p_org and rr.customer_id=p_actor and rr.task_id=p_task and rr.task_version=p_task_version and rr.status='ready'
      and item->>'productId'=p_product_id and (item->>'priceCents')::integer=p.price_cents and p.price_cents<=t.budget_cents
      and exists(select 1 from public.inventory i where i.org_id=p_org and i.product_id=p.id and i.qty>0)) then raise exception 'CONFLICT'; end if;
  if exists(select 1 from ambassadors_local_telegram.children where parent_id=p_parent_id and product_id=p_product_id) then raise exception 'CONFLICT'; end if;
  if exists(select 1 from jsonb_array_elements(p_callbacks) c where c->>'actionName'='pause_recommendations')
    and exists(select 1 from ambassadors_local_telegram.product_callbacks c join ambassadors_local_telegram.children child on child.id=c.child_id
      where child.parent_id=p_parent_id and c.action_name='pause_recommendations') then raise exception 'CONFLICT'; end if;
  if exists(select 1 from jsonb_array_elements(p_callbacks) c where c->>'actionName'='request_fresh_recommendations')
    and exists(select 1 from ambassadors_local_telegram.product_callbacks c join ambassadors_local_telegram.children child on child.id=c.child_id
      where child.parent_id=p_parent_id and c.action_name='request_fresh_recommendations') then raise exception 'CONFLICT';end if;
  select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=p_actor and org_id=p_org),0) into feedback_revision;
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,feedback_revision,brain_revision)
    values(p_parent_id,p_org,p_actor,p_task,p_task_version,p_product_id,p_chat_hash,p_key,p_fingerprint,p_contact_id,p_contact_revision,p_contact_purpose,feedback_revision,t.brain_revision) returning * into r;
  for cb in select value from jsonb_array_elements(p_callbacks) loop
    if cb->>'handleHash' !~ '^[a-f0-9]{64}$' or cb->>'actionName' not in ('explain_product','choose_product','more_options','feedback_more_like_this','feedback_not_for_me','feedback_clear','show_updated_picks','pause_recommendations','request_fresh_recommendations')
      or length(cb->>'sourceComponentId') not between 1 and 160 or (cb->>'expiresAt')::timestamptz<=clock_timestamp()
      or (cb->>'expiresAt')::timestamptz>clock_timestamp()+(case when cb->>'actionName' in ('pause_recommendations','request_fresh_recommendations') then interval '30 days' else interval '1 hour' end) then raise exception 'INVALID_INPUT'; end if;
    if cb->>'actionName' in ('feedback_more_like_this','feedback_not_for_me','feedback_clear','show_updated_picks') and
      (jsonb_typeof(cb->'expectedFeedbackRevision') is distinct from 'number' or cb->>'expectedFeedbackRevision' is distinct from feedback_revision::text) then raise exception 'CONFLICT';end if;
    insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose,expected_feedback_revision)
      values(cb->>'handleHash',r.id,cb->>'sourceComponentId',cb->>'actionName',(cb->>'expiresAt')::timestamptz,p_contact_id,p_contact_revision,p_contact_purpose,case when cb->>'actionName' in ('feedback_more_like_this','feedback_not_for_me','feedback_clear','show_updated_picks') then feedback_revision else null end);
  end loop;
  return ambassadors_local_telegram.child_json(r,true);
end $$;
drop function if exists public.ambassadors_local_telegram_child_settle(text,text,uuid,uuid,text,text,text);
create or replace function public.ambassadors_local_telegram_child_settle(p_org text,p_actor text,p_task uuid,p_id uuid,p_status text,p_message_id text,p_error_code text,
  p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.children%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('accepted','failed','unknown') or (p_status='accepted' and coalesce(length(p_message_id),0)=0) then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_telegram.children where id=p_id and org_id=p_org and customer_id=p_actor and task_id=p_task for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
  if r.status='sending' then
    update ambassadors_local_telegram.children set status=p_status,message_id=p_message_id,provider_status=p_status,error_code=p_error_code,updated_at=clock_timestamp() where id=r.id returning * into r;
  end if;
  return ambassadors_local_telegram.child_json(r,false);
end $$;
create or replace function public.ambassadors_local_telegram_product_resolve_callback(p_org text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'productId',r.product_id,
    'sourceComponentId',c.source_component_id,'actionName',c.action_name,'childReceiptId',r.id,'receiptId',r.parent_id,
    'expiresAt',c.expires_at,'messageId',r.message_id)||case when c.expected_feedback_revision is not null then jsonb_build_object('expectedFeedbackRevision',c.expected_feedback_revision) else '{}'::jsonb end into result
    from ambassadors_local_telegram.product_callbacks c join ambassadors_local_telegram.children r on r.id=c.child_id
    where r.org_id=p_org and r.chat_hash=p_chat_hash and c.handle_hash=p_handle_hash and c.action_name not in ('pause_recommendations','request_fresh_recommendations') and c.expires_at>clock_timestamp() and r.status='accepted' and r.message_id is not null
      and exists(select 1 from ambassadors_local_contacts.contacts contact join public.customers customer on customer.id=contact.customer_id and customer.org_id=contact.org_id
        where contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id and contact.status='active'
          and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.purpose='transactional_and_proactive'
          and customer.consented and coalesce((select profile.message_preference from ambassadors_local_context.profiles profile
            where profile.org_id=contact.org_id and profile.customer_id=contact.customer_id),'proactive')='proactive'
          and encode(public.digest(contact.chat_id,'sha256'),'hex')=r.chat_hash);
  if result is null then raise exception 'NOT_FOUND'; end if;
  return result;
end $$;
create or replace function public.ambassadors_local_telegram_select_product(p_org text,p_actor text,p_task uuid,p_task_version integer,p_product_id text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare t record;r ambassadors_local_telegram.selections%rowtype;v_price integer;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select x.version,x.state,x.brain_revision,a.brain_revision as current_brain,c.consented,c.budget_cents into t from public.agent_tasks x
    join public.customer_agents a on a.id=x.customer_agent_id join public.customers c on c.id=x.customer_id and c.org_id=x.org_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,a,c;
  if not found or not t.consented then raise exception 'NOT_FOUND'; end if;
  if t.version<>p_task_version or t.state<>'input_required' or t.brain_revision<>t.current_brain then raise exception 'CONFLICT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('telegram-select:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_telegram.selections where org_id=p_org and idempotency_key=p_key;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.task_version<>p_task_version or r.product_id<>p_product_id then raise exception 'CONFLICT'; end if;
  else
    select p.price_cents into v_price from public.products p where p.org_id=p_org and p.id=p_product_id and p.price_cents<=t.budget_cents
      and exists(select 1 from public.inventory i where i.org_id=p_org and i.product_id=p.id and i.qty>0)
      and exists(select 1 from ambassadors_local_reasoning.receipts rr,jsonb_array_elements(rr.result_json->'candidateRationales') item
        where rr.org_id=p_org and rr.customer_id=p_actor and rr.task_id=p_task and rr.task_version=p_task_version and rr.status='ready'
          and item->>'productId'=p.id and (item->>'priceCents')::integer=p.price_cents);
    if not found then raise exception 'CONFLICT'; end if;
    insert into ambassadors_local_telegram.selections(org_id,customer_id,task_id,task_version,product_id,price_cents,idempotency_key)
      values(p_org,p_actor,p_task,p_task_version,p_product_id,v_price,p_key) returning * into r;
    perform public.ambassadors_emit_event(p_org,null,'product_selected','customer','ok','shopping.select',null,null,
      'A product was selected for separate purchase review; no order was created.',jsonb_build_object('selectionId',r.id,'taskId',p_task,'productId',p_product_id));
  end if;
  return jsonb_build_object('id',r.id,'taskId',r.task_id,'taskVersion',r.task_version,'customerId',r.customer_id,'productId',r.product_id,
    'priceCents',r.price_cents,'state','selected','purchaseApprovalRequired',true,'createdAt',r.created_at);
end $$;
-- Mandatory final authorization for a newly reserved recommendation provider call.
-- This is a database authorization boundary, not a lock held across the network.
create or replace function public.ambassadors_local_recommendation_dispatch_guard(
  p_org text,p_actor text,p_task uuid,p_task_version integer,p_receipt uuid,p_fingerprint text,p_child boolean
) returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_customer public.customers%rowtype;v_agent public.customer_agents%rowtype;v_task public.agent_tasks%rowtype;
  v_parent ambassadors_local_telegram.receipts%rowtype;v_child ambassadors_local_telegram.children%rowtype;
  v_contact uuid;v_contact_revision integer;v_purpose text;v_chat_hash text;v_consent uuid;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_task is null or p_task_version is null or p_receipt is null
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' or p_child is null then return false;end if;
  select * into v_customer from public.customers where org_id=p_org and id=p_actor for update;
  if not found or not v_customer.consented then return false;end if;
  select * into v_agent from public.customer_agents where org_id=p_org and customer_id=p_actor for update;
  if not found or v_agent.status<>'active' then return false;end if;
  select * into v_task from public.agent_tasks where id=p_task and org_id=p_org and customer_id=p_actor and customer_agent_id=v_agent.id for update;
  if not found or v_task.version<>p_task_version or v_task.brain_revision<>v_agent.brain_revision
    or v_task.state='canceled' then return false;end if;
  if p_child and (v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return false;end if;
  select id into v_consent from public.agent_memory_consents where org_id=p_org and customer_id=p_actor and customer_agent_id=v_agent.id
    and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  if v_task.memory_consent_id is distinct from v_consent then return false;end if;
  if coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_actor),'proactive')<>'proactive' then return false;end if;
  if p_child then
    select * into v_child from ambassadors_local_telegram.children where id=p_receipt and org_id=p_org and customer_id=p_actor and task_id=p_task for update;
    if not found or v_child.task_version<>p_task_version or v_child.fingerprint<>p_fingerprint or v_child.status<>'sending' or v_child.message_id is not null then return false;end if;
    select * into v_parent from ambassadors_local_telegram.receipts where id=v_child.parent_id and org_id=p_org and customer_id=p_actor and task_id=p_task;
    if not found or v_parent.task_version<>p_task_version or v_parent.status not in ('sending','accepted')
      or v_parent.contact_id is distinct from v_child.contact_id or v_parent.contact_revision is distinct from v_child.contact_revision
      or v_parent.contact_purpose is distinct from v_child.contact_purpose or v_parent.chat_hash<>v_child.chat_hash then return false;end if;
    v_contact:=v_child.contact_id;v_contact_revision:=v_child.contact_revision;v_purpose:=v_child.contact_purpose;v_chat_hash:=v_child.chat_hash;
  else
    select * into v_parent from ambassadors_local_telegram.receipts where id=p_receipt and org_id=p_org and customer_id=p_actor and task_id=p_task for update;
    if not found or v_parent.task_version<>p_task_version or v_parent.fingerprint<>p_fingerprint or v_parent.status<>'sending' or v_parent.message_id is not null then return false;end if;
    v_contact:=v_parent.contact_id;v_contact_revision:=v_parent.contact_revision;v_purpose:=v_parent.contact_purpose;v_chat_hash:=v_parent.chat_hash;
  end if;
  return exists(select 1 from ambassadors_local_contacts.contacts where id=v_contact and org_id=p_org and customer_id=p_actor and status='active'
    and revision=v_contact_revision and purpose=v_purpose and purpose='transactional_and_proactive'
    and encode(public.digest(chat_id,'sha256'),'hex')=v_chat_hash);
end $$;
revoke all on function public.ambassadors_local_recommendation_dispatch_guard(text,text,uuid,integer,uuid,text,boolean) from public,anon,authenticated;
grant execute on function public.ambassadors_local_recommendation_dispatch_guard(text,text,uuid,integer,uuid,text,boolean) to service_role;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_telegram_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-telegram-shopping.sql

-- BEGIN PORTED local-telegram-preferences.sql
create schema if not exists ambassadors_local_telegram_preferences;
revoke all on schema ambassadors_local_telegram_preferences from public,anon,authenticated;
grant usage on schema ambassadors_local_telegram_preferences to service_role;
create table if not exists ambassadors_local_telegram_preferences.pauses(
  id uuid primary key default gen_random_uuid(),org_id text not null,bot_digest text not null,handle_hash text not null,
  customer_id text not null references public.customers(id) on delete cascade,child_id uuid not null references ambassadors_local_telegram.children(id),
  binding_json jsonb not null,message_id text not null,callback_id text not null,update_id bigint not null,
  previous_preference text not null check(previous_preference in ('proactive','transactional','none')),
  preference text not null check(preference in ('transactional','none')),changed boolean not null,
  previous_context_revision integer not null,context_revision integer not null,
  applied_at timestamptz not null default clock_timestamp(),unique(bot_digest,handle_hash)
);
alter table ambassadors_local_telegram_preferences.pauses enable row level security;
revoke all on ambassadors_local_telegram_preferences.pauses from public,anon,authenticated,service_role;
grant select,insert on ambassadors_local_telegram_preferences.pauses to service_role;
do $$ begin
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram_preferences' and tablename='pauses' and policyname='service_only') then
    create policy service_only on ambassadors_local_telegram_preferences.pauses for all to service_role using(true) with check(true);
  end if;
end $$;
create or replace function ambassadors_local_telegram_preferences.receipt(r ambassadors_local_telegram_preferences.pauses,p_replayed boolean)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'customerId',r.customer_id,'childReceiptId',r.child_id,
    'previousPreference',r.previous_preference,'preference',r.preference,'changed',r.changed,'replayed',p_replayed,
    'previousContextRevision',r.previous_context_revision,'contextRevision',r.context_revision,'appliedAt',r.applied_at);
$$;
create or replace function public.ambassadors_local_telegram_pause_resolve(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  if p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'productId',r.product_id,
    'sourceComponentId',cb.source_component_id,'actionName',cb.action_name,'childReceiptId',r.id,'receiptId',r.parent_id,
    'expiresAt',cb.expires_at,'messageId',r.message_id) into result
    from ambassadors_local_telegram.product_callbacks cb
    join ambassadors_local_telegram.children r on r.id=cb.child_id
    join ambassadors_local_telegram.receipts parent on parent.id=r.parent_id and parent.org_id=r.org_id and parent.customer_id=r.customer_id
      and parent.task_id=r.task_id and parent.task_version=r.task_version and parent.chat_hash=r.chat_hash
      and parent.contact_id=r.contact_id and parent.contact_revision=r.contact_revision and parent.contact_purpose=r.contact_purpose
    join ambassadors_local_contacts.contacts contact on contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id
    join public.customers customer on customer.id=r.customer_id and customer.org_id=r.org_id
    where r.org_id=p_org and r.chat_hash=p_chat_hash and cb.handle_hash=p_handle_hash and cb.expires_at>clock_timestamp()
      and cb.action_name='pause_recommendations' and cb.source_component_id='pause-recommendations-0'
      and cb.contact_id=r.contact_id and cb.contact_revision=r.contact_revision and cb.contact_purpose=r.contact_purpose
      and r.status='accepted' and coalesce(length(r.message_id),0)>0 and customer.consented
      and contact.status='active' and contact.mode='customer_linked' and contact.verified_at is not null
      and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.bot_digest=p_bot_digest
      and contact.sender_id=contact.chat_id and contact.chat_id ~ '^[1-9][0-9]{0,15}$'
      and case when contact.chat_id ~ '^[1-9][0-9]{0,15}$' then contact.chat_id::numeric<=9007199254740991 else false end
      and encode(public.digest(contact.chat_id,'sha256'),'hex')=p_chat_hash;
  if result is null then raise exception 'NOT_FOUND'; end if;
  return result;
end $$;
create or replace function public.ambassadors_local_telegram_pause_apply(
  p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare binding jsonb;fresh jsonb;customer text;key text;r ambassadors_local_telegram_preferences.pauses%rowtype;
  before_preference text;after_preference text;before_revision integer;after_revision integer;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT'; end if;
  if p_message_id is null or p_message_id !~ '^[1-9][0-9]{0,19}$' or p_callback_id is null or length(p_callback_id) not between 1 and 128
    or p_update_id is null or p_update_id<0 or p_update_id>9007199254740991 then raise exception 'INVALID_INPUT'; end if;
  binding:=public.ambassadors_local_telegram_pause_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  customer:=binding->>'customerId';key:='telegram-pause:'||p_bot_digest||':'||p_handle_hash;
  perform pg_advisory_xact_lock(hashtextextended('telegram-pause:'||p_bot_digest||':'||p_handle_hash,0));
  -- Match the canonical setter's lock before acquiring its customer row.
  perform pg_advisory_xact_lock(hashtextextended('context:'||p_org||':'||customer||':'||key,0));
  perform 1 from public.customers where org_id=p_org and id=customer for update;
  perform 1 from ambassadors_local_contacts.contacts where id=(binding->>'contactId')::uuid for share;
  fresh:=public.ambassadors_local_telegram_pause_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  if fresh is distinct from binding or fresh->>'messageId' is distinct from p_message_id then raise exception 'CONFLICT'; end if;
  select * into r from ambassadors_local_telegram_preferences.pauses where bot_digest=p_bot_digest and handle_hash=p_handle_hash;
  if found then
    if r.org_id<>p_org or r.customer_id<>customer or r.binding_json is distinct from fresh or r.message_id<>p_message_id then raise exception 'CONFLICT'; end if;
    return ambassadors_local_telegram_preferences.receipt(r,true);
  end if;
  select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=customer),'proactive'),
    coalesce((select revision from ambassadors_local_context.profiles where org_id=p_org and customer_id=customer),0)
    into before_preference,before_revision;
  after_preference:=case when before_preference='proactive' then 'transactional' else before_preference end;
  if before_preference='proactive' then perform public.ambassadors_local_context_preference(p_org,customer,'transactional',key); end if;
  select coalesce((select revision from ambassadors_local_context.profiles where org_id=p_org and customer_id=customer),0) into after_revision;
  insert into ambassadors_local_telegram_preferences.pauses(org_id,bot_digest,handle_hash,customer_id,child_id,binding_json,message_id,callback_id,update_id,
    previous_preference,preference,changed,previous_context_revision,context_revision)
    values(p_org,p_bot_digest,p_handle_hash,customer,(fresh->>'childReceiptId')::uuid,fresh,p_message_id,p_callback_id,p_update_id,
      before_preference,after_preference,before_preference<>after_preference,before_revision,after_revision) returning * into r;
  return ambassadors_local_telegram_preferences.receipt(r,false);
end $$;
revoke all on function ambassadors_local_telegram_preferences.receipt(ambassadors_local_telegram_preferences.pauses,boolean) from public,anon,authenticated;
grant execute on function ambassadors_local_telegram_preferences.receipt(ambassadors_local_telegram_preferences.pauses,boolean) to service_role;
revoke all on function public.ambassadors_local_telegram_pause_resolve(text,text,text,text),public.ambassadors_local_telegram_pause_apply(text,text,text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.ambassadors_local_telegram_pause_resolve(text,text,text,text),public.ambassadors_local_telegram_pause_apply(text,text,text,text,text,text,bigint) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-telegram-preferences.sql

-- BEGIN PORTED local-portal-order-outcomes.sql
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
declare s jsonb;m jsonb;o jsonb;r jsonb;a jsonb;d jsonb;original jsonb;recorded text;v_receipt jsonb:=null;v_closure ambassadors_local_portal_orders.closures%rowtype;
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
   or (d->>'completedAt')::timestamptz is distinct from (a->>'created_at')::timestamptz then raise exception 'INTERNAL_ERROR';end if;
  v_receipt:=jsonb_build_object('id',d->'id','runId',d->'runId','kind',d->'kind','completedAt',d->'completedAt',
   'simulated',true,'totalCents',d->'totalCents','status',d->'status','productId',d->'productId');
 elsif jsonb_array_length(s->'receipts')<>0 or r->>'receipt_id' is not null then raise exception 'INTERNAL_ERROR';end if;
 if recorded='completed' then
  if v_receipt is null or original->'receipt' is distinct from d or original#>>'{run,receiptId}' is distinct from r->>'receipt_id' then raise exception 'INTERNAL_ERROR';end if;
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
-- END PORTED local-portal-order-outcomes.sql

-- BEGIN PORTED local-shipment-recovery.sql
create schema if not exists ambassadors_local_recovery;
revoke all on schema ambassadors_local_recovery from public,anon,authenticated;
grant usage on schema ambassadors_local_recovery to service_role;
create table if not exists ambassadors_local_recovery.cases(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,source_receipt_id uuid not null references public.action_receipts(id) on delete cascade,
  source_run_id uuid not null references public.agent_runs(id) on delete cascade,order_snapshot jsonb not null,
  delay_evidence text not null,reported_by text not null,version integer not null default 1,current_offer_id uuid,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),unique(org_id,order_id)
);
create or replace function ambassadors_local_recovery.freeze_report() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if row(new.id,new.org_id,new.customer_id,new.order_id,new.source_receipt_id,new.source_run_id,new.order_snapshot,new.delay_evidence,new.reported_by,new.created_at)
    is distinct from row(old.id,old.org_id,old.customer_id,old.order_id,old.source_receipt_id,old.source_run_id,old.order_snapshot,old.delay_evidence,old.reported_by,old.created_at)
    then raise exception 'CONFLICT';end if;
  return new;
end $$;
drop trigger if exists recovery_report_immutable on ambassadors_local_recovery.cases;
create trigger recovery_report_immutable before update on ambassadors_local_recovery.cases for each row execute function ambassadors_local_recovery.freeze_report();
create table if not exists ambassadors_local_recovery.offers(
  id uuid primary key default gen_random_uuid(),org_id text not null,case_id uuid not null references ambassadors_local_recovery.cases(id) on delete cascade,
  customer_id text not null references public.customers(id) on delete cascade,product_id text not null references public.products(id),product_snapshot jsonb not null,
  catalog_price_cents integer not null check(catalog_price_cents>0),price_cents integer not null check(price_cents>0),discount_percent integer not null default 10 check(discount_percent=10),
  quantity integer not null default 1 check(quantity=1),status text not null default 'proposed' check(status in ('proposed','approved','rejected','revoked','redeemed')),
  version integer not null default 1,expires_at timestamptz not null,proposed_by text not null,approved_by text,review_notes text,
  notification_job_id uuid,redemption_order_id uuid,redemption_receipt_id uuid,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_recovery.audit(
  id uuid primary key default gen_random_uuid(),case_id uuid not null references ambassadors_local_recovery.cases(id) on delete cascade,
  offer_id uuid references ambassadors_local_recovery.offers(id) on delete cascade,actor_id text not null,action text not null,
  case_version integer not null,offer_version integer,evidence jsonb not null,created_at timestamptz not null default clock_timestamp()
);
alter table public.demo_consents add column if not exists recovery_offer_id uuid;
alter table public.demo_consents add column if not exists recovery_offer_version integer;
do $$ declare table_name text;begin
  foreach table_name in array array['cases','offers','audit'] loop
    execute format('alter table ambassadors_local_recovery.%I enable row level security',table_name);
    execute format('revoke all on ambassadors_local_recovery.%I from public,anon,authenticated',table_name);
    execute format('grant select,insert on ambassadors_local_recovery.%I to service_role',table_name);
    if table_name<>'audit' then execute format('grant update on ambassadors_local_recovery.%I to service_role',table_name); end if;
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_recovery' and tablename=table_name and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_recovery.%I for all to service_role using(true) with check(true)',table_name);
    end if;
  end loop;
end $$;
drop trigger if exists recovery_audit_immutable on ambassadors_local_recovery.audit;
create trigger recovery_audit_immutable before update or delete on ambassadors_local_recovery.audit for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_recovery.product_json(p public.products) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'name',p.name,'category',p.category,'color',p.color,'tags',p.tags,'priceCents',p.price_cents,'isSale',p.is_sale,'imageHint',p.color||' '||p.category)||case when to_jsonb(p)->'beauty' is not null and to_jsonb(p)->'beauty'<>'null'::jsonb then jsonb_build_object('beauty',to_jsonb(p)->'beauty') else '{}'::jsonb end;
$$;
create or replace function ambassadors_local_recovery.offer_json(p ambassadors_local_recovery.offers) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',p.id,'caseId',p.case_id,'customerId',p.customer_id,'product',p.product_snapshot,
    'catalogPriceCents',p.catalog_price_cents,'priceCents',p.price_cents,'discountPercent',p.discount_percent,'qty',p.quantity,'status',p.status,'version',p.version,
    'expiresAt',p.expires_at,'proposedBy',p.proposed_by,'approvedBy',p.approved_by,'reviewNotes',p.review_notes,'notificationJobId',p.notification_job_id,
    'redemption',case when p.redemption_order_id is not null then jsonb_build_object('orderId',p.redemption_order_id,'receiptId',p.redemption_receipt_id,'totalCents',p.price_cents) end,
    'createdAt',p.created_at,'updatedAt',p.updated_at));
$$;
create or replace function ambassadors_local_recovery.case_json(p ambassadors_local_recovery.cases) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',p.id,'customerId',p.customer_id,'customerName',(select name from public.customers where id=p.customer_id and org_id=p.org_id),
    'version',p.version,'state',coalesce(o.status,'reported'),'order',p.order_snapshot,'delayEvidence',p.delay_evidence,'reportedBy',p.reported_by,
    'offer',case when o.id is not null then ambassadors_local_recovery.offer_json(o) end,'createdAt',p.created_at,'updatedAt',p.updated_at))
  from (select 1) one left join ambassadors_local_recovery.offers o on o.id=p.current_offer_id;
$$;
-- Shared release policy also guards drafts; legacy tables need no beauty column.
create or replace function ambassadors_local_recovery.release_allowed(c public.customers,p public.products,at_time timestamptz) returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select case when to_jsonb(p)->'beauty'->'launch' is null then true else coalesce(
  at_time>=(to_jsonb(p)->'beauty'->'launch'->>'earlyAccessAt')::timestamptz
  and (to_jsonb(p)->'beauty'->'launch'->>'publicReleaseAt')::timestamptz>(to_jsonb(p)->'beauty'->'launch'->>'earlyAccessAt')::timestamptz
  and (at_time>=(to_jsonb(p)->'beauty'->'launch'->>'publicReleaseAt')::timestamptz or (to_jsonb(c)->'beauty'->>'vipEarlyAccess')::boolean),false) end;
$$;
create or replace function ambassadors_local_recovery.offer_eligible(p_offer uuid,p_version integer,p_require_stock boolean default true) returns boolean language sql volatile security invoker set search_path=pg_catalog as $$
  select exists(select 1 from ambassadors_local_recovery.offers o join ambassadors_local_recovery.cases k on k.id=o.case_id and k.org_id=o.org_id
    join public.products p on p.id=o.product_id and p.org_id=o.org_id join public.customers c on c.id=o.customer_id and c.org_id=o.org_id
    where o.id=p_offer and o.version=p_version and o.status='approved' and k.current_offer_id=o.id and o.expires_at>clock_timestamp()
      and c.consented and o.price_cents<=c.budget_cents and o.product_snapshot=case when o.product_snapshot ? 'beauty' then ambassadors_local_recovery.product_json(p) else ambassadors_local_recovery.product_json(p)-'beauty' end
      and ambassadors_local_recovery.release_allowed(c,p,clock_timestamp())
      and o.catalog_price_cents=p.price_cents and o.price_cents=round(p.price_cents::numeric*0.9)::integer
      and lower(p.color)=lower(k.order_snapshot->>'color') and p.id<>k.order_snapshot->>'productId'
      and (not p_require_stock or exists(select 1 from public.inventory i where i.org_id=o.org_id and i.product_id=o.product_id and i.location_id='ONLINE' and i.qty>=1)));
$$;
create or replace function ambassadors_local_recovery.record_audit(p_case uuid,p_offer uuid,p_actor text,p_action text,p_evidence jsonb) returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases%rowtype;v_offer ambassadors_local_recovery.offers%rowtype;begin
  select * into v_case from ambassadors_local_recovery.cases where id=p_case;
  select * into v_offer from ambassadors_local_recovery.offers where id=p_offer;
  insert into ambassadors_local_recovery.audit(case_id,offer_id,actor_id,action,case_version,offer_version,evidence)
    values(p_case,p_offer,p_actor,p_action,v_case.version,v_offer.version,p_evidence);
  perform public.ambassadors_emit_event(v_case.org_id,v_case.source_run_id,'recovery_'||p_action,case when p_actor='operator_demo' then 'operator' when p_actor='manager_demo' then 'manager' when p_actor='brand_agent' then 'brand_agent' else 'customer' end,'ok','recovery.'||p_action,null,null,
    'A simulated shipment-recovery transition was recorded.',jsonb_build_object('recoveryCaseId',p_case,'offerId',p_offer,'caseVersion',v_case.version,'offerVersion',v_offer.version));
end $$;
create or replace function public.ambassadors_local_recovery_cases_list(p_org text,p_actor text,p_customer text default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  return jsonb_build_object('cases',coalesce((select jsonb_agg(ambassadors_local_recovery.case_json(k) order by k.created_at desc,k.id) from ambassadors_local_recovery.cases k where k.org_id=p_org and (p_customer is null or k.customer_id=p_customer)),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_recovery_case_get(p_org text,p_actor text,p_id uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases%rowtype;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  select * into v_case from ambassadors_local_recovery.cases where id=p_id and org_id=p_org;
  if not found then raise exception 'NOT_FOUND'; end if;
  return ambassadors_local_recovery.case_json(v_case);
end $$;
create or replace function public.ambassadors_local_recovery_case_report(p_org text,p_actor text,p_order uuid,p_evidence text,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases%rowtype;v_order record;v_request jsonb;v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_order is null or p_key is null or length(p_key) not between 8 and 160 or p_evidence is null or length(trim(p_evidence)) not between 10 and 2000 then raise exception 'INVALID_INPUT'; end if;
  v_request:=jsonb_build_object('actor',p_actor,'order',p_order,'evidence',p_evidence);
  v_result:=public.ambassadors_mutation_replay(p_org,'recovery_report',p_key,v_request);if v_result is not null then return v_result;end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-order:'||p_order::text,0));
  select * into v_case from ambassadors_local_recovery.cases where org_id=p_org and order_id=p_order;
  if not found then
    select o.*,a.id as receipt_id,p.name as product_name,p.color into v_order from public.orders o
      join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id and a.run_id=o.run_id
      join public.products p on p.id=o.product_id and p.org_id=o.org_id where o.id=p_order and o.org_id=p_org and o.status='simulated_completed' for share of o;
    if not found then raise exception 'NOT_FOUND';end if;
    insert into ambassadors_local_recovery.cases(org_id,customer_id,order_id,source_receipt_id,source_run_id,order_snapshot,delay_evidence,reported_by)
      values(p_org,v_order.customer_id,p_order,v_order.receipt_id,v_order.run_id,jsonb_build_object('orderId',p_order,'receiptId',v_order.receipt_id,'runId',v_order.run_id,
        'productId',v_order.product_id,'productName',v_order.product_name,'totalCents',v_order.total_cents,'color',v_order.color,'purchasedAt',v_order.created_at),trim(p_evidence),p_actor) returning * into v_case;
    perform ambassadors_local_recovery.record_audit(v_case.id,null,p_actor,'reported',jsonb_build_object('delayEvidence',trim(p_evidence)));
  end if;
  v_result:=ambassadors_local_recovery.case_json(v_case);perform public.ambassadors_save_mutation(p_org,'recovery_report',p_key,v_request,v_result);return v_result;
end $$;
-- Both the Operator wrapper and a scoped brand-agent grant use one effect.
create or replace function ambassadors_local_recovery.prepare_offer(p_org text,p_actor text,p_case uuid,p_product text,p_expected_version integer,p_expires_at timestamptz default null) returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases;v_offer ambassadors_local_recovery.offers;v_product public.products;v_customer public.customers;v_price integer;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','brand_agent') then raise exception 'UNAUTHORIZED';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||p_case::text,0));
  select * into v_case from ambassadors_local_recovery.cases where id=p_case and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;if v_case.version<>p_expected_version then raise exception 'CONFLICT';end if;
  select * into v_offer from ambassadors_local_recovery.offers where id=v_case.current_offer_id for update;
  if found and (v_offer.status='redeemed' or (v_offer.status in ('proposed','approved') and v_offer.expires_at>clock_timestamp())) then raise exception 'CONFLICT';end if;
  select * into v_customer from public.customers where id=v_case.customer_id and org_id=p_org for share;
  select * into v_product from public.products where id=p_product and org_id=p_org for share;
  if not found then raise exception 'NOT_FOUND';end if;
  v_price:=round(v_product.price_cents::numeric*0.9)::integer;
  if not v_customer.consented or v_price>v_customer.budget_cents then raise exception 'CONSENT_REQUIRED';end if;
  if p_product=v_case.order_snapshot->>'productId' or lower(v_product.color)<>lower(v_case.order_snapshot->>'color') then raise exception 'INVALID_INPUT';end if;
  perform 1 from public.inventory where org_id=p_org and product_id=p_product and location_id='ONLINE' for share;
  if not exists(select 1 from public.inventory where org_id=p_org and product_id=p_product and location_id='ONLINE' and qty>=1) then raise exception 'INSUFFICIENT_STOCK';end if;
  if not ambassadors_local_recovery.release_allowed(v_customer,v_product,clock_timestamp()) then raise exception 'UNAUTHORIZED';end if;
  if p_expires_at is not null and p_expires_at<=clock_timestamp() then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_recovery.offers(org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,expires_at,proposed_by)
    values(p_org,p_case,v_case.customer_id,p_product,ambassadors_local_recovery.product_json(v_product),v_product.price_cents,v_price,least(clock_timestamp()+interval '86400 seconds',coalesce(p_expires_at,'infinity'::timestamptz)),p_actor) returning * into v_offer;
  update ambassadors_local_recovery.cases set current_offer_id=v_offer.id,version=version+1,updated_at=clock_timestamp() where id=p_case returning * into v_case;
  perform ambassadors_local_recovery.record_audit(p_case,v_offer.id,p_actor,'proposed',jsonb_build_object('product',v_offer.product_snapshot,'priceCents',v_price));
  return v_offer.id;
end $$;
create or replace function public.ambassadors_local_recovery_offer_propose(p_org text,p_actor text,p_case uuid,p_product text,p_expected_version integer,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases%rowtype;v_request jsonb;v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_case is null or p_product is null or p_expected_version is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('actor',p_actor,'case',p_case,'product',p_product,'expectedVersion',p_expected_version);
  v_result:=public.ambassadors_mutation_replay(p_org,'recovery_propose',p_key,v_request);if v_result is not null then return v_result;end if;
  perform ambassadors_local_recovery.prepare_offer(p_org,p_actor,p_case,p_product,p_expected_version,null);
  select * into v_case from ambassadors_local_recovery.cases where id=p_case;
  v_result:=ambassadors_local_recovery.case_json(v_case);perform public.ambassadors_save_mutation(p_org,'recovery_propose',p_key,v_request,v_result);return v_result;
end $$;
create or replace function public.ambassadors_local_recovery_offer_decide(p_org text,p_actor text,p_offer uuid,p_decision text,p_expected_version integer,p_notes text,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases%rowtype;v_offer ambassadors_local_recovery.offers%rowtype;v_case_id uuid;v_job uuid;v_request jsonb;v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_offer is null or p_decision is null or p_decision not in ('approve','reject') or p_expected_version is null or p_key is null or length(p_key) not between 8 and 160 or p_notes is null or length(trim(p_notes)) not between 10 and 2000 then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('actor',p_actor,'offer',p_offer,'decision',p_decision,'expectedVersion',p_expected_version,'notes',p_notes);
  v_result:=public.ambassadors_mutation_replay(p_org,'recovery_decide',p_key,v_request);if v_result is not null then return v_result;end if;
  select case_id into v_case_id from ambassadors_local_recovery.offers where id=p_offer and org_id=p_org;if not found then raise exception 'NOT_FOUND';end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||v_case_id::text,0));
  select * into v_case from ambassadors_local_recovery.cases where id=v_case_id for update;
  select * into v_offer from ambassadors_local_recovery.offers where id=p_offer and org_id=p_org for update;
  if v_case.current_offer_id is distinct from p_offer or v_offer.version<>p_expected_version or v_offer.status<>'proposed' then raise exception 'CONFLICT';end if;
  if v_offer.proposed_by=p_actor then raise exception 'UNAUTHORIZED';end if;
  -- Lock current scope while validating and queueing the exact approval version.
  perform 1 from public.customers where id=v_offer.customer_id and org_id=p_org for share;
  perform 1 from public.products where id=v_offer.product_id and org_id=p_org for share;
  update ambassadors_local_recovery.offers set status=case when p_decision='approve' then 'approved' else 'rejected' end,
    approved_by=case when p_decision='approve' then p_actor else null end,review_notes=trim(p_notes),version=version+1,updated_at=clock_timestamp() where id=p_offer returning * into v_offer;
  if p_decision='approve' then
    if not ambassadors_local_recovery.offer_eligible(v_offer.id,v_offer.version) then raise exception 'CONFLICT';end if;
    v_job:=public.ambassadors_local_recovery_offer_enqueue(v_offer.id,v_offer.version);
    if v_job is null then raise exception 'CONFLICT';end if;
    update ambassadors_local_recovery.offers set notification_job_id=v_job where id=p_offer returning * into v_offer;
  end if;
  update ambassadors_local_recovery.cases set version=version+1,updated_at=clock_timestamp() where id=v_case_id returning * into v_case;
  perform ambassadors_local_recovery.record_audit(v_case_id,p_offer,p_actor,v_offer.status,jsonb_build_object('reviewNotes',trim(p_notes),'notificationJobId',v_job));
  v_result:=ambassadors_local_recovery.case_json(v_case);perform public.ambassadors_save_mutation(p_org,'recovery_decide',p_key,v_request,v_result);return v_result;
end $$;
create or replace function public.ambassadors_local_recovery_offer_revoke(p_org text,p_actor text,p_offer uuid,p_expected_version integer,p_notes text,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case ambassadors_local_recovery.cases%rowtype;v_offer ambassadors_local_recovery.offers%rowtype;v_case_id uuid;v_request jsonb;v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_offer is null or p_expected_version is null or p_key is null or length(p_key) not between 8 and 160 or p_notes is null or length(trim(p_notes)) not between 10 and 2000 then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('actor',p_actor,'offer',p_offer,'expectedVersion',p_expected_version,'notes',p_notes);
  v_result:=public.ambassadors_mutation_replay(p_org,'recovery_revoke',p_key,v_request);if v_result is not null then return v_result;end if;
  select case_id into v_case_id from ambassadors_local_recovery.offers where id=p_offer and org_id=p_org;if not found then raise exception 'NOT_FOUND';end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||v_case_id::text,0));
  select * into v_case from ambassadors_local_recovery.cases where id=v_case_id for update;
  select * into v_offer from ambassadors_local_recovery.offers where id=p_offer and org_id=p_org for update;
  if v_case.current_offer_id is distinct from p_offer or v_offer.version<>p_expected_version or v_offer.status<>'approved' then raise exception 'CONFLICT';end if;
  update ambassadors_local_recovery.offers set status='revoked',version=version+1,review_notes=trim(p_notes),updated_at=clock_timestamp() where id=p_offer returning * into v_offer;
  update ambassadors_local_recovery.cases set version=version+1,updated_at=clock_timestamp() where id=v_case_id returning * into v_case;
  perform ambassadors_local_recovery.record_audit(v_case_id,p_offer,p_actor,'revoked',jsonb_build_object('reviewNotes',trim(p_notes)));
  v_result:=ambassadors_local_recovery.case_json(v_case);perform public.ambassadors_save_mutation(p_org,'recovery_revoke',p_key,v_request,v_result);return v_result;
end $$;
create or replace function public.ambassadors_local_recovery_portal_offers(p_org text,p_actor text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' or p_customer is null or p_actor is distinct from p_customer or not exists(select 1 from public.customers where org_id=p_org and id=p_actor and consented) then raise exception 'UNAUTHORIZED';end if;
  return jsonb_build_object('customerId',p_customer,'offers',coalesce((select jsonb_agg((ambassadors_local_recovery.offer_json(o)-'proposedBy'-'approvedBy'-'reviewNotes')||
    jsonb_build_object('originalOrderId',k.order_id,'originalProductName',k.order_snapshot->>'productName','canPurchase',ambassadors_local_recovery.offer_eligible(o.id,o.version))||
    case when ambassadors_local_recovery.offer_eligible(o.id,o.version) then '{}'::jsonb else jsonb_build_object('blockedReason','This offer is no longer available for checkout.') end order by o.created_at desc,o.id)
    from ambassadors_local_recovery.offers o join ambassadors_local_recovery.cases k on k.id=o.case_id
    where o.org_id=p_org and o.customer_id=p_customer and o.status in ('approved','revoked','redeemed')),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_recovery_offer_consent(p_org text,p_actor text,p_offer uuid,p_expected_version integer,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_offer ambassadors_local_recovery.offers%rowtype;v_case_id uuid;v_request jsonb;v_result jsonb;v_token text;v_expires timestamptz;begin
  if p_org is distinct from 'northline' or p_actor is null or not exists(select 1 from public.customers where org_id=p_org and id=p_actor and consented) then raise exception 'UNAUTHORIZED';end if;
  if p_offer is null or p_expected_version is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  select * into v_offer from ambassadors_local_recovery.offers where id=p_offer and org_id=p_org and customer_id=p_actor;if not found then raise exception 'NOT_FOUND';end if;
  v_request:=jsonb_build_object('actorId',p_actor,'customerId',p_actor,'productId',v_offer.product_id,'maxPriceCents',v_offer.price_cents,'offerId',p_offer,'offerVersion',p_expected_version);
  -- Reuse the canonical credential ledger: it strips authorizationToken and rejects credential replay.
  v_result:=public.ambassadors_mutation_replay(p_org,'purchase_consent',p_key,v_request);
  v_case_id:=v_offer.case_id;perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||v_case_id::text,0));
  perform 1 from ambassadors_local_recovery.cases where id=v_case_id for update;
  select * into v_offer from ambassadors_local_recovery.offers where id=p_offer and org_id=p_org and customer_id=p_actor for update;
  perform 1 from public.customers where org_id=p_org and id=p_actor for share;
  perform 1 from public.products where org_id=p_org and id=v_offer.product_id for share;
  if not ambassadors_local_recovery.offer_eligible(p_offer,p_expected_version) then raise exception 'CONSENT_REQUIRED';end if;
  v_token:=encode(public.gen_random_bytes(32),'hex');v_expires:=least(v_offer.expires_at,clock_timestamp()+interval '15 minutes');
  insert into public.demo_consents(org_id,customer_id,product_id,token_hash,max_price_cents,expires_at,recovery_offer_id,recovery_offer_version)
    values(p_org,p_actor,v_offer.product_id,encode(public.digest(v_token,'sha256'),'hex'),v_offer.price_cents,v_expires,p_offer,p_expected_version);
  v_result:=jsonb_build_object('authorizationToken',v_token,'customerId',p_actor,'productId',v_offer.product_id,'maxPriceCents',v_offer.price_cents,'expiresAt',v_expires,'simulated',true);
  perform public.ambassadors_save_mutation(p_org,'purchase_consent',p_key,v_request,v_result);
  perform ambassadors_local_recovery.record_audit(v_case_id,p_offer,p_actor,'consented',jsonb_build_object('offerVersion',p_expected_version,'expiresAt',v_expires));
  return v_result;
end $$;
-- The canonical commerce function, with only offer-bound price/authorization/redemption additions.
create or replace function public.ambassadors_order(
  p_org text,
  p_actor text,
  p_payload jsonb,
  p_retry boolean default false
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_customer_id text := p_payload->>'customerId';
  v_product_id text := p_payload->>'productId';
  v_key text := p_payload->>'idempotencyKey';
  v_token text := p_payload->>'authorizationToken';
  v_qty_text text := p_payload->>'qty';
  v_qty integer;
  v_total_big bigint;
  v_total integer;
  v_request jsonb;
  v_response jsonb;
  v_customer public.customers%rowtype;
  v_product public.products%rowtype;
  v_consent public.demo_consents%rowtype;
  v_run_id uuid := gen_random_uuid();
  v_order_id uuid := gen_random_uuid();
  v_case_id uuid;
  v_case_code text;
  v_case_summary text;
  v_store_qty integer := 0;
  v_online_qty integer := 0;
  v_receipt jsonb;
  v_fulfillment text;
  v_playbook public.playbooks%rowtype;
  v_has_playbook boolean := false;
  v_unit_price integer;
  v_offer ambassadors_local_recovery.offers%rowtype;
  v_recovery_case uuid;
  v_bound_offer uuid;
begin
  if p_payload is null or coalesce(trim(v_customer_id), '') = '' or coalesce(trim(v_product_id), '') = ''
     or coalesce(trim(v_key), '') = '' or length(v_key) > 200
     or coalesce(trim(v_token), '') = '' or length(v_token) < 32
     or coalesce(v_qty_text, '') !~ '^[1-9][0-9]*$' then
    raise exception using message = 'INVALID_INPUT', detail = 'A scoped customer, product, quantity, token, and idempotency key are required.';
  end if;
  if length(v_qty_text) > 10 or v_qty_text::numeric > 2147483647 then
    raise exception using message = 'INVALID_INPUT', detail = 'The requested quantity is outside the supported order amount.';
  end if;
  v_qty := v_qty_text::integer;
  if p_actor is null or p_actor <> v_customer_id then
    raise exception using message = 'UNAUTHORIZED', detail = 'The acting customer does not match the consent scope.';
  end if;
  v_request := jsonb_build_object('payload', p_payload, 'retry', coalesce(p_retry, false));
  v_response := public.ambassadors_mutation_replay(p_org, 'order_attempt', v_key, v_request);
  if v_response is not null then return v_response; end if;
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception using message='CONFLICT',detail='READ_COMMITTED_REQUIRED';
  end if;
  if exists(select 1 from ambassadors_local_portal_orders.closures where org_id=p_org and customer_id=v_customer_id and order_key=v_key) then
    raise exception using message='CONFLICT',detail='REQUEST_ABANDONED';
  end if;

  -- Recovery mutations share one lock order: case advisory/row, offer, then customer/product/consent/stock.
  -- This initial lookup only discovers the private binding; the token is validated under a row lock below.
  select c.recovery_offer_id into v_bound_offer from public.demo_consents c
    where c.org_id=p_org and c.customer_id=v_customer_id and c.product_id=v_product_id
      and c.token_hash=encode(digest(v_token,'sha256'),'hex');
  if v_bound_offer is not null then
    select o.case_id into v_recovery_case from ambassadors_local_recovery.offers o
      where o.id=v_bound_offer and o.org_id=p_org and o.customer_id=v_customer_id;
    if not found then raise exception 'CONSENT_REQUIRED';end if;
    perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||v_recovery_case::text,0));
    perform 1 from ambassadors_local_recovery.cases where id=v_recovery_case for update;
    select * into v_offer from ambassadors_local_recovery.offers where id=v_bound_offer and org_id=p_org and customer_id=v_customer_id for update;
  end if;

  select c.* into v_customer from public.customers c
   where c.org_id = p_org and c.id = v_customer_id for share;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Customer not found.';
  end if;
  if not v_customer.consented then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The customer has not enabled demo purchase consent.';
  end if;
  select p.* into v_product from public.products p
   where p.org_id = p_org and p.id = v_product_id for share;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Product not found.';
  end if;
  select c.* into v_consent from public.demo_consents c
   where c.org_id = p_org and c.customer_id = v_customer_id and c.product_id = v_product_id
     and c.token_hash = encode(digest(v_token, 'sha256'), 'hex')
   for update;
  if not found or v_consent.used_run_id is not null or v_consent.expires_at <= clock_timestamp() then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'A valid, unused consent for this customer and product is required.';
  end if;
  v_unit_price:=v_product.price_cents;
  if v_consent.recovery_offer_id is not null then
    if v_offer.id is null or v_offer.id is distinct from v_consent.recovery_offer_id or v_qty<>1
      or v_offer.product_id<>v_product_id or v_offer.version is distinct from v_consent.recovery_offer_version
      or not ambassadors_local_recovery.offer_eligible(v_offer.id,v_consent.recovery_offer_version,false) then
      raise exception using message='CONSENT_REQUIRED',detail='The approved recovery offer changed, expired, or was already redeemed.';
    end if;
    v_unit_price:=v_offer.price_cents;
  end if;
  v_total_big := v_unit_price::bigint * v_qty::bigint;
  if v_total_big > 2147483647 then
    raise exception using message = 'INVALID_INPUT', detail = 'The requested quantity is outside the supported order amount.';
  end if;
  v_total := v_total_big::integer;
  if v_total > v_customer.budget_cents then
    raise exception using message = 'UNAUTHORIZED', detail = 'The order exceeds the customer budget.';
  end if;
  if v_total > v_consent.max_price_cents then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The current price exceeds the confirmed amount.';
  end if;

  insert into public.agent_runs(id, org_id, customer_id, task, initiator, state)
  values (v_run_id, p_org, v_customer_id, 'Simulated purchase: ' || v_product.name, 'customer', 'running');
  update public.demo_consents set used_run_id = v_run_id
   where id = v_consent.id and org_id = p_org and used_run_id is null;
  if not found then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The consent was already used by another request.';
  end if;
  perform public.ambassadors_emit_event(
    p_org, v_run_id, 'requested', 'customer', 'ok', null, null, null,
    'Customer requested a simulated purchase.', jsonb_build_object('productId', v_product_id, 'quantity', v_qty)
  );
  perform public.ambassadors_emit_event(
    p_org, v_run_id, 'tool_called', 'customer', 'ok', 'create_simulated_order', null, null,
    'Server checked current catalog price, consent, and inventory.', jsonb_build_object('productId', v_product_id, 'quantity', v_qty)
  );

  select i.qty into v_online_qty from public.inventory i
   where i.org_id = p_org and i.product_id = v_product_id and i.location_id = 'ONLINE'
   for update;
  if not found then v_online_qty := 0; end if;
  if v_consent.recovery_offer_id is not null then
    if v_offer.expires_at<=clock_timestamp() or v_consent.expires_at<=clock_timestamp() then
      raise exception using message='CONSENT_REQUIRED',detail='The recovery offer or purchase consent expired while waiting for stock.';
    end if;
    if v_online_qty<1 then
      raise exception using message='INSUFFICIENT_STOCK',detail='Recovery offers require current online stock; the attempt was rolled back.';
    end if;
  end if;
  if v_online_qty >= v_qty then
    if v_consent.expires_at <= clock_timestamp() then
      raise exception using message = 'CONSENT_REQUIRED', detail = 'The purchase consent expired while waiting for online stock.';
    end if;
    update public.inventory i set qty = i.qty - v_qty
     where i.org_id = p_org and i.product_id = v_product_id and i.location_id = 'ONLINE';
    v_fulfillment := 'ONLINE';
  else
    select p.* into v_playbook from public.playbooks p
     where p.org_id = p_org and p.code = 'TRANSFER_FROM_STORE_UNDER_LIMIT'
       and p.status = 'approved' and p.enabled = true and p.requires_customer_consent = true
       and p.conditions->>'org_id' = p_org
       and case when p.conditions->>'max_order_value_cents' ~ '^[1-9][0-9]{0,4}$'
         then (p.conditions->>'max_order_value_cents')::integer <= 10000
           and v_total <= (p.conditions->>'max_order_value_cents')::integer
         else false end
       and p.conditions->>'store_stock_gte' = '1'
       and (p.conditions->'allowed_stores') = jsonb_build_array('SF-STORE')
       and p.action_spec->>'type' = 'fulfill_from_store_simulated'
       and p.action_spec->>'fulfillment_location' = 'SF-STORE'
     order by p.approved_at desc nulls last, p.created_at desc
     limit 1 for share;
    v_has_playbook := found;

    select i.qty into v_store_qty from public.inventory i
     where i.org_id = p_org and i.product_id = v_product_id and i.location_id = 'SF-STORE'
     for update;
    if not found then v_store_qty := 0; end if;
    if v_consent.expires_at <= clock_timestamp() then
      raise exception using message = 'CONSENT_REQUIRED', detail = 'The purchase consent expired while waiting for store stock.';
    end if;
    if v_store_qty < v_qty then
      v_case_code := 'INSUFFICIENT_STOCK';
      v_case_summary := 'The online item is unavailable and SF-STORE does not have enough stock.';
    elsif not v_has_playbook then
      v_case_code := case when p_retry then 'APPROVAL_REQUIRED' else 'STORE_FULFILLMENT_RULE_MISSING' end;
      v_case_summary := case when p_retry
        then 'An approved store fulfillment rule matching the order is unavailable.'
        else 'Online stock is unavailable; SF-STORE has stock but no approved fulfillment rule is active.' end;
    else
      update public.inventory i set qty = i.qty - v_qty
       where i.org_id = p_org and i.product_id = v_product_id and i.location_id = 'SF-STORE';
      v_fulfillment := 'SF-STORE';
    end if;
  end if;

  if v_fulfillment is null then
    insert into public.orders(
      id, org_id, customer_id, product_id, run_id, quantity, unit_price_cents,
      total_cents, fulfillment_location, status, idempotency_key, consent_id
    ) values (
      v_order_id, p_org, v_customer_id, v_product_id, v_run_id, v_qty,
      v_unit_price, v_total, null, 'needs_human', v_key, v_consent.id
    );
    insert into public.human_cases(
      org_id, run_id, customer_id, product_id, failure_code, state, summary, location_suggestion
    ) values (
      p_org, v_run_id, v_customer_id, v_product_id, v_case_code, 'pending', v_case_summary,
      case when coalesce(v_store_qty, 0) > 0 then 'SF-STORE' else null end
    ) returning id into v_case_id;
    update public.agent_runs set state = 'needs_human', updated_at = clock_timestamp()
     where id = v_run_id and org_id = p_org;
    perform public.ambassadors_emit_event(
      p_org, v_run_id, 'tool_failed', 'customer', 'failed', 'create_simulated_order', v_case_id, null,
      v_case_code || ': ' || v_case_summary, jsonb_build_object('productId', v_product_id, 'quantity', v_qty)
    );
    perform public.ambassadors_emit_event(
      p_org, v_run_id, 'human_case_created', 'brand_agent', 'needs_human', null, v_case_id, null,
      'A human case was created for the incomplete simulated order.', jsonb_build_object('failureCode', v_case_code)
    );
    v_response := jsonb_build_object(
      'run', public.ambassadors_run_dto(p_org, v_run_id),
      'orderId', v_order_id::text,
      'humanCase', public.ambassadors_case_dto(p_org, v_case_id)
    );
  else
    insert into public.orders(
      id, org_id, customer_id, product_id, run_id, quantity, unit_price_cents,
      total_cents, fulfillment_location, status, idempotency_key, consent_id
    ) values (
      v_order_id, p_org, v_customer_id, v_product_id, v_run_id, v_qty,
      v_unit_price, v_total, v_fulfillment, 'simulated_completed', v_key, v_consent.id
    );
    update public.agent_runs set state = 'completed', updated_at = clock_timestamp()
     where id = v_run_id and org_id = p_org;
    v_receipt := public.ambassadors_create_action_receipt(
      p_org, v_run_id, v_order_id,
      case when v_fulfillment = 'ONLINE' then 'simulated_order' else 'simulated_store_fulfillment' end,
      v_total, 'completed', v_product_id
    );
    if v_consent.recovery_offer_id is not null then
      update ambassadors_local_recovery.offers set status='redeemed',version=version+1,redemption_order_id=v_order_id,
        redemption_receipt_id=(v_receipt->>'id')::uuid,updated_at=clock_timestamp() where id=v_offer.id;
      update ambassadors_local_recovery.cases set version=version+1,updated_at=clock_timestamp() where id=v_recovery_case;
      perform ambassadors_local_recovery.record_audit(v_recovery_case,v_offer.id,p_actor,'redeemed',jsonb_build_object('orderId',v_order_id,'receiptId',v_receipt->>'id','totalCents',v_total));
    end if;
    if v_fulfillment = 'SF-STORE' then
      perform public.ambassadors_emit_event(
        p_org, v_run_id, 'playbook_reused', 'brand_agent', 'ok', 'fulfill_from_store_simulated', null, null,
        'Approved store fulfillment rule completed the simulated order.',
        jsonb_build_object('playbookId', v_playbook.id::text, 'location', 'SF-STORE')
      );
    end if;
    perform public.ambassadors_emit_event(
      p_org, v_run_id, 'completed', 'brand_agent', 'ok', 'create_simulated_order', null, null,
      'Simulated order completed with server-verified price and stock.', jsonb_build_object('receiptId', v_receipt->>'id')
    );
    v_response := jsonb_build_object(
      'run', public.ambassadors_run_dto(p_org, v_run_id),
      'orderId', v_order_id::text,
      'receipt', v_receipt
    );
  end if;

  perform public.ambassadors_save_mutation(p_org, 'order_attempt', v_key, v_request, v_response);
  return v_response;
end;
$$;
revoke all on all functions in schema ambassadors_local_recovery from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_recovery to service_role;
do $$ declare f record;begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_recovery_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-shipment-recovery.sql

-- BEGIN PORTED local-portal-order-history.sql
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
-- END PORTED local-portal-order-history.sql

-- BEGIN PORTED local-workflow-jobs.sql
create schema if not exists ambassadors_local_workflow_jobs;
revoke all on schema ambassadors_local_workflow_jobs from public,anon,authenticated;
grant usage on schema ambassadors_local_workflow_jobs to service_role;
create table if not exists ambassadors_local_workflow_jobs.config(id boolean primary key default true check(id),enabled boolean not null default false,bot_digest text);
alter table ambassadors_local_workflow_jobs.config add column if not exists bot_digest text;
insert into ambassadors_local_workflow_jobs.config(id,enabled) values(true,false) on conflict do nothing;
create table if not exists ambassadors_local_workflow_jobs.jobs(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null,order_id uuid not null,source_receipt_id uuid not null,source_run_id uuid not null,
  workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup','shipment_recovery_offer','shipment_delay_update')),rule_revision integer not null,
  state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
  step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
  version integer not null default 1,attempt integer not null default 0,fence bigint not null default 0,lease_owner uuid,lease_until timestamptz,
  model_started boolean not null default false,delivery_started boolean not null default false,effect_inflight boolean not null default false,
  contact_id uuid,contact_revision integer,contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive')),
  source_offer_id uuid,source_offer_version integer,
  checkpoint_data jsonb not null default '{}'::jsonb,reason_code text,reason text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  check((workflow_id='shipment_recovery_offer')=(source_offer_id is not null and source_offer_version is not null))
);
alter table ambassadors_local_workflow_jobs.jobs add column if not exists contact_id uuid;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists contact_revision integer;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists contact_purpose text;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_offer_id uuid;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_offer_version integer;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_case_id uuid references ambassadors_local_recovery.cases(id) on delete cascade;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_report_version integer;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists recovery_checked_at timestamptz;
do $$ declare c text;definition text; begin
  alter table ambassadors_local_workflow_jobs.jobs drop constraint if exists jobs_workflow_id_check;
  alter table ambassadors_local_workflow_jobs.jobs drop constraint if exists jobs_org_id_source_receipt_id_workflow_id_key;
  for c,definition in select conname,pg_get_constraintdef(oid) from pg_constraint
    where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and contype='c' loop
    if definition like '%workflow_id%' and definition not like '%shipment_recovery_offer%' then
      execute format('alter table ambassadors_local_workflow_jobs.jobs drop constraint %I',c);
    end if;
  end loop;
  select conname into c from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and contype='u'
    and pg_get_constraintdef(oid)='UNIQUE (org_id, source_receipt_id, workflow_id)';
  if c is not null then execute format('alter table ambassadors_local_workflow_jobs.jobs drop constraint %I',c); end if;
  alter table ambassadors_local_workflow_jobs.jobs drop constraint if exists workflow_jobs_kind_check;
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_kind_check') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_kind_check check(workflow_id in ('purchase_confirmation','personalized_followup','shipment_recovery_offer','shipment_delay_update'));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_recovery_source_check') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_recovery_source_check check((workflow_id='shipment_recovery_offer')=(source_offer_id is not null and source_offer_version is not null));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_delay_source_check') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_delay_source_check check((workflow_id='shipment_delay_update' and source_case_id is not null and source_report_version is not distinct from 1) or (workflow_id<>'shipment_delay_update' and source_case_id is null and source_report_version is null));
  end if;
end $$;
create unique index if not exists workflow_jobs_delay_unique on ambassadors_local_workflow_jobs.jobs(org_id,source_case_id) where workflow_id='shipment_delay_update';
create unique index if not exists workflow_jobs_purchase_unique on ambassadors_local_workflow_jobs.jobs(org_id,source_receipt_id,workflow_id)
  where workflow_id in ('purchase_confirmation','personalized_followup');
create unique index if not exists workflow_jobs_recovery_unique on ambassadors_local_workflow_jobs.jobs(org_id,source_offer_id,source_offer_version)
  where workflow_id='shipment_recovery_offer';
create table if not exists ambassadors_local_workflow_jobs.dispatches(
  source_receipt_id uuid primary key references public.action_receipts(id) on delete cascade,
  org_id text not null,customer_id text not null,mode text not null check(mode in ('durable','legacy','blocked')),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists workflow_jobs_due on ambassadors_local_workflow_jobs.jobs(state,created_at);
create table if not exists ambassadors_local_workflow_jobs.events(
  id uuid primary key default gen_random_uuid(),job_id uuid not null references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
  type text not null,step text not null,summary text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_workflow_jobs.recovery_deliveries(
  id uuid primary key default gen_random_uuid(),job_id uuid not null unique references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
  org_id text not null,customer_id text not null,offer_id uuid not null,offer_version integer not null,
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null check(contact_purpose='transactional_and_proactive'),
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),chat_hash text not null check(chat_hash ~ '^[a-f0-9]{64}$'),
  reservation_owner uuid,reservation_fence bigint,
  idempotency_key text not null,fingerprint text not null,status text not null check(status in ('sending','accepted','failed','unknown')),
  message_id text,provider_status text,error_code text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,offer_id,offer_version)
);
alter table ambassadors_local_workflow_jobs.recovery_deliveries add column if not exists reservation_owner uuid;
alter table ambassadors_local_workflow_jobs.recovery_deliveries add column if not exists reservation_fence bigint;
create table if not exists ambassadors_local_workflow_jobs.delay_deliveries(
  id uuid primary key default gen_random_uuid(),job_id uuid not null unique references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
  org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  case_id uuid not null references ambassadors_local_recovery.cases(id) on delete cascade,report_version integer not null check(report_version=1),
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null check(contact_purpose in ('transactional','transactional_and_proactive')),
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),chat_hash text not null check(chat_hash ~ '^[a-f0-9]{64}$'),
  reservation_owner uuid not null,reservation_fence bigint not null,idempotency_key text not null,fingerprint text not null,
  status text not null check(status in ('sending','accepted','failed','unknown')),message_id text,provider_status text,error_code text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),unique(org_id,case_id)
);
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_source_receipt_fk') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_source_receipt_fk foreign key(source_receipt_id) references public.action_receipts(id) on delete cascade;
  end if;
  alter table ambassadors_local_workflow_jobs.events drop constraint if exists events_job_id_fkey;
  alter table ambassadors_local_workflow_jobs.events add constraint events_job_id_fkey foreign key(job_id) references ambassadors_local_workflow_jobs.jobs(id) on delete cascade;
end $$;
do $$ declare t text; begin
  foreach t in array array['config','jobs','events','dispatches','recovery_deliveries','delay_deliveries'] loop
    execute format('alter table ambassadors_local_workflow_jobs.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_workflow_jobs.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_workflow_jobs.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_workflow_jobs' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_workflow_jobs.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_workflow_jobs.dto(j ambassadors_local_workflow_jobs.jobs)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',j.id,'workflowId',j.workflow_id,'customerId',j.customer_id,'orderId',j.order_id,
    'sourceReceiptId',j.source_receipt_id,'sourceRunId',j.source_run_id,'ruleRevision',j.rule_revision,'state',j.state,'step',j.step,
    'sourceOfferId',j.source_offer_id,'sourceOfferVersion',j.source_offer_version,'sourceCaseId',j.source_case_id,'sourceReportVersion',j.source_report_version,
    'version',j.version,'attempt',j.attempt,'taskId',j.checkpoint_data->>'taskId','deliveryReceiptId',j.checkpoint_data->>'deliveryReceiptId',
    'reasonCode',j.reason_code,'reason',j.reason,
    'canRetry',j.state='failed' and not j.effect_inflight and not j.delivery_started and (not j.model_started or coalesce(j.checkpoint_data->>'reasoningReady'='true',false)),
    'canCancel',j.state in ('queued','running','failed','needs_attention'),'createdAt',j.created_at,'updatedAt',j.updated_at));
$$;
create or replace function ambassadors_local_workflow_jobs.event(j ambassadors_local_workflow_jobs.jobs,p_type text,p_summary text)
returns void language sql security invoker set search_path=pg_catalog as $$
  insert into ambassadors_local_workflow_jobs.events(job_id,type,step,summary) values(j.id,p_type,j.step,left(p_summary,240));
$$;
create or replace function ambassadors_local_workflow_jobs.context(j ambassadors_local_workflow_jobs.jobs)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('job',ambassadors_local_workflow_jobs.dto(j)||jsonb_strip_nulls(jsonb_build_object('contactId',j.contact_id,'contactRevision',j.contact_revision,'contactPurpose',j.contact_purpose)),'fence',j.fence,'leaseOwner',j.lease_owner,
    'leaseUntil',j.lease_until,'data',j.checkpoint_data,'modelStarted',j.model_started,'deliveryStarted',j.delivery_started,'effectInflight',j.effect_inflight);
$$;
-- Validate the immutable report, not a later offer/version or mutable catalog name.
create or replace function ambassadors_local_workflow_jobs.delay_source_valid(j ambassadors_local_workflow_jobs.jobs)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
  select j.workflow_id='shipment_delay_update' and j.source_report_version is not distinct from 1 and exists(
    select 1 from ambassadors_local_recovery.cases k
    join public.orders o on o.id=k.order_id and o.org_id=k.org_id and o.customer_id=k.customer_id and o.run_id=k.source_run_id
    join public.action_receipts a on a.id=k.source_receipt_id and a.org_id=k.org_id and a.order_id=o.id and a.run_id=o.run_id
    join public.agent_runs run on run.id=o.run_id and run.org_id=o.org_id and run.customer_id=o.customer_id
    where k.id=j.source_case_id and k.org_id=j.org_id and k.customer_id=j.customer_id and k.order_id=j.order_id
      and k.source_receipt_id=j.source_receipt_id and k.source_run_id=j.source_run_id and o.status='simulated_completed'
      and k.order_snapshot->>'orderId'=o.id::text and k.order_snapshot->>'receiptId'=a.id::text and k.order_snapshot->>'runId'=o.run_id::text
      and k.order_snapshot->>'productId'=o.product_id and k.order_snapshot->>'totalCents'=o.total_cents::text
      and (k.order_snapshot->>'purchasedAt')::timestamptz=o.created_at
      and a.dto->>'id'=a.id::text and a.dto->>'runId'=o.run_id::text and a.dto->>'productId'=o.product_id and a.dto->>'totalCents'=o.total_cents::text);
$$;
create or replace function ambassadors_local_workflow_jobs.enqueue_delay_report()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;c public.customers%rowtype;contact jsonb;bot text;enabled boolean;code text;pref text;
begin
  j.org_id:=new.org_id;j.customer_id:=new.customer_id;j.order_id:=new.order_id;j.source_receipt_id:=new.source_receipt_id;j.source_run_id:=new.source_run_id;
  j.workflow_id:='shipment_delay_update';j.source_case_id:=new.id;j.source_report_version:=1;
  if new.version<>1 or new.reported_by is distinct from 'operator_demo' or ambassadors_local_workflow_jobs.delay_source_valid(j) is not true
    or not exists(select 1 from public.orders o join public.products p on p.id=o.product_id and p.org_id=o.org_id
      where o.id=new.order_id and o.org_id=new.org_id and new.order_snapshot=jsonb_build_object('orderId',o.id,'receiptId',new.source_receipt_id,'runId',o.run_id,
        'productId',o.product_id,'productName',p.name,'totalCents',o.total_cents,'color',p.color,'purchasedAt',o.created_at))
    or coalesce(length(new.delay_evidence),0)<10 then raise exception 'CONFLICT';end if;
  select * into c from public.customers where org_id=new.org_id and id=new.customer_id for share;
  select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=new.org_id and customer_id=new.customer_id),'proactive') into pref;
  select cfg.bot_digest,cfg.enabled into bot,enabled from ambassadors_local_workflow_jobs.config cfg where id;
  contact:=case when bot ~ '^[a-f0-9]{64}$' then public.ambassadors_local_telegram_contact_resolve(new.org_id,new.customer_id,bot,'transactional') else null end;
  code:=case when not coalesce(enabled,false) then 'WORKFLOW_DISABLED' when not coalesce(c.consented,false) then 'CONSENT_WITHDRAWN'
    when pref='none' then 'CONTACT_POLICY' when contact is null then 'CONTACT_UNBOUND' else null end;
  insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,reason_code,reason,
    contact_id,contact_revision,contact_purpose,source_case_id,source_report_version,checkpoint_data)
    values(new.org_id,new.customer_id,new.order_id,new.source_receipt_id,new.source_run_id,'shipment_delay_update',1,
      case when code is null then 'queued' else 'skipped' end,case when code is null then 'queued' else 'done' end,code,
      case when code is null then null else 'The shipment-delay update was excluded by delivery policy when the delay was reported.' end,
      (contact->>'id')::uuid,(contact->>'revision')::integer,contact->>'purpose',new.id,1,
      jsonb_build_object('delayBotDigest',bot,'delay',jsonb_build_object('customerFirstName',coalesce(nullif(split_part(c.name,' ',1),''),'Customer'),
        'originalProductName',new.order_snapshot->>'productName')))
    returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,case when code is null then 'queued' else 'skipped' end,
    coalesce(j.reason,'A reported shipment delay queued an order update.'));
  return new;
end $$;
drop trigger if exists ambassadors_enqueue_shipment_delay on ambassadors_local_recovery.cases;
create trigger ambassadors_enqueue_shipment_delay after insert on ambassadors_local_recovery.cases for each row execute function ambassadors_local_workflow_jobs.enqueue_delay_report();
create or replace function public.ambassadors_local_recovery_offer_enqueue(p_offer uuid,p_version integer)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o record;k record;c record;contact jsonb;bot_digest text;pref text;job ambassadors_local_workflow_jobs.jobs%rowtype;checkpoint jsonb;why text;state text;inserted boolean:=false;
begin
  if p_offer is null or p_version is null or p_version<1 then raise exception 'INVALID_INPUT'; end if;
  select offer_row.*,case_row.order_id,case_row.source_receipt_id,case_row.source_run_id,case_row.order_snapshot,case_row.current_offer_id
    into o from ambassadors_local_recovery.offers offer_row join ambassadors_local_recovery.cases case_row on case_row.id=offer_row.case_id and case_row.org_id=offer_row.org_id
    where offer_row.id=p_offer and offer_row.version=p_version and offer_row.status='approved' and case_row.current_offer_id=offer_row.id for share;
  if not found or not ambassadors_local_recovery.offer_eligible(p_offer,p_version) then raise exception 'CONFLICT'; end if;
  select customer_row.id,customer_row.name,customer_row.consented into c from public.customers customer_row where customer_row.id=o.customer_id and customer_row.org_id=o.org_id for share;
  if not found or not c.consented then raise exception 'CONSENT_REQUIRED'; end if;
  select coalesce((select x.message_preference from ambassadors_local_context.profiles x where x.org_id=o.org_id and x.customer_id=o.customer_id),'proactive') into pref;
  select cfg.bot_digest into bot_digest from ambassadors_local_workflow_jobs.config cfg where cfg.id;
  contact:=case when bot_digest ~ '^[a-f0-9]{64}$' and pref='proactive'
    then public.ambassadors_local_telegram_contact_resolve(o.org_id,o.customer_id,bot_digest,'proactive') else null end;
  if contact is not null and (contact->>'purpose' is distinct from 'transactional_and_proactive' or contact->>'status' is distinct from 'active') then contact:=null; end if;
  state:=case when contact is null then 'skipped' else 'queued' end;
  why:=case when contact is null then 'No current proactive Telegram contact was bound when the recovery offer was approved.' else null end;
  checkpoint:=jsonb_build_object('recovery',jsonb_build_object(
    'customerFirstName',coalesce(nullif(split_part(c.name,' ',1),''),'Customer'),
    'originalProductName',coalesce(o.order_snapshot->>'productName','your delayed item'),
    'offerProductId',o.product_snapshot->>'id','offerProductName',coalesce(o.product_snapshot->>'name','your approved match'),
    'priceCents',o.price_cents,'catalogPriceCents',o.catalog_price_cents,'expiresAt',o.expires_at));
  insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,reason_code,reason,
      contact_id,contact_revision,contact_purpose,source_offer_id,source_offer_version,checkpoint_data)
    values(o.org_id,o.customer_id,o.order_id,o.source_receipt_id,o.source_run_id,'shipment_recovery_offer',1,state,case when state='queued' then 'queued' else 'done' end,
      case when state='queued' then null else 'CONTACT_UNBOUND' end,why,(contact->>'id')::uuid,(contact->>'revision')::integer,contact->>'purpose',p_offer,p_version,checkpoint)
    on conflict do nothing returning * into job;
  inserted:=found;
  if not inserted then select * into job from ambassadors_local_workflow_jobs.jobs where org_id=o.org_id and source_offer_id=p_offer and source_offer_version=p_version for update; end if;
  if job.id is null then raise exception 'CONFLICT'; end if;
  if inserted then perform ambassadors_local_workflow_jobs.event(job,case when job.state='queued' then 'queued' else 'skipped' end,coalesce(job.reason,'Approved recovery offer queued for private Telegram delivery.')); end if;
  return job.id;
end $$;
create or replace function ambassadors_local_workflow_jobs.lock_owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_workflow_jobs.jobs language plpgsql security invoker set search_path=pg_catalog as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;
begin
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_id for update;
  if not found or j.state<>'running' or j.lease_owner is distinct from p_owner or j.fence<>p_fence or j.lease_until<=clock_timestamp() then
    raise exception using message='CONFLICT',detail='WORKFLOW_LEASE_LOST';
  end if;
  return j;
end $$;
create or replace function ambassadors_local_workflow_jobs.enqueue_receipt()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o public.orders%rowtype;r record;j ambassadors_local_workflow_jobs.jobs%rowtype;consent boolean;pref text;code text;why text;contact jsonb;bot_digest text;intent text;
begin
  select * into o from public.orders where id=new.order_id and org_id=new.org_id;
  if not found or o.status<>'simulated_completed' or o.run_id<>new.run_id or new.dto->>'runId' is distinct from new.run_id::text
    or new.dto->>'id' is distinct from new.id::text or new.dto->>'productId' is distinct from o.product_id
    or (new.dto->>'totalCents')::integer is distinct from o.total_cents then
    raise exception 'Invalid completed receipt for workflow enqueue';
  end if;
  insert into ambassadors_local_workflow_jobs.dispatches(source_receipt_id,org_id,customer_id,mode)
    values(new.id,new.org_id,o.customer_id,case when coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then 'durable' else 'legacy' end) on conflict do nothing;
  if not exists(select 1 from ambassadors_local_workflow_jobs.dispatches where source_receipt_id=new.id and mode='durable') then return new; end if;
  -- Operator completion updates agent_runs after this insert; order/receipt bindings are authoritative here.
  select c.consented,coalesce(x.message_preference,'proactive') into consent,pref from public.customers c
    left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.id=o.customer_id and c.org_id=o.org_id;
  select c.bot_digest into bot_digest from ambassadors_local_workflow_jobs.config c where c.id;
  for r in select id,revision,enabled from ambassadors_local_workflows.rules where id in ('purchase_confirmation','personalized_followup') order by id loop
    intent:=case when r.id='personalized_followup' then 'proactive' else 'transactional' end;
    contact:=case when bot_digest ~ '^[a-f0-9]{64}$' then public.ambassadors_local_telegram_contact_resolve(new.org_id,o.customer_id,bot_digest,intent) else null end;
    code:=case when not coalesce(consent,false) then 'CONSENT_WITHDRAWN' when not r.enabled then 'WORKFLOW_DISABLED'
      when pref='none' or (r.id='personalized_followup' and pref<>'proactive') then 'CONTACT_POLICY'
      when contact is null then 'CONTACT_UNBOUND' else null end;
    why:=case code when 'CONSENT_WITHDRAWN' then 'Customer consent was unavailable when the purchase completed.'
      when 'WORKFLOW_DISABLED' then 'This workflow was disabled when the purchase completed.' when 'CONTACT_POLICY' then 'The contact preference excluded this workflow when the purchase completed.'
      when 'CONTACT_UNBOUND' then 'No current Telegram contact was bound when the purchase completed.' else null end;
    insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,reason_code,reason,contact_id,contact_revision,contact_purpose)
      values(new.org_id,o.customer_id,o.id,new.id,new.run_id,r.id,r.revision,case when code is null then 'queued' else 'skipped' end,
        case when code is null then 'queued' else 'done' end,code,why,(contact->>'id')::uuid,(contact->>'revision')::integer,contact->>'purpose') on conflict do nothing returning * into j;
    if found then perform ambassadors_local_workflow_jobs.event(j,case when code is null then 'queued' else 'skipped' end,coalesce(why,'Completed purchase queued this workflow.')); end if;
  end loop;
  return new;
end $$;
drop trigger if exists ambassadors_enqueue_purchase_workflows on public.action_receipts;
create trigger ambassadors_enqueue_purchase_workflows after insert on public.action_receipts for each row execute function ambassadors_local_workflow_jobs.enqueue_receipt();
-- Only exact saved provider outcomes are recoverable. No provider call occurs during reconciliation.
-- Historical model/card binding; current agent/contact policy must not erase accepted effects.
create or replace function ambassadors_local_workflow_jobs.model_proven(j ambassadors_local_workflow_jobs.jobs)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select case when j.workflow_id='personalized_followup' then exists(select 1 from ambassadors_local_reasoning.receipts rr
   where rr.id=(j.checkpoint_data->>'reasoningReceiptId')::uuid and rr.org_id=j.org_id and rr.customer_id=j.customer_id
     and rr.task_id=(j.checkpoint_data->>'taskId')::uuid and rr.task_version=(j.checkpoint_data->>'taskVersion')::integer
     and rr.idempotency_key='job-'||j.id::text||'-reasoning' and rr.status='ready' and rr.result_json is not null
     and jsonb_typeof(rr.result_json->'candidateRationales')='array'
     and jsonb_array_length(coalesce(j.checkpoint_data->'requiredProductIds','[]'::jsonb)) between 1 and 3
     and j.checkpoint_data->'requiredProductIds'=(select jsonb_agg(x.value->>'productId' order by x.n)
       from jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where x.n<=3)) else false end;
$$;
create or replace function ambassadors_local_workflow_jobs.delivery_proven(j ambassadors_local_workflow_jobs.jobs)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
  select case when j.workflow_id='purchase_confirmation' then exists(
    select 1 from ambassadors_local_workflows.deliveries d where d.org_id=j.org_id and d.customer_id=j.customer_id
      and d.receipt_id=j.source_receipt_id and d.workflow_id=j.workflow_id and d.status='accepted' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose)
  when j.workflow_id='shipment_recovery_offer' then exists(
    select 1 from ambassadors_local_workflow_jobs.recovery_deliveries d where d.org_id=j.org_id and d.customer_id=j.customer_id
      and d.job_id=j.id and d.offer_id=j.source_offer_id and d.offer_version=j.source_offer_version and d.status='accepted' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose)
  when j.workflow_id='shipment_delay_update' then exists(
    select 1 from ambassadors_local_workflow_jobs.delay_deliveries d where d.job_id=j.id and d.org_id=j.org_id and d.customer_id=j.customer_id
      and d.case_id=j.source_case_id and d.report_version=j.source_report_version and d.status='accepted' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose
      and d.bot_digest=j.checkpoint_data->>'delayBotDigest' and d.idempotency_key='job-'||j.id::text||'-shipment-delay')
  when j.workflow_id='personalized_followup' then ambassadors_local_workflow_jobs.model_proven(j) and exists(select 1 from ambassadors_local_telegram.receipts d where d.org_id=j.org_id and d.customer_id=j.customer_id
    and d.task_id=(j.checkpoint_data->>'taskId')::uuid and d.task_version=(j.checkpoint_data->>'taskVersion')::integer
    and d.idempotency_key='job-'||j.id::text||'-telegram' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose
    and d.status in ('sending','accepted','unknown')
    and jsonb_array_length(coalesce(j.checkpoint_data->'requiredProductIds','[]'::jsonb))>0
    and not exists(select 1 from jsonb_array_elements_text(j.checkpoint_data->'requiredProductIds') as required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=d.id and c.org_id=j.org_id
        and c.customer_id=j.customer_id and c.task_id=d.task_id and c.task_version=d.task_version and c.chat_hash=d.chat_hash
        and c.contact_id=d.contact_id and c.contact_revision=d.contact_revision and c.contact_purpose=d.contact_purpose
      and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null))) else false end;
$$;
create or replace function ambassadors_local_workflow_jobs.recovery_delivery_json(d ambassadors_local_workflow_jobs.recovery_deliveries,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',d.id,'jobId',d.job_id,'offerId',d.offer_id,'offerVersion',d.offer_version,
    'contactId',d.contact_id,'contactRevision',d.contact_revision,'contactPurpose',d.contact_purpose,'status',d.status,
    'messageId',d.message_id,'providerStatus',d.provider_status,'errorCode',d.error_code,'createdAt',d.created_at,'updatedAt',d.updated_at,'newlyReserved',p_new);
$$;
create or replace function public.ambassadors_local_recovery_offer_delivery_reserve(
  p_job uuid,p_owner uuid,p_fence bigint,p_offer uuid,p_offer_version integer,p_org text,p_actor text,p_key text,p_fingerprint text,
  p_chat_hash text,p_bot_digest text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.recovery_deliveries%rowtype;contact jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_offer is null
    or p_offer_version is null or p_offer_version<1 or p_key is null or length(p_key) not between 8 and 200 or p_fingerprint is null
    or length(p_fingerprint) not between 8 and 200 or p_chat_hash !~ '^[a-f0-9]{64}$' or p_bot_digest !~ '^[a-f0-9]{64}$'
    or p_contact_id is null or p_contact_revision is null or p_contact_revision<1 or p_contact_purpose is distinct from 'transactional_and_proactive' then
    raise exception 'INVALID_INPUT';
  end if;
  j:=ambassadors_local_workflow_jobs.lock_owned(p_job,p_owner,p_fence);
  if j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_recovery_offer' or j.source_offer_id is distinct from p_offer
    or j.source_offer_version is distinct from p_offer_version then raise exception 'CONFLICT'; end if;
  select * into d from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=j.id for update;
  if found then
    if d.offer_id is distinct from p_offer or d.offer_version is distinct from p_offer_version or d.contact_id is distinct from p_contact_id
      or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
      or d.chat_hash is distinct from p_chat_hash or d.bot_digest is distinct from p_bot_digest
      or d.idempotency_key is distinct from p_key or d.fingerprint is distinct from p_fingerprint then raise exception 'CONFLICT'; end if;
    return ambassadors_local_workflow_jobs.recovery_delivery_json(d,false);
  end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_actor,p_bot_digest,'proactive',p_contact_id,p_contact_revision);
  if contact is null or contact->>'purpose' is distinct from p_contact_purpose or contact->>'status' is distinct from 'active'
    or encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat_hash then raise exception 'CONSENT_REQUIRED'; end if;
  if not ambassadors_local_recovery.offer_eligible(p_offer,p_offer_version) then raise exception 'CONSENT_REQUIRED'; end if;
  insert into ambassadors_local_workflow_jobs.recovery_deliveries(job_id,org_id,customer_id,offer_id,offer_version,contact_id,contact_revision,contact_purpose,
      bot_digest,chat_hash,reservation_owner,reservation_fence,idempotency_key,fingerprint,status)
    values(j.id,p_org,p_actor,p_offer,p_offer_version,p_contact_id,p_contact_revision,p_contact_purpose,p_bot_digest,p_chat_hash,p_owner,p_fence,p_key,p_fingerprint,'sending') returning * into d;
  update ambassadors_local_workflow_jobs.jobs set delivery_started=true,effect_inflight=true,updated_at=clock_timestamp() where id=j.id;
  return ambassadors_local_workflow_jobs.recovery_delivery_json(d,true);
end $$;
create or replace function public.ambassadors_local_recovery_offer_delivery_settle(
  p_job uuid,p_owner uuid,p_fence bigint,p_org text,p_actor text,p_key text,p_fingerprint text,p_offer uuid,p_offer_version integer,
  p_contact_id uuid,p_contact_revision integer,p_contact_purpose text,p_status text,p_message_id text,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.recovery_deliveries%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_offer is null
    or p_offer_version is null or p_key is null or p_fingerprint is null or p_contact_id is null or p_contact_revision is null
    or p_contact_purpose is distinct from 'transactional_and_proactive' or p_status not in ('accepted','failed','unknown')
    or (p_status='accepted' and (p_message_id is null or length(p_message_id)=0)) then raise exception 'INVALID_INPUT'; end if;
  select * into d from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=p_job for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if d.org_id is distinct from p_org or d.customer_id is distinct from p_actor or d.offer_id is distinct from p_offer or d.offer_version is distinct from p_offer_version or d.contact_id is distinct from p_contact_id
    or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
    or d.idempotency_key is distinct from p_key or d.fingerprint is distinct from p_fingerprint
    or d.reservation_owner is distinct from p_owner or d.reservation_fence is distinct from p_fence then raise exception 'CONFLICT'; end if;
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_job for share;
  if not found or j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_recovery_offer' or j.source_offer_id is distinct from p_offer
    or j.source_offer_version is distinct from p_offer_version then raise exception 'CONFLICT'; end if;
  if d.status<>'sending' then return ambassadors_local_workflow_jobs.recovery_delivery_json(d,false); end if;
  update ambassadors_local_workflow_jobs.recovery_deliveries set status=p_status,message_id=coalesce(p_message_id,message_id),
    provider_status=p_status,error_code=p_error_code,updated_at=clock_timestamp() where id=d.id returning * into d;
  return ambassadors_local_workflow_jobs.recovery_delivery_json(d,false);
end $$;
create or replace function ambassadors_local_workflow_jobs.delay_policy(j ambassadors_local_workflow_jobs.jobs,p_bot text default null,p_chat text default null)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c public.customers%rowtype;contact jsonb;cfg ambassadors_local_workflow_jobs.config%rowtype;pref text;
begin
  select * into c from public.customers where id=j.customer_id and org_id=j.org_id for share;
  select message_preference into pref from ambassadors_local_context.profiles where org_id=j.org_id and customer_id=j.customer_id for share;
  select * into cfg from ambassadors_local_workflow_jobs.config where id for share;
  perform 1 from ambassadors_local_contacts.contacts where id=j.contact_id for share;
  if not coalesce(cfg.enabled,false) then return 'The durable worker is disabled.';end if;
  if c.id is null or not c.consented then return 'Customer profile consent is unavailable.';end if;
  if coalesce(pref,'proactive')='none' then return 'The customer disabled order updates.';end if;
  if cfg.bot_digest is distinct from j.checkpoint_data->>'delayBotDigest' or (p_bot is not null and cfg.bot_digest is distinct from p_bot) then return 'The Telegram bot configuration changed.';end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(j.org_id,j.customer_id,cfg.bot_digest,'transactional',j.contact_id,j.contact_revision);
  if j.contact_id is null or contact is null or contact->>'purpose' is distinct from j.contact_purpose
    or (p_chat is not null and encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat)
    then return 'The Telegram contact changed or is no longer eligible.';end if;
  if ambassadors_local_workflow_jobs.delay_source_valid(j) is not true
    or j.checkpoint_data->'delay'->>'originalProductName' is distinct from (select order_snapshot->>'productName' from ambassadors_local_recovery.cases where id=j.source_case_id)
    then return 'The original shipment-delay report is unavailable.';end if;
  return null;
end $$;
create or replace function ambassadors_local_workflow_jobs.delay_delivery_json(d ambassadors_local_workflow_jobs.delay_deliveries,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',d.id,'jobId',d.job_id,'caseId',d.case_id,'reportVersion',d.report_version,
    'contactId',d.contact_id,'contactRevision',d.contact_revision,'contactPurpose',d.contact_purpose,'status',d.status,
    'messageId',d.message_id,'providerStatus',d.provider_status,'errorCode',d.error_code,'createdAt',d.created_at,'updatedAt',d.updated_at,'newlyReserved',p_new);
$$;
create or replace function public.ambassadors_local_shipment_delay_delivery_reserve(
  p_job uuid,p_owner uuid,p_fence bigint,p_case uuid,p_report_version integer,p_org text,p_actor text,p_key text,p_fingerprint text,
  p_chat_hash text,p_bot_digest text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.delay_deliveries%rowtype;why text;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_case is null
    or p_report_version is distinct from 1 or p_key is distinct from 'job-'||p_job::text||'-shipment-delay'
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_contact_id is null or p_contact_revision is null or p_contact_revision<1
    or p_contact_purpose is null or p_contact_purpose not in ('transactional','transactional_and_proactive') then raise exception 'INVALID_INPUT';end if;
  j:=ambassadors_local_workflow_jobs.lock_owned(p_job,p_owner,p_fence);
  if j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_delay_update' or j.source_case_id is distinct from p_case
    or j.source_report_version is distinct from p_report_version or j.contact_id is distinct from p_contact_id or j.contact_revision is distinct from p_contact_revision
    or j.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT';end if;
  select * into d from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id for update;
  if found then
    if d.case_id is distinct from p_case or d.report_version is distinct from p_report_version or d.org_id<>p_org or d.customer_id<>p_actor
      or d.contact_id is distinct from p_contact_id or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
      or d.bot_digest is distinct from p_bot_digest or d.chat_hash is distinct from p_chat_hash or d.idempotency_key is distinct from p_key
      or d.fingerprint is distinct from p_fingerprint then raise exception 'CONFLICT';end if;
    return ambassadors_local_workflow_jobs.delay_delivery_json(d,false);
  end if;
  why:=ambassadors_local_workflow_jobs.delay_policy(j,p_bot_digest,p_chat_hash);
  if why is not null then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_workflow_jobs.delay_deliveries(job_id,org_id,customer_id,case_id,report_version,contact_id,contact_revision,contact_purpose,
    bot_digest,chat_hash,reservation_owner,reservation_fence,idempotency_key,fingerprint,status)
    values(j.id,p_org,p_actor,p_case,1,p_contact_id,p_contact_revision,p_contact_purpose,p_bot_digest,p_chat_hash,p_owner,p_fence,p_key,p_fingerprint,'sending') returning * into d;
  update ambassadors_local_workflow_jobs.jobs set delivery_started=true,effect_inflight=true,updated_at=clock_timestamp() where id=j.id;
  return ambassadors_local_workflow_jobs.delay_delivery_json(d,true);
end $$;
create or replace function public.ambassadors_local_shipment_delay_delivery_settle(
  p_job uuid,p_owner uuid,p_fence bigint,p_case uuid,p_report_version integer,p_org text,p_actor text,p_key text,p_fingerprint text,
  p_chat_hash text,p_bot_digest text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text,p_status text,p_message_id text,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.delay_deliveries%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_case is null
    or p_report_version is distinct from 1 or p_key is null or p_fingerprint is null or p_chat_hash is null or p_bot_digest is null
    or p_contact_id is null or p_contact_revision is null or p_contact_purpose is null
    or p_status is null or p_status not in ('accepted','failed','unknown')
    or (p_status='accepted' and (p_message_id is null or p_message_id !~ '^[1-9][0-9]{0,19}$'))
    or (p_status<>'accepted' and p_message_id is not null) then raise exception 'INVALID_INPUT';end if;
  -- Preserve reservation evidence after cancellation/lease loss, in the same job->delivery lock order.
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_job for share;
  if not found or j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_delay_update' or j.source_case_id is distinct from p_case
    or j.source_report_version is distinct from p_report_version then raise exception 'CONFLICT';end if;
  select * into d from ambassadors_local_workflow_jobs.delay_deliveries where job_id=p_job for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if d.org_id<>p_org or d.customer_id<>p_actor or d.case_id is distinct from p_case or d.report_version is distinct from p_report_version
    or d.contact_id is distinct from p_contact_id or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
    or d.bot_digest is distinct from p_bot_digest or d.chat_hash is distinct from p_chat_hash or d.idempotency_key is distinct from p_key or d.fingerprint is distinct from p_fingerprint
    or d.reservation_owner is distinct from p_owner or d.reservation_fence is distinct from p_fence then raise exception 'CONFLICT';end if;
  if d.status<>'sending' then
    if d.status is distinct from p_status or d.message_id is distinct from p_message_id or d.error_code is distinct from p_error_code then raise exception 'CONFLICT';end if;
    return ambassadors_local_workflow_jobs.delay_delivery_json(d,false);
  end if;
  update ambassadors_local_workflow_jobs.delay_deliveries set status=p_status,message_id=p_message_id,provider_status=p_status,error_code=p_error_code,
    updated_at=clock_timestamp() where id=d.id returning * into d;
  return ambassadors_local_workflow_jobs.delay_delivery_json(d,false);
end $$;
create or replace function ambassadors_local_workflow_jobs.claim(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;ambiguous boolean;rr ambassadors_local_reasoning.receipts%rowtype;linked uuid;data jsonb;proven boolean;
begin
  if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 180 or p_lane is null or p_lane not in ('all','transactional','recommendation') then raise exception 'INVALID_INPUT'; end if;
  if not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then return null; end if;
  for j in select * from ambassadors_local_workflow_jobs.jobs where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id in ('personalized_followup','shipment_recovery_offer'))) and state='queued' and (contact_id is null or contact_revision is null or contact_purpose is null) for update skip locked loop
    update ambassadors_local_workflow_jobs.jobs set state='skipped',step='done',reason_code='CONTACT_UNBOUND',reason='This queued workflow has no durable Telegram contact binding.',version=version+1,updated_at=clock_timestamp() where id=j.id returning * into j;
    perform ambassadors_local_workflow_jobs.event(j,'skipped',j.reason);
  end loop;
  for j in select * from ambassadors_local_workflow_jobs.jobs where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id in ('personalized_followup','shipment_recovery_offer'))) and ((state='running' and lease_until<=clock_timestamp())
    or (state='needs_attention' and reason_code='EXPIRED_PROVIDER_STEP')) order by (state='running') desc,recovery_checked_at nulls first,created_at for update skip locked limit 25 loop
    data:=j.checkpoint_data;proven:=ambassadors_local_workflow_jobs.delivery_proven(j);
    if j.state='running' then perform ambassadors_local_workflow_jobs.event(j,'lease_expired','Worker lease expired.'); end if;
    if proven then
      if j.workflow_id='purchase_confirmation' then
        select id into linked from ambassadors_local_workflows.deliveries where org_id=j.org_id and customer_id=j.customer_id and receipt_id=j.source_receipt_id and workflow_id=j.workflow_id and status='accepted';
        data:=data||jsonb_build_object('workflowReceiptId',linked,'deliveryReceiptId',linked);
      elsif j.workflow_id='shipment_recovery_offer' then
        select id into linked from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=j.id and offer_id=j.source_offer_id and offer_version=j.source_offer_version and status='accepted';
        data:=data||jsonb_build_object('deliveryReceiptId',linked);
      elsif j.workflow_id='shipment_delay_update' then
        select id into linked from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id and case_id=j.source_case_id and report_version=j.source_report_version and status='accepted';
        data:=data||jsonb_build_object('deliveryReceiptId',linked);
      elsif j.workflow_id='personalized_followup' then
        select id into linked from ambassadors_local_telegram.receipts where org_id=j.org_id and customer_id=j.customer_id and task_id=(data->>'taskId')::uuid
          and task_version=(data->>'taskVersion')::integer and idempotency_key='job-'||j.id::text||'-telegram';
        data:=data||jsonb_build_object('deliveryReceiptId',linked);
      end if;
    elsif j.workflow_id='personalized_followup' and j.model_started and not j.delivery_started then
      select r.* into rr from ambassadors_local_reasoning.receipts r join public.agent_tasks t on t.id=r.task_id and t.org_id=r.org_id and t.customer_id=r.customer_id
        join public.customer_agents a on a.id=t.customer_agent_id join public.customers c on c.id=r.customer_id and c.org_id=r.org_id
        where r.org_id=j.org_id and r.customer_id=j.customer_id and r.task_id=(data->>'taskId')::uuid and r.task_version=(data->>'taskVersion')::integer
          and r.idempotency_key='job-'||j.id::text||'-reasoning' and r.status='ready' and r.result_json is not null
          and r.fingerprint ~ '^[a-f0-9]{64}$' and t.version=r.task_version and t.brain_revision=r.brain_revision and a.brain_revision=r.brain_revision
          and a.status='active' and c.consented and t.state='input_required' and t.checkpoint_json->>'step'='proposals_ready';
      if found then data:=data||jsonb_build_object('reasoningReceiptId',rr.id,'reasoningReady',true); end if;
    end if;
    ambiguous:=not proven and (j.delivery_started or (j.model_started and not coalesce((data->>'reasoningReady')::boolean,false)));
    if j.state='needs_attention' and ambiguous then
      update ambassadors_local_workflow_jobs.jobs set recovery_checked_at=clock_timestamp() where id=j.id;
      continue;
    end if;
    update ambassadors_local_workflow_jobs.jobs set state=case when proven then 'accepted' when ambiguous then 'needs_attention' else 'queued' end,
      step=case when proven then 'done' else step end,checkpoint_data=data,effect_inflight=ambiguous,recovery_checked_at=clock_timestamp(),
      fence=fence+1,version=version+1,lease_owner=null,lease_until=null,updated_at=clock_timestamp(),
      reason_code=case when proven then 'SAVED_DELIVERY_RECOVERED' when ambiguous then 'EXPIRED_PROVIDER_STEP' else 'LOCAL_STEP_RESUMABLE' end,
      reason=case when proven then 'Saved provider receipts verify every required message.' when ambiguous then 'A provider step may have executed; automatic replay is blocked.' else 'Saved checkpoints can resume without repeating verified provider work.' end
      where id=j.id returning * into j;
    perform ambassadors_local_workflow_jobs.event(j,case when proven then 'accepted' when ambiguous then 'needs_attention' else 'queued' end,j.reason);
  end loop;
  select * into j from ambassadors_local_workflow_jobs.jobs where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id in ('personalized_followup','shipment_recovery_offer'))) and state='queued' order by case workflow_id when 'purchase_confirmation' then 0 else 1 end,created_at,id for update skip locked limit 1;
  if not found then return null; end if;
  update ambassadors_local_workflow_jobs.jobs set state='running',lease_owner=p_owner,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
    fence=fence+1,version=version+1,attempt=attempt+1,updated_at=clock_timestamp(),reason_code=null,reason=null where id=j.id returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,'claimed','Worker claimed the next durable checkpoint.');
  return ambassadors_local_workflow_jobs.context(j);
end $$;
create or replace function public.ambassadors_local_workflow_jobs_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
 select ambassadors_local_workflow_jobs.claim(p_owner,p_lease_seconds,'all');
$$;
create or replace function public.ambassadors_local_workflow_jobs_claim_lane(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if p_lane is null or p_lane not in ('transactional','recommendation') then raise exception 'INVALID_INPUT';end if;
 return ambassadors_local_workflow_jobs.claim(p_owner,p_lease_seconds,p_lane);
end $$;
create or replace function public.ambassadors_local_workflow_job_guard(p_id uuid,p_owner uuid,p_fence bigint,p_effect text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;c public.customers%rowtype;r ambassadors_local_workflows.rules%rowtype;pref text;why text;linked uuid;contact jsonb;bot_digest text;intent text;
begin
  j:=ambassadors_local_workflow_jobs.lock_owned(p_id,p_owner,p_fence);
  if p_effect is not null and p_effect not in ('policy','model','delivery') then raise exception 'INVALID_INPUT'; end if;
  if j.workflow_id not in ('purchase_confirmation','personalized_followup','shipment_recovery_offer','shipment_delay_update') then raise exception 'CONFLICT';end if;
  if j.workflow_id='shipment_delay_update' and p_effect is not null then
    if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
    if p_effect='model' then raise exception 'INVALID_INPUT';end if;
    if ambassadors_local_workflow_jobs.delivery_proven(j) then
      select id into linked from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id and status='accepted';
      update ambassadors_local_workflow_jobs.jobs set state='accepted',step='done',effect_inflight=false,version=version+1,fence=fence+1,
        checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked),lease_owner=null,lease_until=null,
        reason_code='SAVED_DELIVERY_RECOVERED',reason='Saved provider evidence verifies the shipment-delay update.',updated_at=clock_timestamp() where id=j.id returning * into j;
      perform ambassadors_local_workflow_jobs.event(j,'accepted',j.reason);return ambassadors_local_workflow_jobs.context(j);
    end if;
    if exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id
      and not(status='sending' and reservation_owner=p_owner and reservation_fence=p_fence)) then
      update ambassadors_local_workflow_jobs.jobs set state='needs_attention',effect_inflight=true,version=version+1,fence=fence+1,lease_owner=null,lease_until=null,
        reason_code='EXPIRED_PROVIDER_STEP',reason='An existing delivery reservation cannot be automatically resent.',updated_at=clock_timestamp() where id=j.id returning * into j;
      perform ambassadors_local_workflow_jobs.event(j,'needs_attention',j.reason);return ambassadors_local_workflow_jobs.context(j);
    end if;
  end if;
  if p_effect is not null then
    select * into c from public.customers where id=j.customer_id and org_id=j.org_id for share;
    select message_preference into pref from ambassadors_local_context.profiles where org_id=j.org_id and customer_id=j.customer_id for share;
    select cfg.bot_digest into bot_digest from ambassadors_local_workflow_jobs.config cfg where cfg.id;
    intent:=case when j.workflow_id in ('personalized_followup','shipment_recovery_offer') then 'proactive' else 'transactional' end;
    contact:=case when bot_digest ~ '^[a-f0-9]{64}$' and j.contact_id is not null then public.ambassadors_local_telegram_contact_resolve(j.org_id,j.customer_id,bot_digest,intent,j.contact_id,j.contact_revision) else null end;
    pref:=coalesce(pref,'proactive');
    if j.workflow_id='shipment_delay_update' then
      why:=ambassadors_local_workflow_jobs.delay_policy(j);
    elsif j.workflow_id='shipment_recovery_offer' then
      why:=case when not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then 'The durable worker is disabled.'
        when c.id is null or not c.consented then 'Customer profile consent is unavailable.'
        when pref='none' or pref<>'proactive' then 'The customer has disabled proactive messages.'
        when j.contact_id is null or j.contact_revision is null then 'The recovery offer has no durable Telegram contact binding.'
        when contact is null or contact->>'purpose' is distinct from 'transactional_and_proactive' then 'The Telegram contact changed or is no longer eligible.'
        when not exists(select 1 from ambassadors_local_recovery.offers o join ambassadors_local_recovery.cases k on k.id=o.case_id and k.org_id=o.org_id
          where o.id=j.source_offer_id and o.version=j.source_offer_version and o.status='approved' and k.current_offer_id=o.id and o.expires_at>clock_timestamp()
            and ambassadors_local_recovery.offer_eligible(o.id,o.version)) then 'The approved recovery offer changed, expired, or is no longer eligible.' else null end;
    else
      select * into r from ambassadors_local_workflows.rules where id=j.workflow_id for share;
      why:=case when not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then 'The durable worker is disabled.'
        when c.id is null or not c.consented then 'Customer profile consent is unavailable.' when r.id is null or not r.enabled then 'The workflow is disabled.'
        when pref='none' or (j.workflow_id='personalized_followup' and pref<>'proactive') then 'The customer permits transactional messages only.'
        when j.contact_id is null or j.contact_revision is null then 'The workflow has no durable Telegram contact binding.'
        when contact is null or contact->>'purpose' is distinct from j.contact_purpose then 'The Telegram contact changed or is no longer eligible.'
        when not exists(select 1 from public.action_receipts a join public.orders o on o.id=a.order_id and o.org_id=a.org_id
          where a.id=j.source_receipt_id and a.org_id=j.org_id and o.id=j.order_id and o.customer_id=j.customer_id and o.status='simulated_completed') then 'The source purchase is unavailable.' else null end;
    end if;
    if why is not null then
      update ambassadors_local_workflow_jobs.jobs set state='skipped',reason_code=case when j.workflow_id='shipment_recovery_offer'
        and why not in ('The durable worker is disabled.','Customer profile consent is unavailable.') then 'RECOVERY_OFFER_STALE' else 'POLICY_BLOCKED' end,reason=why,version=version+1,
        fence=fence+1,lease_owner=null,lease_until=null,updated_at=clock_timestamp() where id=j.id returning * into j;
      perform ambassadors_local_workflow_jobs.event(j,'skipped',why);
      return ambassadors_local_workflow_jobs.context(j);
    end if;
    update ambassadors_local_workflow_jobs.jobs set effect_inflight=effect_inflight or p_effect in ('model','delivery'),model_started=model_started or p_effect='model',delivery_started=delivery_started or p_effect='delivery',
      rule_revision=case when j.workflow_id in ('shipment_recovery_offer','shipment_delay_update') then 1 else r.revision end,lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=j.id returning * into j;
    if p_effect='delivery' then
      if j.workflow_id='purchase_confirmation' then
        select id into linked from ambassadors_local_workflows.deliveries where org_id=j.org_id and customer_id=j.customer_id and receipt_id=j.source_receipt_id and workflow_id=j.workflow_id;
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('workflowReceiptId',linked,'deliveryReceiptId',linked) where id=j.id returning * into j; end if;
      elsif j.workflow_id='shipment_recovery_offer' then
        select id into linked from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=j.id and offer_id=j.source_offer_id and offer_version=j.source_offer_version;
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked) where id=j.id returning * into j; end if;
      elsif j.workflow_id='shipment_delay_update' then
        select id into linked from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id and case_id=j.source_case_id and report_version=j.source_report_version;
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked) where id=j.id returning * into j;end if;
      elsif j.workflow_id='personalized_followup' then
        select id into linked from ambassadors_local_telegram.receipts where org_id=j.org_id and customer_id=j.customer_id and task_id=(j.checkpoint_data->>'taskId')::uuid and idempotency_key='job-'||j.id::text||'-telegram';
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked) where id=j.id returning * into j; end if;
      end if;
    end if;
  else
    update ambassadors_local_workflow_jobs.jobs set lease_until=clock_timestamp()+interval '120 seconds' where id=j.id returning * into j;
  end if;
  return ambassadors_local_workflow_jobs.context(j);
end $$;
create or replace function public.ambassadors_local_workflow_job_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_step text,p_data jsonb default '{}'::jsonb,p_state text default null,p_reason_code text default null,p_reason text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;data jsonb;k text;terminal text;
begin
  j:=ambassadors_local_workflow_jobs.lock_owned(p_id,p_owner,p_fence);
  if p_step not in ('preparing','reasoning','delivery','done') or coalesce(length(p_reason),0)>240 or coalesce(length(p_reason_code),0)>80
    or p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>4096 then raise exception 'INVALID_INPUT'; end if;
  for k in select jsonb_object_keys(p_data) loop
    if k not in ('taskId','taskVersion','reasoningReceiptId','reasoningReady','deliveryReceiptId','requiredCardCount','requiredProductIds','workflowReceiptId') then raise exception 'INVALID_INPUT'; end if;
  end loop;
  if j.workflow_id='shipment_delay_update' and (p_step='reasoning' or exists(select 1 from jsonb_object_keys(p_data) k where k<>'deliveryReceiptId')) then raise exception 'INVALID_INPUT';end if;
  data:=j.checkpoint_data||p_data;terminal:=p_state;
  if coalesce((data->>'reasoningReady')::boolean,false) and not exists(select 1 from ambassadors_local_reasoning.receipts rr
    where rr.id=(data->>'reasoningReceiptId')::uuid and rr.task_id=(data->>'taskId')::uuid and rr.task_version=(data->>'taskVersion')::integer and rr.customer_id=j.customer_id and rr.org_id=j.org_id and rr.idempotency_key='job-'||j.id::text||'-reasoning' and rr.status='ready') then raise exception 'CONFLICT'; end if;
  if data ? 'requiredProductIds' then
    if jsonb_typeof(data->'requiredProductIds') is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
    j.checkpoint_data:=data;
    if j.workflow_id='personalized_followup' and not ambassadors_local_workflow_jobs.model_proven(j) then raise exception 'CONFLICT';end if;
  end if;
  if terminal='accepted' then
    j.checkpoint_data:=data;
    if not ambassadors_local_workflow_jobs.delivery_proven(j) then raise exception 'CONFLICT'; end if;
  end if;
  if terminal is not null and terminal not in ('accepted','skipped','failed','needs_attention') then raise exception 'INVALID_INPUT'; end if;
  if terminal='failed' and (j.effect_inflight or j.delivery_started or (j.model_started and not coalesce((data->>'reasoningReady')::boolean,false))) then terminal:='needs_attention'; end if;
  update ambassadors_local_workflow_jobs.jobs set checkpoint_data=data,step=p_step,state=coalesce(terminal,state),version=version+1,
    effect_inflight=case when terminal is not null or coalesce((data->>'reasoningReady')::boolean,false) then false else effect_inflight end,
    reason_code=p_reason_code,reason=p_reason,lease_owner=case when terminal is null then lease_owner else null end,
    lease_until=case when terminal is null then clock_timestamp()+interval '120 seconds' else null end,updated_at=clock_timestamp() where id=j.id returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,coalesce(terminal,'checkpoint'),coalesce(p_reason,case when terminal is null then 'A durable checkpoint was saved.' else 'The workflow reached a verified outcome.' end));
  return ambassadors_local_workflow_jobs.context(j);
end $$;
create or replace function public.ambassadors_local_workflow_jobs_list(p_org text,p_actor text,p_customer text default null,p_order uuid default null,p_state text default null,p_limit integer default 50)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and (p_customer is null or p_actor<>p_customer)) then raise exception 'UNAUTHORIZED'; end if;
  if p_limit not between 1 and 100 then raise exception 'INVALID_INPUT'; end if;
  return jsonb_build_object('jobs',coalesce((select jsonb_agg(ambassadors_local_workflow_jobs.dto(j) order by j.created_at desc,j.id) from (
    select * from ambassadors_local_workflow_jobs.jobs where org_id=p_org and (p_customer is null or customer_id=p_customer) and (p_order is null or order_id=p_order)
      and (p_state is null or state=p_state) order by created_at desc,id limit p_limit) j),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_workflow_job_detail(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;
begin
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_id and org_id=p_org;
  if not found or p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and p_actor is distinct from j.customer_id) then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object('job',ambassadors_local_workflow_jobs.dto(j),'events',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'step',e.step,'timestamp',e.created_at,'summary',e.summary) order by e.created_at,e.id)
    from ambassadors_local_workflow_jobs.events e where job_id=j.id),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_workflow_job_control(p_org text,p_actor text,p_id uuid,p_action text,p_expected_version integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;request jsonb;replay jsonb;result jsonb;safe boolean;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_action not in ('retry','cancel') or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  request:=jsonb_build_object('jobId',p_id,'action',p_action,'expectedVersion',p_expected_version);
  replay:=public.ambassadors_mutation_replay(p_org,'workflow_job_control',p_key,request);
  if replay is not null then return replay; end if;
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if j.version<>p_expected_version then raise exception 'CONFLICT'; end if;
  safe:=j.state='failed' and not j.effect_inflight and not j.delivery_started and (not j.model_started or coalesce((j.checkpoint_data->>'reasoningReady')::boolean,false));
  if p_action='retry' and not safe then raise exception using message='APPROVAL_REQUIRED',detail='This provider outcome cannot be safely retried.'; end if;
  if p_action='cancel' and j.state not in ('queued','running','failed','needs_attention') then raise exception 'CONFLICT'; end if;
  update ambassadors_local_workflow_jobs.jobs set state=case when p_action='retry' then 'queued' else 'cancelled' end,version=version+1,fence=fence+1,
    lease_owner=null,lease_until=null,reason_code=case when p_action='retry' then null when delivery_started or effect_inflight then 'CANCELLED_AFTER_EFFECT_START' else 'MANAGER_CANCELLED' end,
    reason=case when p_action='retry' then null when delivery_started or effect_inflight then 'Future effects are stopped; an earlier provider call may already have executed.' else 'Manager cancelled future execution.' end,
    updated_at=clock_timestamp() where id=j.id returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,case when p_action='retry' then 'retried' else 'cancelled' end,coalesce(j.reason,'Manager retried a server-proven safe local step.'));
  result:=public.ambassadors_local_workflow_job_detail(p_org,p_actor,p_id);
  perform public.ambassadors_save_mutation(p_org,'workflow_job_control',p_key,request,result);
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_job_dispatch(p_org text,p_actor text,p_receipt uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare customer text;choice text;enabled boolean;existing jsonb;
begin
  select o.customer_id into customer from public.action_receipts a join public.orders o on o.id=a.order_id and o.org_id=a.org_id
    where a.id=p_receipt and a.org_id=p_org and o.status='simulated_completed';
  if not found or p_org is distinct from 'northline' or p_actor is distinct from customer then raise exception 'NOT_FOUND'; end if;
  select c.enabled into enabled from ambassadors_local_workflow_jobs.config c where id;
  select coalesce(jsonb_agg(ambassadors_local_workflow_jobs.dto(j) order by j.workflow_id),'[]'::jsonb) into existing
    from ambassadors_local_workflow_jobs.jobs j where j.org_id=p_org and j.customer_id=customer and j.source_receipt_id=p_receipt and j.workflow_id in ('purchase_confirmation','personalized_followup');
  -- Pre-install receipts are not backfilled. An enabled installation records the gap for review.
  insert into ambassadors_local_workflow_jobs.dispatches(source_receipt_id,org_id,customer_id,mode)
    values(p_receipt,p_org,customer,case when jsonb_array_length(existing)>0 then 'durable' when enabled then 'blocked' else 'legacy' end) on conflict do nothing;
  select mode into choice from ambassadors_local_workflow_jobs.dispatches where source_receipt_id=p_receipt;
  return jsonb_build_object('mode',case when jsonb_array_length(existing)>0 then 'durable' else choice end,'enabled',coalesce(enabled,false),'jobs',existing);
end $$;
revoke all on all functions in schema ambassadors_local_workflow_jobs from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_workflow_jobs to service_role;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and
      (proname like 'ambassadors_local_shipment_delay_delivery_%' or proname like 'ambassadors_local_workflow_job_%' or proname like 'ambassadors_local_workflow_jobs_%' or proname like 'ambassadors_local_recovery_offer_%') loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-workflow-jobs.sql

-- BEGIN PORTED local-telegram-feedback.sql
create schema if not exists ambassadors_local_telegram_feedback;
revoke all on schema ambassadors_local_telegram_feedback from public,anon,authenticated;
grant usage on schema ambassadors_local_telegram_feedback to service_role;
create table if not exists ambassadors_local_telegram_feedback.interactions(
  source_id uuid primary key references ambassadors_local_telegram.children(id) on delete cascade,
  org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  feedback_revision integer not null,brain_revision bigint not null,updated_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_telegram_feedback.refreshes(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  source_id uuid not null references ambassadors_local_telegram.children(id) on delete cascade,source_task_id uuid not null,source_product_id text not null,
  feedback_revision integer not null,brain_revision bigint not null,memory_consent_id uuid,
  bot_digest text not null,contact_id uuid not null,contact_revision integer not null,contact_purpose text not null,
  state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
  step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
  version integer not null default 1,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,
  checkpoint jsonb not null default '{}',owner uuid,fence bigint not null default 0,lease_until timestamptz,
  checked_at timestamptz not null default '-infinity',created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(source_id,feedback_revision,brain_revision)
);
-- A durable request cannot extend the customer's signed callback window. Existing
-- commands receive the same bounded deadline without renewing it on reinstall.
alter table ambassadors_local_telegram_feedback.refreshes add column if not exists expires_at timestamptz;
alter table ambassadors_local_telegram_feedback.refreshes alter column expires_at set not null;
alter table ambassadors_local_telegram_feedback.refreshes add column if not exists origin text not null default 'feedback_refresh' check(origin in ('feedback_refresh','fresh_request'));
alter table ambassadors_local_telegram_feedback.refreshes add column if not exists source_handle_hash text;
do $$ declare c text;begin
 for c in select conname from pg_constraint where conrelid='ambassadors_local_telegram_feedback.refreshes'::regclass and contype='u'
  and pg_get_constraintdef(oid)='UNIQUE (source_id, feedback_revision, brain_revision)' loop
  execute format('alter table ambassadors_local_telegram_feedback.refreshes drop constraint %I',c);
 end loop;
 if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_telegram_feedback.refreshes'::regclass and conname='refresh_origin_source_check') then
  alter table ambassadors_local_telegram_feedback.refreshes add constraint refresh_origin_source_check check(
   (origin='feedback_refresh' and source_handle_hash is null) or (origin='fresh_request' and source_handle_hash is not null and source_handle_hash ~ '^[a-f0-9]{64}$'));
 end if;
end $$;
create unique index if not exists telegram_refresh_legacy_unique on ambassadors_local_telegram_feedback.refreshes(source_id,feedback_revision,brain_revision) where origin='feedback_refresh';
create unique index if not exists telegram_refresh_fresh_handle_unique on ambassadors_local_telegram_feedback.refreshes(bot_digest,source_handle_hash) where origin='fresh_request';
create table if not exists ambassadors_local_telegram_feedback.consumed_handles(
 bot_digest text not null,handle_hash text not null,org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 source_id uuid not null references ambassadors_local_telegram.children(id) on delete cascade,refresh_id uuid not null unique references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
 chat_hash text not null,message_id text not null,binding_json jsonb not null,created_at timestamptz not null default clock_timestamp(),primary key(bot_digest,handle_hash)
);
create table if not exists ambassadors_local_telegram_feedback.dispositions(
 id uuid primary key default gen_random_uuid(),command_id uuid not null unique references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
 org_id text not null,customer_id text not null references public.customers(id) on delete cascade,actor_id text not null check(actor_id='manager_demo'),
 original_reason_code text,original_step text not null check(original_step in ('queued','preparing','reasoning','delivery','done')),
 original_version integer not null check(original_version>0),created_at timestamptz not null default clock_timestamp()
);
create or replace function ambassadors_local_telegram_feedback.freeze_request_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if row(new.origin,new.source_handle_hash,new.expires_at) is distinct from row(old.origin,old.source_handle_hash,old.expires_at) then raise exception 'CONFLICT';end if;
 return new;
end $$;
drop trigger if exists telegram_refresh_source_immutable on ambassadors_local_telegram_feedback.refreshes;
create trigger telegram_refresh_source_immutable before update on ambassadors_local_telegram_feedback.refreshes for each row execute function ambassadors_local_telegram_feedback.freeze_request_source();
create table if not exists ambassadors_local_telegram_feedback.callbacks(
  bot_digest text not null,callback_id text not null,update_id bigint not null,fingerprint text not null,
  customer_id text not null references public.customers(id) on delete cascade,
  source_id uuid not null references ambassadors_local_telegram.children(id) on delete cascade,
  refresh_id uuid references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
  result_json jsonb not null,created_at timestamptz not null default clock_timestamp(),
  primary key(bot_digest,callback_id),unique(bot_digest,update_id)
);
create or replace function ambassadors_local_telegram_feedback.immutable_callback() returns trigger language plpgsql set search_path=pg_catalog as $$ begin raise exception 'CONFLICT';end $$;
drop trigger if exists telegram_feedback_callback_immutable on ambassadors_local_telegram_feedback.callbacks;
create trigger telegram_feedback_callback_immutable before update on ambassadors_local_telegram_feedback.callbacks for each row execute function ambassadors_local_telegram_feedback.immutable_callback();
do $$ declare v_table text;begin
  foreach v_table in array array['interactions','refreshes','callbacks','consumed_handles','dispositions'] loop
    execute format('alter table ambassadors_local_telegram_feedback.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_telegram_feedback.%I from public,anon,authenticated',v_table);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram_feedback' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram_feedback.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
grant select,insert,update on ambassadors_local_telegram_feedback.interactions,ambassadors_local_telegram_feedback.refreshes to service_role;
grant select,insert on ambassadors_local_telegram_feedback.callbacks,ambassadors_local_telegram_feedback.consumed_handles,ambassadors_local_telegram_feedback.dispositions to service_role;
drop trigger if exists telegram_fresh_handle_immutable on ambassadors_local_telegram_feedback.consumed_handles;
create trigger telegram_fresh_handle_immutable before update on ambassadors_local_telegram_feedback.consumed_handles for each row execute function ambassadors_local_telegram_feedback.immutable_callback();
drop trigger if exists telegram_refresh_disposition_immutable on ambassadors_local_telegram_feedback.dispositions;
create trigger telegram_refresh_disposition_immutable before update on ambassadors_local_telegram_feedback.dispositions for each row execute function ambassadors_local_telegram_feedback.immutable_callback();
create or replace function ambassadors_local_telegram_feedback.disposition_dto(d ambassadors_local_telegram_feedback.dispositions)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',d.id,'commandId',d.command_id,'customerId',d.customer_id,'actorId',d.actor_id,
  'originalReasonCode',d.original_reason_code,'originalStep',d.original_step,'originalVersion',d.original_version,'createdAt',d.created_at);
$$;
create or replace function ambassadors_local_telegram_feedback.dto(r ambassadors_local_telegram_feedback.refreshes)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'sourceTaskId',r.source_task_id,'sourceProductId',r.source_product_id,'sourceReceiptId',r.source_id,
  'feedbackRevision',r.feedback_revision,'brainRevision',r.brain_revision,'origin',r.origin,'expiresAt',r.expires_at,
  'disposition',(select ambassadors_local_telegram_feedback.disposition_dto(d) from ambassadors_local_telegram_feedback.dispositions d where d.command_id=r.id),'state',r.state,'step',r.step,'version',r.version,'reasonCode',r.reason_code,
  'taskId',r.task_id,'taskVersion',r.task_version,'reasoningReceiptId',r.reasoning_receipt_id,'deliveryReceiptId',r.delivery_receipt_id,'createdAt',r.created_at,'updatedAt',r.updated_at);
$$;
create or replace function ambassadors_local_telegram_feedback.claim_dto(r ambassadors_local_telegram_feedback.refreshes,p_owner uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('command',ambassadors_local_telegram_feedback.dto(r),'owner',p_owner,'fence',r.fence,'leaseExpiresAt',r.lease_until,
  'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'botDigest',r.bot_digest,
  'taskKey','telegram-feedback-task-'||r.id,'reasoningKey','telegram-feedback-model-'||r.id,'deliveryKey','telegram-feedback-send-'||r.id,'checkpoint',r.checkpoint);
$$;
-- No caller supplied customer/product/value is authoritative. Shared-demo identity comes only from this accepted card.
create or replace function ambassadors_local_telegram_feedback.source(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_source record;begin
  if p_org is distinct from 'northline' or p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' or p_message_id is null then raise exception 'INVALID_INPUT';end if;
  select r.*,b.action_name,b.expected_feedback_revision,b.expires_at into v_source
    from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children r on r.id=b.child_id
    where b.handle_hash=p_handle_hash and r.org_id=p_org and r.chat_hash=p_chat_hash and r.message_id=p_message_id
      and r.status='accepted' and b.expires_at>clock_timestamp()
      and b.action_name in ('feedback_more_like_this','feedback_not_for_me','feedback_clear','show_updated_picks')
      and b.expected_feedback_revision=r.feedback_revision and r.brain_revision is not null
      and b.contact_id=r.contact_id and b.contact_revision=r.contact_revision and b.contact_purpose=r.contact_purpose;
  if not found then raise exception 'NOT_FOUND';end if;
  perform 1 from public.customers where org_id=p_org and id=v_source.customer_id and consented for update;
  if not found then raise exception 'CONSENT_REQUIRED';end if;
  if public.ambassadors_local_telegram_contact_resolve(p_org,v_source.customer_id,p_bot_digest,'proactive',v_source.contact_id,v_source.contact_revision) is null
    or not exists(select 1 from ambassadors_local_contacts.contacts where id=v_source.contact_id and purpose=v_source.contact_purpose
      and encode(public.digest(chat_id,'sha256'),'hex')=p_chat_hash) then raise exception 'CONSENT_REQUIRED';end if;
  return to_jsonb(v_source);
end $$;
create or replace function ambassadors_local_telegram_feedback.callback_fingerprint(p_org text,p_bot text,p_chat text,p_handle text,p_message text,p_callback text,p_update bigint)
returns text language plpgsql immutable security invoker set search_path=pg_catalog,public as $$ begin
  if p_callback is null or length(p_callback) not between 1 and 160 or p_update is null or p_update<0 then raise exception 'INVALID_INPUT';end if;
  return encode(public.digest(jsonb_build_array(p_org,p_bot,p_chat,p_handle,p_message,p_callback,p_update)::text,'sha256'),'hex');
end $$;
create or replace function public.ambassadors_local_telegram_feedback_apply(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_source jsonb;v_old ambassadors_local_telegram_feedback.callbacks%rowtype;v_link ambassadors_local_telegram_feedback.interactions%rowtype;
 v_fingerprint text;v_key text;v_value text;v_customer text;v_revision integer;v_brain bigint;v_memory uuid;v_before text;v_result jsonb;v_workspace jsonb;v_task public.agent_tasks%rowtype;
begin
  v_fingerprint:=ambassadors_local_telegram_feedback.callback_fingerprint(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id,p_callback_id,p_update_id);
  perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-callback:'||p_bot_digest||':'||p_callback_id,0));
  -- C10's command lock must precede the customer lock, including when called through this adapter.
  select r.customer_id into v_customer from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children r on r.id=b.child_id where b.handle_hash=p_handle_hash and r.org_id=p_org;
  v_key:='telegram-feedback-'||encode(public.digest(p_bot_digest||':'||p_callback_id,'sha256'),'hex');
  if v_customer is not null then perform pg_advisory_xact_lock(hashtextextended('recommendation-feedback:'||p_org||':'||v_customer||':'||v_key,0));end if;
  v_source:=ambassadors_local_telegram_feedback.source(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id);
  if v_source->>'action_name'='show_updated_picks' then raise exception 'INVALID_INPUT';end if;
  select * into v_old from ambassadors_local_telegram_feedback.callbacks where bot_digest=p_bot_digest and (callback_id=p_callback_id or update_id=p_update_id);
  if found then if v_old.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_old.result_json;end if;
  v_customer:=v_source->>'customer_id';
  insert into ambassadors_local_feedback.revisions(customer_id,org_id) values(v_customer,p_org) on conflict(customer_id) do nothing;
  select revision into v_revision from ambassadors_local_feedback.revisions where customer_id=v_customer and org_id=p_org for update;
  select brain_revision into v_brain from public.customer_agents where customer_id=v_customer and org_id=p_org and status='active' for update;
  if not found then raise exception 'CONFLICT';end if;
  select * into v_task from public.agent_tasks where id=(v_source->>'task_id')::uuid and org_id=p_org and customer_id=v_customer;
  if not found or v_task.state='canceled' then raise exception 'CONFLICT';end if;
  select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=v_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  if v_task.memory_consent_id is distinct from v_memory then raise exception 'CONFLICT';end if;
  select * into v_link from ambassadors_local_telegram_feedback.interactions where source_id=(v_source->>'id')::uuid for update;
  if found then
    if v_link.feedback_revision<>v_revision or v_link.brain_revision<>v_brain then raise exception 'CONFLICT';end if;
  elsif v_revision<>(v_source->>'feedback_revision')::integer or v_brain<>(v_source->>'brain_revision')::bigint
    or v_task.version<>(v_source->>'task_version')::integer or v_task.brain_revision<>v_brain then raise exception 'CONFLICT';end if;
  v_value:=case v_source->>'action_name' when 'feedback_more_like_this' then 'more_like_this' when 'feedback_not_for_me' then 'not_for_me' else 'clear' end;
  select value into v_before from ambassadors_local_feedback.votes where org_id=p_org and customer_id=v_customer and product_id=v_source->>'product_id';
  v_workspace:=public.ambassadors_local_recommendation_feedback_set(p_org,v_customer,v_source->>'product_id',v_value,v_revision,v_key);
  select brain_revision into v_brain from public.customer_agents where customer_id=v_customer and org_id=p_org;
  insert into ambassadors_local_telegram_feedback.interactions(source_id,org_id,customer_id,feedback_revision,brain_revision)
    values((v_source->>'id')::uuid,p_org,v_customer,(v_workspace->>'revision')::integer,v_brain)
    on conflict(source_id) do update set feedback_revision=excluded.feedback_revision,brain_revision=excluded.brain_revision,updated_at=clock_timestamp();
  v_result:=jsonb_build_object('customerId',v_customer,'productId',v_source->>'product_id','value',v_value,'revision',(v_workspace->>'revision')::integer,
    'changed',v_before is distinct from case when v_value='clear' then null else v_value end);
  insert into ambassadors_local_telegram_feedback.callbacks(bot_digest,callback_id,update_id,fingerprint,customer_id,source_id,result_json)
    values(p_bot_digest,p_callback_id,p_update_id,v_fingerprint,v_customer,(v_source->>'id')::uuid,v_result);
  return v_result;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_request(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_source jsonb;v_old ambassadors_local_telegram_feedback.callbacks%rowtype;r ambassadors_local_telegram_feedback.refreshes%rowtype;
 v_fingerprint text;v_revision integer;v_brain bigint;v_memory uuid;v_customer text;v_result jsonb;
begin
 v_fingerprint:=ambassadors_local_telegram_feedback.callback_fingerprint(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id,p_callback_id,p_update_id);
 perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-callback:'||p_bot_digest||':'||p_callback_id,0));
 v_source:=ambassadors_local_telegram_feedback.source(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id);
 if v_source->>'action_name'<>'show_updated_picks' then raise exception 'INVALID_INPUT';end if;
 select * into v_old from ambassadors_local_telegram_feedback.callbacks where bot_digest=p_bot_digest and (callback_id=p_callback_id or update_id=p_update_id);
 if found then if v_old.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_old.result_json;end if;
 v_customer:=v_source->>'customer_id';
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=v_customer and org_id=p_org),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where customer_id=v_customer and org_id=p_org and status='active' for update;
 if not found then raise exception 'CONFLICT';end if;
 select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=v_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 select * into r from ambassadors_local_telegram_feedback.refreshes where source_id=(v_source->>'id')::uuid and feedback_revision=v_revision and brain_revision=v_brain and origin='feedback_refresh';
 if not found then
 insert into ambassadors_local_telegram_feedback.refreshes(org_id,customer_id,source_id,source_task_id,source_product_id,feedback_revision,brain_revision,memory_consent_id,bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
 values(p_org,v_customer,(v_source->>'id')::uuid,(v_source->>'task_id')::uuid,v_source->>'product_id',v_revision,v_brain,v_memory,p_bot_digest,
   (v_source->>'contact_id')::uuid,(v_source->>'contact_revision')::integer,v_source->>'contact_purpose',
   least((v_source->>'expires_at')::timestamptz,clock_timestamp()+interval '15 minutes')) on conflict(source_id,feedback_revision,brain_revision) where origin='feedback_refresh' do nothing returning * into r;
 perform public.ambassadors_emit_event(p_org,null,'telegram_feedback_refresh_queued','customer','ok','recommendations.refresh',null,null,
   'The customer requested refreshed recommendation cards.',jsonb_build_object('customerId',v_customer,'commandId',r.id));
 end if;
 v_result:=ambassadors_local_telegram_feedback.dto(r);
 insert into ambassadors_local_telegram_feedback.callbacks(bot_digest,callback_id,update_id,fingerprint,customer_id,source_id,refresh_id,result_json)
 values(p_bot_digest,p_callback_id,p_update_id,v_fingerprint,v_customer,r.source_id,r.id,v_result);
 return v_result;
end $$;
create or replace function ambassadors_local_telegram_feedback.policy(r ambassadors_local_telegram_feedback.refreshes)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_brain bigint;v_memory uuid;v_revision integer;v_task public.agent_tasks%rowtype;begin
 if r.origin='fresh_request' and exists(select 1 from ambassadors_local_telegram_feedback.dispositions where command_id=r.id) then return 'REQUEST_RELEASED';end if;
 if r.expires_at is null or r.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;
 if not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=r.bot_digest) then return 'TRANSPORT_DISABLED';end if;
 if not exists(select 1 from public.customers where id=r.customer_id and org_id=r.org_id and consented) then return 'CONSENT_REQUIRED';end if;
 if public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,'proactive',r.contact_id,r.contact_revision) is null then return 'CONTACT_CHANGED';end if;
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=r.customer_id and org_id=r.org_id),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status='active';
 if v_brain is null or v_brain<>r.brain_revision or v_revision<>r.feedback_revision then return 'STALE_RECOMMENDATION';end if;
 select id into v_memory from public.agent_memory_consents where org_id=r.org_id and customer_id=r.customer_id and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 if r.memory_consent_id is distinct from v_memory then return 'STALE_RECOMMENDATION';end if;
 if r.task_id is not null then
   select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-task-'||r.id;
   if not found or v_task.state='canceled' or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id then return 'STALE_RECOMMENDATION';end if;
   if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and (v_task.version is distinct from r.task_version or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return 'STALE_RECOMMENDATION';end if;
 end if;
 return null;
end $$;
create or replace function ambassadors_local_telegram_feedback.ready_reasoning(r ambassadors_local_telegram_feedback.refreshes)
returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select rr.id from ambassadors_local_reasoning.receipts rr where rr.org_id=r.org_id and rr.customer_id=r.customer_id and rr.task_id=r.task_id
  and rr.task_version=r.task_version and rr.brain_revision=r.brain_revision and rr.idempotency_key='telegram-feedback-model-'||r.id
  and rr.status='ready' and rr.result_json is not null limit 1;
$$;
create or replace function ambassadors_local_telegram_feedback.delivery_proven(r ambassadors_local_telegram_feedback.refreshes)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
   and r.reasoning_receipt_id is not null and r.reasoning_receipt_id=ambassadors_local_telegram_feedback.ready_reasoning(r)
   and exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id
    and p.task_version=r.task_version and p.idempotency_key='telegram-feedback-send-'||r.id and p.message_id is not null
    and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
    and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id
        and c.task_id=r.task_id and c.task_version=r.task_version and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null
        and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
        and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision))),false);
$$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_ready uuid;v_parent uuid;v_reason text;begin
 if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 600 then raise exception 'INVALID_INPUT';end if;
 -- Reconcile old evidence before selecting new work. Late proof is historical truth even after policy changes.
 for r in select * from ambassadors_local_telegram_feedback.refreshes where (state='running' and lease_until<clock_timestamp()) or state='needs_attention'
   order by checked_at,created_at limit 20 for no key update skip locked loop
   if ambassadors_local_telegram_feedback.delivery_proven(r) then
     select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id;
     update ambassadors_local_telegram_feedback.refreshes set state='accepted',step='done',delivery_receipt_id=v_parent,reason_code=null,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif exists(select 1 from ambassadors_local_telegram_feedback.dispositions where command_id=r.id) then
     update ambassadors_local_telegram_feedback.refreshes set checked_at=clock_timestamp() where id=r.id;
   elsif r.state='running' then
     v_ready:=ambassadors_local_telegram_feedback.ready_reasoning(r);
     v_reason:=ambassadors_local_telegram_feedback.policy(r);
     if coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and v_ready is null) then
       update ambassadors_local_telegram_feedback.refreshes set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     elsif v_reason is not null then
       update ambassadors_local_telegram_feedback.refreshes set state='skipped',step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     else
       update ambassadors_local_telegram_feedback.refreshes set state='queued',owner=null,lease_until=null,reasoning_receipt_id=coalesce(v_ready,reasoning_receipt_id),
         checkpoint=case when v_ready is null then checkpoint else checkpoint||jsonb_build_object('reasoningReceiptId',v_ready) end,
         version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     end if;
   elsif r.reason_code='PROVIDER_OUTCOME_UNKNOWN' and not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false)
     and ambassadors_local_telegram_feedback.ready_reasoning(r) is not null and ambassadors_local_telegram_feedback.policy(r) is null then
     v_ready:=ambassadors_local_telegram_feedback.ready_reasoning(r);
     update ambassadors_local_telegram_feedback.refreshes set state='queued',step='reasoning',reason_code=null,reasoning_receipt_id=v_ready,checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',v_ready),
       version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   else update ambassadors_local_telegram_feedback.refreshes set checked_at=clock_timestamp() where id=r.id;end if;
 end loop;
 select * into r from ambassadors_local_telegram_feedback.refreshes where state='queued' and not exists(select 1 from ambassadors_local_telegram_feedback.dispositions d where d.command_id=refreshes.id) order by created_at,id limit 1 for no key update skip locked;
 if not found then return null;end if;
 update ambassadors_local_telegram_feedback.refreshes set state='running',step=case when step='queued' then 'preparing' else step end,
   owner=p_owner,fence=fence+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
end $$;
create or replace function ambassadors_local_telegram_feedback.owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_telegram_feedback.refreshes language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;begin
 select * into r from ambassadors_local_telegram_feedback.refreshes where id=p_id for no key update;
 if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until is null or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 return r;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_guard(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_reason text;begin
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);
 if r.origin='fresh_request' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if ambassadors_local_telegram_feedback.delivery_proven(r) then
   update ambassadors_local_telegram_feedback.refreshes set state='accepted',step='done',delivery_receipt_id=(select id from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id),
    reason_code=null,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
   return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
  end if;
 end if;
 perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
 v_reason:=ambassadors_local_telegram_feedback.policy(r);
 if v_reason is not null then
   update ambassadors_local_telegram_feedback.refreshes set state=case when coalesce((checkpoint->>'modelStarted')::boolean,false) or coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'needs_attention' else 'skipped' end,
     step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 else update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=r.id returning * into r;end if;
 return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_checkpoint jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_guard jsonb;v_data jsonb;v_task public.agent_tasks%rowtype;v_ready uuid;v_required jsonb;v_key text;begin
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' or (p_checkpoint-array['taskId','taskVersion','reasoningReceiptId','deliveryReceiptId','requiredProductIds','modelStarted','deliveryStarted'])<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 v_guard:=public.ambassadors_local_telegram_feedback_refresh_guard(p_id,p_owner,p_fence);
 if v_guard->'command'->>'state'<>'running' then return v_guard;end if;
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);v_data:=r.checkpoint||p_checkpoint;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'string' or (p_checkpoint->>v_key)!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'INVALID_INPUT';end if;
 end loop;
 if p_checkpoint ? 'requiredProductIds' and (jsonb_typeof(p_checkpoint->'requiredProductIds') is distinct from 'array' or v_data->>'deliveryStarted' is distinct from 'true') then raise exception 'INVALID_INPUT';end if;
 if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and p_checkpoint ? 'taskVersion' and (p_checkpoint->>'taskVersion')::integer is distinct from r.task_version then raise exception 'CONFLICT';end if;
 foreach v_key in array array['modelStarted','deliveryStarted'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'boolean' or (coalesce((r.checkpoint->>v_key)::boolean,false) and p_checkpoint->>v_key<>'true')) then raise exception 'INVALID_INPUT';end if;
 end loop;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId','requiredProductIds'] loop
   if r.checkpoint ? v_key and p_checkpoint ? v_key and r.checkpoint->v_key is distinct from p_checkpoint->v_key then raise exception 'CONFLICT';end if;
 end loop;
 if v_data ? 'taskId' then
   select * into v_task from public.agent_tasks where id=(v_data->>'taskId')::uuid and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-task-'||r.id;
   if not found or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.state='canceled' then raise exception 'CONFLICT';end if;
   if v_data ? 'taskVersion' and (v_data->>'taskVersion')::integer<>v_task.version then raise exception 'CONFLICT';end if;
   r.task_id:=v_task.id;r.task_version:=v_task.version;v_data:=v_data||jsonb_build_object('taskVersion',v_task.version);
 end if;
 if coalesce((v_data->>'modelStarted')::boolean,false) then
   if v_task.id is null or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready' then raise exception 'CONFLICT';end if;
 end if;
 v_ready:=ambassadors_local_telegram_feedback.ready_reasoning(r);
 if v_data ? 'reasoningReceiptId' and (v_data->>'reasoningReceiptId')::uuid is distinct from v_ready then raise exception 'CONFLICT';end if;
 if coalesce((v_data->>'deliveryStarted')::boolean,false) then
   if v_ready is null or not(v_data ? 'reasoningReceiptId') then raise exception 'CONFLICT';end if;
   select jsonb_agg(x.value->>'productId' order by x.n) into v_required from ambassadors_local_reasoning.receipts rr,
     lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=v_ready and x.n<=3;
   if jsonb_typeof(v_required) is distinct from 'array' or jsonb_array_length(v_required) not between 1 and 3 or v_data->'requiredProductIds' is distinct from v_required then raise exception 'CONFLICT';end if;
 end if;
 if v_data ? 'deliveryReceiptId' and not exists(select 1 from ambassadors_local_telegram.receipts where id=(v_data->>'deliveryReceiptId')::uuid and org_id=r.org_id and customer_id=r.customer_id
   and task_id=r.task_id and task_version=r.task_version and idempotency_key='telegram-feedback-send-'||r.id and contact_id=r.contact_id and contact_revision=r.contact_revision and contact_purpose=r.contact_purpose) then raise exception 'CONFLICT';end if;
 update ambassadors_local_telegram_feedback.refreshes set checkpoint=v_data,task_id=r.task_id,task_version=r.task_version,
   reasoning_receipt_id=case when v_data ? 'reasoningReceiptId' then (v_data->>'reasoningReceiptId')::uuid else null end,
   delivery_receipt_id=case when v_data ? 'deliveryReceiptId' then (v_data->>'deliveryReceiptId')::uuid else null end,
   step=case when coalesce((v_data->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((v_data->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end,
   version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_finish(p_id uuid,p_owner uuid,p_fence bigint,p_state text,p_reason text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_state text;v_parent uuid;v_reason text;v_policy text;v_prior_work boolean;v_task public.agent_tasks%rowtype;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR','REQUEST_RELEASED')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);v_state:=p_state;v_reason:=p_reason;
 if ambassadors_local_telegram_feedback.delivery_proven(r) then
   v_state:='accepted';select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id;
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif p_state='skipped' and p_reason='NO_RECOMMENDATIONS' then
   if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
   -- Canonical task mutations take the customer lock first; no task lock is needed here.
   perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
   v_policy:=ambassadors_local_telegram_feedback.policy(r);
   v_prior_work:=r.step in ('reasoning','delivery') or coalesce(r.reason_code='PROVIDER_OUTCOME_UNKNOWN',false)
     or (r.checkpoint ? 'modelStarted' and r.checkpoint->'modelStarted' is distinct from 'false'::jsonb)
     or (r.checkpoint ? 'deliveryStarted' and r.checkpoint->'deliveryStarted' is distinct from 'false'::jsonb)
     or r.reasoning_receipt_id is not null or r.delivery_receipt_id is not null
     or r.checkpoint ?| array['reasoningReceiptId','deliveryReceiptId','requiredProductIds']
     or exists(select 1 from ambassadors_local_reasoning.receipts q where q.org_id=r.org_id
       and (q.idempotency_key='telegram-feedback-model-'||r.id or (q.customer_id=r.customer_id and q.task_id=r.task_id)))
     or exists(select 1 from ambassadors_local_telegram.receipts q where q.org_id=r.org_id
       and (q.idempotency_key='telegram-feedback-send-'||r.id or (q.customer_id=r.customer_id and q.task_id=r.task_id)))
     or exists(select 1 from ambassadors_local_telegram.children c join ambassadors_local_telegram.receipts q on q.id=c.parent_id
       where c.org_id=r.org_id and ((c.customer_id=r.customer_id and c.task_id=r.task_id)
         or (q.org_id=r.org_id and q.idempotency_key='telegram-feedback-send-'||r.id)));
   if v_policy is not null then
     v_reason:=v_policy;v_state:=case when v_prior_work then 'needs_attention' else 'skipped' end;
   else
     if v_prior_work then raise exception 'CONFLICT';end if;
     select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id
       and idempotency_key='telegram-feedback-task-'||r.id;
     if not found or v_task.version is distinct from r.task_version or v_task.brain_revision is distinct from r.brain_revision
       or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.kind<>'prepare_recommendations'
       or r.checkpoint->>'taskId' is distinct from v_task.id::text or r.checkpoint->>'taskVersion' is distinct from v_task.version::text
       or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready'
       or jsonb_typeof(v_task.checkpoint_json#>'{proposals,proposals}') is distinct from 'array' then raise exception 'CONFLICT';end if;
     if jsonb_array_length(v_task.checkpoint_json#>'{proposals,proposals}')<>0 then raise exception 'CONFLICT';end if;
   end if;
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_telegram_feedback.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_telegram_feedback.refreshes set state=v_state,step='done',reason_code=case when v_state='accepted' then null else v_reason end,
   delivery_receipt_id=coalesce(v_parent,delivery_receipt_id),owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_telegram_feedback.dto(r);
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_list(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 select jsonb_build_object('customerId',p_customer,'commands',coalesce(jsonb_agg(ambassadors_local_telegram_feedback.dto(r) order by r.created_at desc,r.id),'[]'::jsonb)) into v_result
   from (select * from ambassadors_local_telegram_feedback.refreshes where org_id=p_org and customer_id=p_customer order by created_at desc,id limit 20) r;
 return v_result;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_fresh_resolve(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
  or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT';end if;
 select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
  'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'productId',r.product_id,
  'sourceComponentId',cb.source_component_id,'actionName',cb.action_name,'childReceiptId',r.id,'receiptId',r.parent_id,'expiresAt',cb.expires_at,'messageId',r.message_id) into result
 from ambassadors_local_telegram.product_callbacks cb join ambassadors_local_telegram.children r on r.id=cb.child_id
 join ambassadors_local_telegram.receipts parent on parent.id=r.parent_id and parent.org_id=r.org_id and parent.customer_id=r.customer_id
  and parent.task_id=r.task_id and parent.task_version=r.task_version and parent.chat_hash=r.chat_hash
  and parent.contact_id=r.contact_id and parent.contact_revision=r.contact_revision and parent.contact_purpose=r.contact_purpose
 join ambassadors_local_contacts.contacts contact on contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id
 join public.customers customer on customer.id=r.customer_id and customer.org_id=r.org_id
 where r.org_id=p_org and r.chat_hash=p_chat_hash and cb.handle_hash=p_handle_hash and cb.expires_at>clock_timestamp()
  and cb.action_name='request_fresh_recommendations' and cb.source_component_id='fresh-recommendations-0' and cb.expected_feedback_revision is null
  and cb.contact_id=r.contact_id and cb.contact_revision=r.contact_revision and cb.contact_purpose=r.contact_purpose
  and r.status='accepted' and coalesce(length(r.message_id),0)>0
  and contact.status='active' and contact.mode='customer_linked' and contact.verified_at is not null
  and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.purpose='transactional_and_proactive'
  and contact.bot_digest=p_bot_digest and contact.sender_id=contact.chat_id and contact.chat_id ~ '^[1-9][0-9]{0,15}$'
  and case when contact.chat_id ~ '^[1-9][0-9]{0,15}$' then contact.chat_id::numeric<=9007199254740991 else false end
  and encode(public.digest(contact.chat_id,'sha256'),'hex')=p_chat_hash;
 if result is null then raise exception 'NOT_FOUND';end if;return result;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_fresh_request(
 p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_old ambassadors_local_telegram_feedback.callbacks%rowtype;h ambassadors_local_telegram_feedback.consumed_handles%rowtype;
 r ambassadors_local_telegram_feedback.refreshes%rowtype;binding jsonb;fresh jsonb;v_fingerprint text;v_customer text;v_result jsonb;
 v_agent public.customer_agents%rowtype;v_revision integer;v_memory uuid;v_now timestamptz;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
  or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' or p_message_id is null or p_message_id !~ '^[1-9][0-9]{0,19}$'
  or p_callback_id is null or length(p_callback_id) not between 1 and 128 or p_update_id is null or p_update_id<0 or p_update_id>9007199254740991 then raise exception 'INVALID_INPUT';end if;
 v_fingerprint:=ambassadors_local_telegram_feedback.callback_fingerprint(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id,p_callback_id,p_update_id);
 perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-callback:'||p_bot_digest||':'||p_callback_id,0));
 perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-update:'||p_bot_digest||':'||p_update_id::text,0));
 select * into v_old from ambassadors_local_telegram_feedback.callbacks where bot_digest=p_bot_digest and (callback_id=p_callback_id or update_id=p_update_id);
 if found then if v_old.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_old.result_json;end if;
 perform pg_advisory_xact_lock(hashtextextended('telegram-fresh-handle:'||p_bot_digest||':'||p_handle_hash,0));
 select * into h from ambassadors_local_telegram_feedback.consumed_handles where bot_digest=p_bot_digest and handle_hash=p_handle_hash;
 if found then
  if h.org_id<>p_org or h.chat_hash<>p_chat_hash or h.message_id<>p_message_id then raise exception 'CONFLICT';end if;
  select * into r from ambassadors_local_telegram_feedback.refreshes where id=h.refresh_id and org_id=h.org_id and customer_id=h.customer_id
   and source_id=h.source_id and origin='fresh_request' and source_handle_hash=p_handle_hash and bot_digest=p_bot_digest;
  if not found then raise exception 'CONFLICT';end if;
  v_result:=jsonb_build_object('outcome','already_requested','customerId',h.customer_id,'childReceiptId',h.source_id,'command',ambassadors_local_telegram_feedback.dto(r));
 else
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  binding:=public.ambassadors_local_telegram_feedback_fresh_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  if binding->>'messageId' is distinct from p_message_id then raise exception 'CONFLICT';end if;v_customer:=binding->>'customerId';
  perform 1 from public.customers where org_id=p_org and id=v_customer for update;
  perform 1 from ambassadors_local_contacts.contacts where id=(binding->>'contactId')::uuid for share;
  select * into v_agent from public.customer_agents where org_id=p_org and customer_id=v_customer and status='active' for share;
  if not found then raise exception 'CONSENT_REQUIRED';end if;
  v_now:=clock_timestamp();
  fresh:=public.ambassadors_local_telegram_feedback_fresh_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  if fresh is distinct from binding then raise exception 'CONFLICT';end if;
  if not exists(select 1 from public.customers where org_id=p_org and id=v_customer and consented)
   or public.ambassadors_local_telegram_contact_resolve(p_org,v_customer,p_bot_digest,'proactive',(fresh->>'contactId')::uuid,(fresh->>'contactRevision')::integer) is null then raise exception 'CONSENT_REQUIRED';end if;
  if exists(select 1 from ambassadors_local_telegram_feedback.refreshes pending where pending.org_id=p_org and pending.customer_id=v_customer and pending.origin='fresh_request'
    and pending.state in ('queued','running','needs_attention') and not exists(select 1 from ambassadors_local_telegram_feedback.dispositions d where d.command_id=pending.id)) then
   v_result:=jsonb_build_object('outcome','request_in_progress','customerId',v_customer,'childReceiptId',(fresh->>'childReceiptId')::uuid,'command',null);
  else
   select coalesce((select revision from ambassadors_local_feedback.revisions where org_id=p_org and customer_id=v_customer),0) into v_revision;
   select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=v_customer and customer_agent_id=v_agent.id
    and purpose='recommendations' and revoked_at is null and expires_at>v_now order by created_at desc,id desc limit 1;
   insert into ambassadors_local_telegram_feedback.refreshes(org_id,customer_id,source_id,source_task_id,source_product_id,feedback_revision,brain_revision,memory_consent_id,
    bot_digest,contact_id,contact_revision,contact_purpose,expires_at,origin,source_handle_hash)
    values(p_org,v_customer,(fresh->>'childReceiptId')::uuid,(fresh->>'taskId')::uuid,fresh->>'productId',v_revision,v_agent.brain_revision,v_memory,
     p_bot_digest,(fresh->>'contactId')::uuid,(fresh->>'contactRevision')::integer,fresh->>'contactPurpose',least((fresh->>'expiresAt')::timestamptz,v_now+interval '15 minutes'),'fresh_request',p_handle_hash) returning * into r;
   insert into ambassadors_local_telegram_feedback.consumed_handles(bot_digest,handle_hash,org_id,customer_id,source_id,refresh_id,chat_hash,message_id,binding_json)
    values(p_bot_digest,p_handle_hash,p_org,v_customer,r.source_id,r.id,p_chat_hash,p_message_id,fresh);
   v_result:=jsonb_build_object('outcome','requested','customerId',v_customer,'childReceiptId',r.source_id,'command',ambassadors_local_telegram_feedback.dto(r));
   perform public.ambassadors_emit_event(p_org,null,'telegram_fresh_request_queued','customer','ok','recommendations.fresh_request',null,null,
    'The customer requested one fresh recommendation experience.',jsonb_build_object('customerId',v_customer,'commandId',r.id));
  end if;
 end if;
 insert into ambassadors_local_telegram_feedback.callbacks(bot_digest,callback_id,update_id,fingerprint,customer_id,source_id,refresh_id,result_json)
  values(p_bot_digest,p_callback_id,p_update_id,v_fingerprint,v_result->>'customerId',(v_result->>'childReceiptId')::uuid,(v_result->'command'->>'id')::uuid,v_result);
 return v_result;
exception when unique_violation then raise exception 'CONFLICT';
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_release(
 p_org text,p_actor text,p_customer text,p_id uuid,p_expected_version integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;d ambassadors_local_telegram_feedback.dispositions%rowtype;v_request jsonb;v_result jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or p_id is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 v_request:=jsonb_build_object('actorId',p_actor,'customerId',p_customer,'commandId',p_id,'expectedVersion',p_expected_version);
 v_result:=public.ambassadors_mutation_replay(p_org,'telegram_fresh_request_release',p_key,v_request);if v_result is not null then return v_result;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 select * into r from ambassadors_local_telegram_feedback.refreshes where id=p_id and org_id=p_org and customer_id=p_customer for no key update;
 if not found then raise exception 'NOT_FOUND';end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org for update;
 if r.origin<>'fresh_request' or r.state<>'needs_attention' or r.version<>p_expected_version
  or (r.lease_until is not null and r.lease_until>clock_timestamp()) or exists(select 1 from ambassadors_local_telegram_feedback.dispositions where command_id=r.id)
  or ambassadors_local_telegram_feedback.delivery_proven(r) then raise exception 'CONFLICT';end if;
 insert into ambassadors_local_telegram_feedback.dispositions(command_id,org_id,customer_id,actor_id,original_reason_code,original_step,original_version)
  values(r.id,p_org,p_customer,p_actor,r.reason_code,r.step,r.version) returning * into d;
 update ambassadors_local_telegram_feedback.refreshes set version=version+1,fence=fence+1,owner=null,lease_until=null,updated_at=clock_timestamp() where id=r.id returning * into r;
 v_result:=jsonb_build_object('command',ambassadors_local_telegram_feedback.dto(r),'disposition',ambassadors_local_telegram_feedback.disposition_dto(d));
 perform public.ambassadors_save_mutation(p_org,'telegram_fresh_request_release',p_key,v_request,v_result);
 perform public.ambassadors_emit_event(p_org,null,'telegram_fresh_request_released','manager','ok','recommendations.release',null,null,
  'A manager allowed another customer request without retrying the earlier uncertain work.',jsonb_build_object('customerId',p_customer,'commandId',r.id,'dispositionId',d.id));
 return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_telegram_feedback from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_telegram_feedback to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_telegram_feedback_%' loop
   execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-telegram-feedback.sql

-- BEGIN PORTED local-customer-replies.sql
create schema if not exists ambassadors_local_replies;
revoke all on schema ambassadors_local_replies from public,anon,authenticated;
grant usage on schema ambassadors_local_replies to service_role;
create table if not exists ambassadors_local_replies.replies(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  bot_digest text not null,chat_hash text not null,message_id text not null,reply_message_id text not null,
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null,
  text text not null check(length(text) between 1 and 4096),source_kind text not null check(source_kind in ('recommendation','product_card','order_confirmation','recovery_offer')),
  source_id uuid not null,reference_id text,status text not null default 'open' check(status in ('open','reviewed','resolved')),version integer not null default 1,
  received_at timestamptz not null default clock_timestamp(),review_notes text,reviewed_by text,reviewed_at timestamptz,updated_at timestamptz not null default clock_timestamp(),
  unique(bot_digest,chat_hash,message_id)
);
create table if not exists ambassadors_local_replies.intake_receipts(
  bot_digest text not null,update_id bigint not null,chat_hash text not null,message_id text not null,
  disposition text not null check(disposition in ('accepted','ignored')),reply_id uuid references ambassadors_local_replies.replies(id) on delete cascade,
  reason text,created_at timestamptz not null default clock_timestamp(),primary key(bot_digest,update_id),unique(bot_digest,chat_hash,message_id)
);
create table if not exists ambassadors_local_replies.audit(
  id uuid primary key default gen_random_uuid(),reply_id uuid not null references ambassadors_local_replies.replies(id) on delete cascade,
  actor_id text not null,action text not null,version integer not null,notes text,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_replies.review_receipts(
  reply_id uuid not null references ambassadors_local_replies.replies(id) on delete cascade,
  org_id text not null,actor_id text not null,idempotency_key text not null,fingerprint text not null,response_json jsonb not null,
  created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,idempotency_key)
);
alter table ambassadors_local_replies.review_receipts add column if not exists reply_id uuid references ambassadors_local_replies.replies(id) on delete cascade;
alter table ambassadors_local_replies.review_receipts alter column reply_id set not null;
do $$ declare v_table text;begin
  foreach v_table in array array['replies','intake_receipts','audit','review_receipts'] loop
    execute format('alter table ambassadors_local_replies.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_replies.%I from public,anon,authenticated',v_table);
    execute format('grant select,insert on ambassadors_local_replies.%I to service_role',v_table);
    if v_table='replies' then execute format('grant update on ambassadors_local_replies.%I to service_role',v_table);end if;
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_replies' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_replies.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_replies.freeze_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if (to_jsonb(new)-array['status','version','review_notes','reviewed_by','reviewed_at','updated_at']) is distinct from
    (to_jsonb(old)-array['status','version','review_notes','reviewed_by','reviewed_at','updated_at']) then raise exception 'IMMUTABLE_CUSTOMER_REPLY';end if;
  if old.status='resolved' or new.status not in ('reviewed','resolved') or new.version<>old.version+1
    or new.reviewed_by is distinct from 'operator_demo' or new.reviewed_at is null or new.review_notes is null or length(trim(new.review_notes)) not between 10 and 2000 then raise exception 'CONFLICT';end if;
  return new;
end $$;
drop trigger if exists customer_reply_source_immutable on ambassadors_local_replies.replies;
create trigger customer_reply_source_immutable before update on ambassadors_local_replies.replies for each row execute function ambassadors_local_replies.freeze_source();
drop trigger if exists customer_reply_audit_immutable on ambassadors_local_replies.audit;
create trigger customer_reply_audit_immutable before update or delete on ambassadors_local_replies.audit for each row execute function public.ambassadors_reject_event_mutation();
drop trigger if exists customer_reply_receipt_immutable on ambassadors_local_replies.intake_receipts;
create trigger customer_reply_receipt_immutable before update or delete on ambassadors_local_replies.intake_receipts for each row execute function public.ambassadors_reject_event_mutation();
drop trigger if exists customer_reply_review_receipt_immutable on ambassadors_local_replies.review_receipts;
create trigger customer_reply_review_receipt_immutable before update or delete on ambassadors_local_replies.review_receipts for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_replies.dto(p ambassadors_local_replies.replies) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'customerId',p.customer_id,'customerName',(select name from public.customers where id=p.customer_id and org_id=p.org_id),
    'text',p.text,'source',jsonb_build_object('kind',p.source_kind,'id',p.source_id,'referenceId',p.reference_id),
    'status',p.status,'version',p.version,'receivedAt',p.received_at,'reviewNotes',p.review_notes,'reviewedBy',p.reviewed_by,'reviewedAt',p.reviewed_at);
$$;
-- Outgoing support turns stay private and independent of incoming review state.
alter table ambassadors_local_replies.replies drop constraint if exists replies_source_kind_check;
alter table ambassadors_local_replies.replies drop constraint if exists customer_reply_source_kind_check;
alter table ambassadors_local_replies.replies add constraint customer_reply_source_kind_check check(source_kind in ('recommendation','product_card','order_confirmation','recovery_offer','operator_reply','merchant_order_confirmation','shipment_delay_update','merchant_shipment_delay_update'));
create table if not exists ambassadors_local_replies.responses(
  id uuid primary key default gen_random_uuid(),org_id text not null,reply_id uuid not null unique references ambassadors_local_replies.replies(id) on delete cascade,
  customer_id text not null references public.customers(id) on delete cascade,text text not null check(length(text) between 1 and 4096 and length(trim(text))>0),
  created_by text not null check(created_by='operator_demo'),source_version integer not null,
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null check(contact_purpose in ('transactional','transactional_and_proactive')),
  bot_digest text not null,chat_hash text not null,reply_message_id text not null,
  status text not null default 'queued' check(status in ('queued','running','accepted','failed','skipped','needs_attention')),
  reason_code text,lease_owner uuid,lease_until timestamptz,fence bigint not null default 0,attempt integer not null default 0,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),accepted_at timestamptz,recovery_checked_at timestamptz
);
create table if not exists ambassadors_local_replies.response_commands(
  org_id text not null,actor_id text not null,key text not null,fingerprint text not null,
  response_id uuid not null references ambassadors_local_replies.responses(id) on delete cascade,response_json jsonb not null,
  primary key(org_id,actor_id,key)
);
create table if not exists ambassadors_local_replies.response_reservations(
  response_id uuid primary key references ambassadors_local_replies.responses(id) on delete cascade,
  owner uuid not null,fence bigint not null,fingerprint text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_replies.response_evidence(
  id uuid primary key default gen_random_uuid(),response_id uuid not null references ambassadors_local_replies.response_reservations(response_id) on delete cascade,
  status text not null check(status in ('accepted','failed','unknown')),message_id text,error_code text,created_at timestamptz not null default clock_timestamp(),
  unique(response_id,status),check((status='accepted')=(message_id is not null)),check(message_id is null or message_id ~ '^[1-9][0-9]{0,19}$')
);
create table if not exists ambassadors_local_replies.response_audit(
  id uuid primary key default gen_random_uuid(),response_id uuid not null references ambassadors_local_replies.responses(id) on delete cascade,
  action text not null,reason_code text,owner uuid,fence bigint not null,created_at timestamptz not null default clock_timestamp()
);
-- Investigation is a human fact, separate from provider evidence and worker state.
create table if not exists ambassadors_local_replies.response_reviews(
  response_id uuid primary key references ambassadors_local_replies.responses(id) on delete cascade,
  version integer not null default 1 check(version=1),actor_id text not null check(actor_id='manager_demo'),
  notes text not null check(length(trim(notes)) between 10 and 2000),created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_replies.response_review_commands(
  org_id text not null,actor_id text not null,key text not null,fingerprint text not null,
  response_id uuid not null references ambassadors_local_replies.responses(id) on delete cascade,response_json jsonb not null,
  created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,key)
);
create index if not exists operator_reply_queue on ambassadors_local_replies.responses(status,created_at);
do $$ declare v_table text;begin
  foreach v_table in array array['responses','response_commands','response_reservations','response_evidence','response_audit','response_reviews','response_review_commands'] loop
    execute format('alter table ambassadors_local_replies.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_replies.%I from public,anon,authenticated',v_table);
    execute format('grant select,insert on ambassadors_local_replies.%I to service_role',v_table);
    if v_table='responses' then execute format('grant update on ambassadors_local_replies.%I to service_role',v_table);
    else
      execute format('drop trigger if exists operator_reply_immutable on ambassadors_local_replies.%I',v_table);
      execute format('create trigger operator_reply_immutable before update or delete on ambassadors_local_replies.%I for each row execute function public.ambassadors_reject_event_mutation()',v_table);
    end if;
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_replies' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_replies.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_replies.freeze_response() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if (to_jsonb(new)-array['status','reason_code','lease_owner','lease_until','fence','attempt','updated_at','accepted_at','recovery_checked_at']) is distinct from
    (to_jsonb(old)-array['status','reason_code','lease_owner','lease_until','fence','attempt','updated_at','accepted_at','recovery_checked_at']) then raise exception 'IMMUTABLE_OPERATOR_REPLY';end if;
  return new;
end $$;
drop trigger if exists operator_reply_source_immutable on ambassadors_local_replies.responses;
create trigger operator_reply_source_immutable before update on ambassadors_local_replies.responses for each row execute function ambassadors_local_replies.freeze_response();
create or replace function public.ambassadors_local_customer_reply_intake(p_bot_digest text,p_update_id bigint,p_chat_id text,p_sender_id text,p_message_id text,p_reply_message_id text,p_reply_from_bot boolean,p_private boolean,p_text text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_hash text;v_reason text;v_source jsonb;v_sources jsonb;v_extra jsonb;v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;
  v_receipt ambassadors_local_replies.intake_receipts%rowtype;v_reply ambassadors_local_replies.replies%rowtype;
begin
  -- Invalid envelopes are consumable but cannot retain raw text or acquire a customer identity.
  if p_bot_digest is null or p_bot_digest!~'^[a-f0-9]{64}$' or p_update_id is null or p_update_id<0
    or p_chat_id is null or p_chat_id!~'^-?[1-9][0-9]{0,19}$' or p_message_id is null or p_message_id!~'^[1-9][0-9]{0,19}$' then
    return jsonb_build_object('disposition','ignored','reason','INVALID_ENVELOPE');
  end if;
  v_hash:=encode(public.digest(p_chat_id,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('reply-update:'||p_bot_digest||':'||p_update_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('reply-message:'||p_bot_digest||':'||v_hash||':'||p_message_id,0));
  select * into v_receipt from ambassadors_local_replies.intake_receipts where bot_digest=p_bot_digest and (update_id=p_update_id or (chat_hash=v_hash and message_id=p_message_id)) order by created_at limit 1;
  if found then return jsonb_strip_nulls(jsonb_build_object('disposition','duplicate','replyId',v_receipt.reply_id,'reason',v_receipt.reason));end if;
  v_reason:=case when p_private is distinct from true or p_chat_id!~'^[1-9][0-9]{0,19}$' or p_sender_id is distinct from p_chat_id then 'PRIVATE_SENDER_REQUIRED'
    when p_reply_from_bot is distinct from true or p_reply_message_id is null or p_reply_message_id!~'^[1-9][0-9]{0,19}$' then 'BOT_REPLY_REQUIRED'
    when p_text is null or length(p_text) not between 1 and 4096 or length(trim(p_text))=0 then 'TEXT_REQUIRED'
    when p_text ~ '^/start([[:space:]@]|$)' then 'LINK_COMMAND' else null end;
  if v_reason is null then
    select coalesce(jsonb_agg(to_jsonb(source)),'[]'::jsonb) into v_sources from (
      -- A saved parent message_id is verified introduction acceptance, even if a later product card failed.
      select 'recommendation'::text as kind,r.id,r.task_id::text as reference_id,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_telegram.receipts r join ambassadors_local_contacts.contacts c on c.id=r.contact_id
        where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id and c.bot_digest=p_bot_digest
      union all
      select 'product_card',r.id,r.task_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_telegram.children r join ambassadors_local_contacts.contacts c on c.id=r.contact_id
        where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id and r.status='accepted' and c.bot_digest=p_bot_digest
      union all
      select 'order_confirmation',r.id,r.order_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_workflows.deliveries r where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id
          and r.workflow_id='purchase_confirmation' and r.status='accepted' and r.bot_digest=p_bot_digest
      union all
      select 'recovery_offer',r.id,r.offer_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_workflow_jobs.recovery_deliveries r where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id
          and r.status='accepted' and r.bot_digest=p_bot_digest
      union all
      select 'shipment_delay_update',r.id,r.case_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_workflow_jobs.delay_deliveries r where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id
          and r.status='accepted' and r.bot_digest=p_bot_digest
      union all
      select 'operator_reply',r.id,r.reply_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_replies.responses r join ambassadors_local_replies.response_evidence e on e.response_id=r.id and e.status='accepted'
        where r.org_id='northline' and r.chat_hash=v_hash and e.message_id=p_reply_message_id and r.bot_digest=p_bot_digest
    ) source;
    if to_regprocedure('public.ambassadors_local_merchant_order_reply_sources(text,text,text)') is not null then
      execute 'select public.ambassadors_local_merchant_order_reply_sources($1,$2,$3)' into v_extra using p_bot_digest,v_hash,p_reply_message_id;
      v_sources:=v_sources||coalesce(v_extra,'[]'::jsonb);
    end if;
    if jsonb_array_length(v_sources)<>1 then v_reason:=case when jsonb_array_length(v_sources)=0 then 'SOURCE_NOT_FOUND' else 'AMBIGUOUS_SOURCE' end;
    else
      v_source:=v_sources->0;
      select * into v_contact from ambassadors_local_contacts.contacts where id=(v_source->>'contact_id')::uuid and org_id='northline' for share;
      select * into v_customer from public.customers where id=v_source->>'customer_id' and org_id='northline' for share;
      if v_contact.id is null or v_customer.id is null or not v_customer.consented or v_contact.status<>'active'
        or v_contact.customer_id is distinct from v_customer.id or v_contact.bot_digest is distinct from p_bot_digest
        or encode(public.digest(v_contact.chat_id,'sha256'),'hex') is distinct from v_hash
        or v_contact.revision is distinct from (v_source->>'contact_revision')::integer or v_contact.purpose is distinct from v_source->>'contact_purpose'
        or (v_contact.mode='customer_linked' and (v_contact.verified_at is null or v_contact.sender_id is distinct from p_sender_id)) then v_reason:='CONTACT_NOT_CURRENT';end if;
    end if;
  end if;
  if v_reason is not null then
    insert into ambassadors_local_replies.intake_receipts(bot_digest,update_id,chat_hash,message_id,disposition,reason) values(p_bot_digest,p_update_id,v_hash,p_message_id,'ignored',v_reason);
    return jsonb_build_object('disposition','ignored','reason',v_reason);
  end if;
  insert into ambassadors_local_replies.replies(org_id,customer_id,bot_digest,chat_hash,message_id,reply_message_id,contact_id,contact_revision,contact_purpose,text,source_kind,source_id,reference_id)
    values('northline',v_customer.id,p_bot_digest,v_hash,p_message_id,p_reply_message_id,v_contact.id,v_contact.revision,v_contact.purpose,p_text,v_source->>'kind',(v_source->>'id')::uuid,v_source->>'reference_id') returning * into v_reply;
  insert into ambassadors_local_replies.intake_receipts(bot_digest,update_id,chat_hash,message_id,disposition,reply_id) values(p_bot_digest,p_update_id,v_hash,p_message_id,'accepted',v_reply.id);
  insert into ambassadors_local_replies.audit(reply_id,actor_id,action,version) values(v_reply.id,v_customer.id,'received',1);
  perform public.ambassadors_emit_event('northline',null,'customer_reply_received','customer','ok','customer_reply.intake',null,null,
    'A reply to a recorded Telegram message entered the operator inbox.',jsonb_build_object('replyId',v_reply.id,'customerId',v_customer.id,'sourceKind',v_reply.source_kind,'sourceId',v_reply.source_id));
  return jsonb_build_object('disposition','accepted','replyId',v_reply.id);
end $$;
create or replace function public.ambassadors_local_customer_replies_list(p_org text,p_actor text,p_customer text default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  return jsonb_build_object('replies',coalesce((select jsonb_agg(ambassadors_local_replies.dto(r) order by r.received_at desc,r.id) from ambassadors_local_replies.replies r
    where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer)),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_customer_reply_review(p_org text,p_actor text,p_reply uuid,p_status text,p_notes text,p_expected_version integer,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reply ambassadors_local_replies.replies%rowtype;v_request jsonb;v_result jsonb;v_fingerprint text;v_saved_fingerprint text;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_reply is null or p_status is null or p_status not in ('reviewed','resolved') or p_notes is null or length(trim(p_notes)) not between 10 and 2000
    or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('actor',p_actor,'replyId',p_reply,'status',p_status,'notes',p_notes,'expectedVersion',p_expected_version);
  v_fingerprint:=encode(public.digest(v_request::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('customer-reply-review:'||p_org||':'||p_actor||':'||p_key,0));
  select fingerprint,response_json into v_saved_fingerprint,v_result from ambassadors_local_replies.review_receipts where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
  if found then if v_saved_fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
  select * into v_reply from ambassadors_local_replies.replies where id=p_reply and org_id=p_org for update;if not found then raise exception 'NOT_FOUND';end if;
  if v_reply.version<>p_expected_version or v_reply.status='resolved' then raise exception 'CONFLICT';end if;
  update ambassadors_local_replies.replies set status=p_status,version=version+1,review_notes=trim(p_notes),reviewed_by=p_actor,reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=p_reply returning * into v_reply;
  insert into ambassadors_local_replies.audit(reply_id,actor_id,action,version,notes) values(p_reply,p_actor,p_status,v_reply.version,trim(p_notes));
  perform public.ambassadors_emit_event(p_org,null,'customer_reply_'||p_status,'operator','ok','customer_reply.review',null,null,
    'An operator recorded a customer-reply review.',jsonb_build_object('replyId',p_reply,'customerId',v_reply.customer_id,'version',v_reply.version));
  v_result:=ambassadors_local_replies.dto(v_reply);
  insert into ambassadors_local_replies.review_receipts(reply_id,org_id,actor_id,idempotency_key,fingerprint,response_json) values(p_reply,p_org,p_actor,p_key,v_fingerprint,v_result);
  return v_result;
end $$;
create or replace function ambassadors_local_replies.response_dto(p ambassadors_local_replies.responses) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'replyId',p.reply_id,'customerId',p.customer_id,'text',p.text,'status',p.status,'createdBy',p.created_by,
    'createdAt',p.created_at,'updatedAt',p.updated_at,'acceptedAt',p.accepted_at,'reasonCode',p.reason_code);
$$;
create or replace function ambassadors_local_replies.response_context(p ambassadors_local_replies.responses) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('response',ambassadors_local_replies.response_dto(p),'owner',p.lease_owner,'fence',p.fence,
    'contactId',p.contact_id,'contactRevision',p.contact_revision,'contactPurpose',p.contact_purpose,'botDigest',p.bot_digest,
    'chatId',(select chat_id from ambassadors_local_contacts.contacts where id=p.contact_id),'replyMessageId',p.reply_message_id);
$$;
create or replace function ambassadors_local_replies.reply_send_policy(p ambassadors_local_replies.replies,p_bot_digest text) returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;v_preference text;v_config ambassadors_local_workflow_jobs.config%rowtype;begin
  if p.id is null or p.org_id<>'northline' then return 'SOURCE_UNAVAILABLE';end if;
  select * into v_config from ambassadors_local_workflow_jobs.config where id for share;
  if not coalesce(v_config.enabled,false) then return 'TRANSPORT_DISABLED';end if;
  if p_bot_digest is distinct from p.bot_digest or v_config.bot_digest is distinct from p.bot_digest then return 'CONTACT_CHANGED';end if;
  select * into v_contact from ambassadors_local_contacts.contacts where id=p.contact_id and org_id=p.org_id for share;
  select * into v_customer from public.customers where id=p.customer_id and org_id=p.org_id for share;
  if v_customer.id is null then return 'SOURCE_UNAVAILABLE';end if;
  if not v_customer.consented then return 'CONSENT_WITHDRAWN';end if;
  select message_preference into v_preference from ambassadors_local_context.profiles where customer_id=p.customer_id and org_id=p.org_id for share;
  if coalesce(v_preference,'proactive')='none' then return 'MESSAGING_DISABLED';end if;
  if v_contact.id is null or v_contact.status<>'active' or v_contact.customer_id is distinct from p.customer_id
    or v_contact.revision is distinct from p.contact_revision or v_contact.purpose is distinct from p.contact_purpose
    or v_contact.bot_digest is distinct from p.bot_digest or encode(public.digest(v_contact.chat_id,'sha256'),'hex') is distinct from p.chat_hash
    or v_contact.chat_id!~'^[1-9][0-9]{0,19}$'
    or (v_contact.mode='customer_linked' and (v_contact.verified_at is null or v_contact.sender_id is distinct from v_contact.chat_id)) then return 'CONTACT_CHANGED';end if;
  return null;
end $$;
create or replace function ambassadors_local_replies.response_policy(p ambassadors_local_replies.responses) returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reply ambassadors_local_replies.replies%rowtype;begin
  select * into v_reply from ambassadors_local_replies.replies where id=p.reply_id;
  if not found or row(p.org_id,p.customer_id,p.contact_id,p.contact_revision,p.contact_purpose,p.bot_digest,p.chat_hash,p.reply_message_id)
    is distinct from row(v_reply.org_id,v_reply.customer_id,v_reply.contact_id,v_reply.contact_revision,v_reply.contact_purpose,v_reply.bot_digest,v_reply.chat_hash,v_reply.message_id) then return 'SOURCE_UNAVAILABLE';end if;
  return ambassadors_local_replies.reply_send_policy(v_reply,p.bot_digest);
end $$;
create or replace function ambassadors_local_replies.response_event(p ambassadors_local_replies.responses,p_action text) returns void language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  insert into ambassadors_local_replies.response_audit(response_id,action,reason_code,owner,fence) values(p.id,p_action,p.reason_code,p.lease_owner,p.fence);
  perform public.ambassadors_emit_event(p.org_id,null,'operator_reply_'||p_action,case when p_action='queued' then 'operator' else 'brand_agent' end,
    case when p.status in ('failed','skipped','needs_attention') then 'blocked' else 'ok' end,'customer_reply.response',null,null,
    'An operator-authored Telegram response changed delivery state.',jsonb_build_object('responseId',p.id,'replyId',p.reply_id,'customerId',p.customer_id,'status',p.status,'reasonCode',p.reason_code));
end $$;
create or replace function public.ambassadors_local_customer_reply_response_get(p_org text,p_actor text,p_reply uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  -- One read snapshot; known provider evidence overrides only this public projection.
  -- response_dto/response_context continue to describe actual worker state.
  select jsonb_build_object('replyId',q.id,'replyVersion',q.version,'customerId',q.customer_id,
    'canRespond',permission.send_reason is null,'blockedReason',permission.send_reason,
    'response',case when r.id is null then null else ambassadors_local_replies.response_dto(r)||case when e.id is null then '{}'::jsonb else
      jsonb_build_object('status',e.status,'acceptedAt',case when e.status='accepted' then e.created_at else null end,
        'reasonCode',case when e.status='accepted' then null else e.error_code end,'updatedAt',greatest(r.updated_at,e.created_at)) end end,
    'review',jsonb_build_object('version',coalesce(v.version,0),'status',case when v.response_id is null then 'unreviewed' else 'acknowledged' end,
      'notes',v.notes,'reviewedBy',v.actor_id,'reviewedAt',v.created_at,'canAcknowledge',permission.review_reason is null,'blockedReason',permission.review_reason)) into v_result
  from ambassadors_local_replies.replies q
  left join ambassadors_local_replies.responses r on r.reply_id=q.id and r.org_id=q.org_id and r.customer_id=q.customer_id
  left join lateral(select ev.* from ambassadors_local_replies.response_evidence ev where ev.response_id=r.id and ev.status in ('accepted','failed')
    order by case ev.status when 'accepted' then 0 else 1 end limit 1) e on true
  left join ambassadors_local_replies.response_reviews v on v.response_id=r.id
  cross join lateral(select
    case when p_actor<>'operator_demo' then 'OPERATOR_REQUIRED' when r.id is not null then 'RESPONSE_EXISTS' else ambassadors_local_replies.reply_send_policy(q,q.bot_digest) end send_reason,
    case when p_actor<>'manager_demo' then 'MANAGER_REQUIRED' when e.id is not null or r.status in ('accepted','failed') then 'OUTCOME_KNOWN'
      when v.response_id is not null then 'ALREADY_ACKNOWLEDGED'
      when r.status='needs_attention' and exists(select 1 from ambassadors_local_replies.response_reservations rs where rs.response_id=r.id) then null else 'NOT_UNCERTAIN' end review_reason) permission
  where q.id=p_reply and q.org_id=p_org;
  if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_customer_reply_response_review(p_org text,p_actor text,p_reply uuid,p_expected_review_version integer,p_notes text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_id uuid;v_fingerprint text;v_saved text;v_result jsonb;v_notes text:=trim(p_notes);begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_reply is null or p_expected_review_version is null or p_expected_review_version<0 or v_notes is null or length(v_notes) not between 10 and 2000
    or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  v_fingerprint:=encode(public.digest(jsonb_build_object('replyId',p_reply,'expectedReviewVersion',p_expected_review_version,'notes',v_notes)::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-review-command:'||p_org||':'||p_actor||':'||p_key,0));
  select fingerprint,response_json into v_saved,v_result from ambassadors_local_replies.response_review_commands where org_id=p_org and actor_id=p_actor and key=p_key;
  if found then if v_saved<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
  select r.id into v_id from ambassadors_local_replies.responses r join ambassadors_local_replies.replies q on q.id=r.reply_id and q.org_id=r.org_id and q.customer_id=r.customer_id
    where r.reply_id=p_reply and r.org_id=p_org;
  if not found then raise exception 'NOT_FOUND';end if;
  -- This is the settlement lock, acquired before the row lock. No delivery or lease is changed.
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-evidence:'||v_id::text,0));
  select * into v_response from ambassadors_local_replies.responses where id=v_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if p_expected_review_version<>0 or v_response.status<>'needs_attention'
    or not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=v_id)
    or exists(select 1 from ambassadors_local_replies.response_evidence where response_id=v_id and status in ('accepted','failed'))
    or exists(select 1 from ambassadors_local_replies.response_reviews where response_id=v_id) then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_replies.response_reviews(response_id,actor_id,notes) values(v_id,p_actor,v_notes);
  insert into ambassadors_local_replies.response_audit(response_id,action,reason_code,owner,fence) values(v_id,'investigation_acknowledged',v_response.reason_code,null,v_response.fence);
  perform public.ambassadors_emit_event(p_org,null,'operator_reply_investigation_acknowledged','manager','ok','customer_reply.response.review',null,null,
    'A Manager acknowledged investigation of an uncertain send.',jsonb_build_object('responseId',v_id,'replyId',p_reply,'customerId',v_response.customer_id,'reviewVersion',1));
  v_result:=public.ambassadors_local_customer_reply_response_get(p_org,p_actor,p_reply);
  insert into ambassadors_local_replies.response_review_commands(org_id,actor_id,key,fingerprint,response_id,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_id,v_result);
  return v_result;
end $$;
create or replace function public.ambassadors_local_customer_reply_response_enqueue(p_org text,p_actor text,p_reply uuid,p_expected_version integer,p_text text,p_key text,p_bot_digest text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reply ambassadors_local_replies.replies%rowtype;v_response ambassadors_local_replies.responses%rowtype;v_request jsonb;v_fingerprint text;v_saved text;v_result jsonb;v_reason text;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_reply is null or p_expected_version is null or p_expected_version<1 or p_text is null or length(p_text) not between 1 and 4096 or length(trim(p_text))=0
    or p_key is null or length(p_key) not between 8 and 160 or p_bot_digest is null or p_bot_digest!~'^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('replyId',p_reply,'expectedReplyVersion',p_expected_version,'text',p_text,'botDigest',p_bot_digest);
  v_fingerprint:=encode(public.digest(v_request::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-command:'||p_org||':'||p_actor||':'||p_key,0));
  select fingerprint,response_json into v_saved,v_result from ambassadors_local_replies.response_commands where org_id=p_org and actor_id=p_actor and key=p_key;
  if found then if v_saved<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
  select * into v_reply from ambassadors_local_replies.replies where id=p_reply and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if v_reply.version<>p_expected_version or exists(select 1 from ambassadors_local_replies.responses where reply_id=p_reply) then raise exception 'CONFLICT';end if;
  v_reason:=ambassadors_local_replies.reply_send_policy(v_reply,p_bot_digest);
  if v_reason='TRANSPORT_DISABLED' then raise exception 'NOT_CONFIGURED';elsif v_reason is not null then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_replies.responses(org_id,reply_id,customer_id,text,created_by,source_version,contact_id,contact_revision,contact_purpose,bot_digest,chat_hash,reply_message_id)
    values(p_org,p_reply,v_reply.customer_id,p_text,p_actor,v_reply.version,v_reply.contact_id,v_reply.contact_revision,v_reply.contact_purpose,v_reply.bot_digest,v_reply.chat_hash,v_reply.message_id) returning * into v_response;
  v_result:=ambassadors_local_replies.response_dto(v_response);
  insert into ambassadors_local_replies.response_commands(org_id,actor_id,key,fingerprint,response_id,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_response.id,v_result);
  perform ambassadors_local_replies.response_event(v_response,'queued');return v_result;
end $$;
create or replace function public.ambassadors_local_customer_reply_response_claim(p_owner uuid,p_lease_seconds integer default 120) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_evidence ambassadors_local_replies.response_evidence%rowtype;v_reserved boolean;v_status text;v_reason text;begin
  if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 180 then raise exception 'INVALID_INPUT';end if;
  if not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then return null;end if;
  for v_response in select * from ambassadors_local_replies.responses where (status='running' and lease_until<=clock_timestamp()) or status='needs_attention'
    order by case when status='running' then 0 else 1 end,coalesce(recovery_checked_at,created_at),id for update skip locked limit 25 loop
    select * into v_evidence from ambassadors_local_replies.response_evidence where response_id=v_response.id order by case status when 'accepted' then 0 when 'failed' then 1 else 2 end limit 1;
    v_reserved:=exists(select 1 from ambassadors_local_replies.response_reservations where response_id=v_response.id);
    v_status:=case when v_evidence.status='accepted' then 'accepted' when v_evidence.status='failed' then 'failed' when v_reserved then 'needs_attention' else 'queued' end;
    v_reason:=case when v_evidence.status='accepted' then null when v_evidence.status='failed' then v_evidence.error_code when v_reserved then coalesce(v_evidence.error_code,'LEASE_EXPIRED_AFTER_RESERVATION') else 'LEASE_EXPIRED_BEFORE_SEND' end;
    if v_response.status='needs_attention' and v_status='needs_attention' then
      update ambassadors_local_replies.responses set recovery_checked_at=clock_timestamp() where id=v_response.id;continue;
    end if;
    update ambassadors_local_replies.responses set status=v_status,reason_code=v_reason,lease_owner=null,lease_until=null,fence=fence+1,
      accepted_at=case when v_status='accepted' then v_evidence.created_at else accepted_at end,updated_at=clock_timestamp(),recovery_checked_at=clock_timestamp() where id=v_response.id returning * into v_response;
    perform ambassadors_local_replies.response_event(v_response,'recovered');
  end loop;
  select * into v_response from ambassadors_local_replies.responses where status='queued' order by created_at,id for update skip locked limit 1;
  if not found then return null;end if;
  update ambassadors_local_replies.responses set status='running',lease_owner=p_owner,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
    fence=fence+1,attempt=attempt+1,updated_at=clock_timestamp(),reason_code=null where id=v_response.id returning * into v_response;
  perform ambassadors_local_replies.response_event(v_response,'claimed');return ambassadors_local_replies.response_context(v_response);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_guard(p_id uuid,p_owner uuid,p_fence bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_reason text;begin
  select * into v_response from ambassadors_local_replies.responses where id=p_id for update;
  if not found or p_owner is null or p_fence is null or v_response.lease_owner is distinct from p_owner or v_response.fence<>p_fence or v_response.lease_until is null or v_response.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
  if v_response.status<>'running' then return ambassadors_local_replies.response_context(v_response);end if;
  v_reason:=ambassadors_local_replies.response_policy(v_response);
  if v_reason is not null then
    update ambassadors_local_replies.responses set status=case when exists(select 1 from ambassadors_local_replies.response_reservations where response_id=p_id) then 'needs_attention' else 'skipped' end,
      reason_code=v_reason,updated_at=clock_timestamp() where id=p_id returning * into v_response;
    perform ambassadors_local_replies.response_event(v_response,'policy_blocked');
  end if;
  return ambassadors_local_replies.response_context(v_response);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_reserve(p_id uuid,p_owner uuid,p_fence bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_context jsonb;v_response ambassadors_local_replies.responses%rowtype;v_new boolean:=false;begin
  v_context:=public.ambassadors_local_customer_reply_response_guard(p_id,p_owner,p_fence);
  select * into v_response from ambassadors_local_replies.responses where id=p_id for update;
  if v_response.status='running' and not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=p_id) then
    insert into ambassadors_local_replies.response_reservations(response_id,owner,fence,fingerprint)
      values(p_id,p_owner,p_fence,encode(public.digest(jsonb_build_object('id',v_response.id,'replyId',v_response.reply_id,'customerId',v_response.customer_id,'text',v_response.text,
        'contactId',v_response.contact_id,'contactRevision',v_response.contact_revision,'contactPurpose',v_response.contact_purpose,'botDigest',v_response.bot_digest,'chatHash',v_response.chat_hash,'replyMessageId',v_response.reply_message_id)::text,'sha256'),'hex'));
    v_new:=true;perform ambassadors_local_replies.response_event(v_response,'reserved');
  end if;
  return ambassadors_local_replies.response_context(v_response)||jsonb_build_object('newlyReserved',v_new);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_settle(p_id uuid,p_owner uuid,p_fence bigint,p_status text,p_message_id text,p_error_code text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reservation ambassadors_local_replies.response_reservations%rowtype;v_existing ambassadors_local_replies.response_evidence%rowtype;v_evidence ambassadors_local_replies.response_evidence%rowtype;begin
  if p_id is null or p_owner is null or p_fence is null or p_status is null or p_status not in ('accepted','failed','unknown') then raise exception 'INVALID_INPUT';end if;
  if (p_status='accepted' and (p_message_id is null or p_message_id!~'^[1-9][0-9]{0,19}$' or p_error_code is not null))
    or (p_status<>'accepted' and (p_message_id is not null or p_error_code is null or p_error_code not in ('CONTACT_CHANGED','CONSENT_WITHDRAWN','MESSAGING_DISABLED','TRANSPORT_DISABLED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN'))) then raise exception 'INVALID_INPUT';end if;
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-evidence:'||p_id::text,0));
  select * into v_reservation from ambassadors_local_replies.response_reservations where response_id=p_id;
  if not found or v_reservation.owner<>p_owner or v_reservation.fence<>p_fence then raise exception 'CONFLICT';end if;
  select * into v_existing from ambassadors_local_replies.response_evidence where response_id=p_id order by case status when 'accepted' then 0 when 'failed' then 1 else 2 end limit 1;
  if found and v_existing.status in ('accepted','failed') and v_existing.status<>p_status then raise exception 'CONFLICT';end if;
  select * into v_evidence from ambassadors_local_replies.response_evidence where response_id=p_id and status=p_status;
  if found then
    if v_evidence.message_id is distinct from p_message_id or v_evidence.error_code is distinct from p_error_code then raise exception 'CONFLICT';end if;
  else
    insert into ambassadors_local_replies.response_evidence(response_id,status,message_id,error_code) values(p_id,p_status,p_message_id,p_error_code) returning * into v_evidence;
  end if;
  -- Append exact original-reservation evidence only. This never grants or advances a lease.
  return jsonb_build_object('status',v_evidence.status,'messageId',v_evidence.message_id);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_finish(p_id uuid,p_owner uuid,p_fence bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_evidence ambassadors_local_replies.response_evidence%rowtype;begin
  select * into v_response from ambassadors_local_replies.responses where id=p_id for update;
  if not found or p_owner is null or p_fence is null or v_response.lease_owner is distinct from p_owner or v_response.fence<>p_fence
    or v_response.lease_until is null or v_response.lease_until<=clock_timestamp() or v_response.status not in ('running','needs_attention') then raise exception 'CONFLICT';end if;
  if not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=p_id) then raise exception 'CONFLICT';end if;
  select * into v_evidence from ambassadors_local_replies.response_evidence where response_id=p_id order by case status when 'accepted' then 0 when 'failed' then 1 else 2 end limit 1;
  update ambassadors_local_replies.responses set status=case when v_evidence.status='accepted' then 'accepted' when v_evidence.status='failed' then 'failed' else 'needs_attention' end,
    reason_code=case when v_evidence.status='accepted' then null else coalesce(v_evidence.error_code,'PROVIDER_OUTCOME_UNKNOWN') end,
    accepted_at=case when v_evidence.status='accepted' then v_evidence.created_at else null end,lease_owner=null,lease_until=null,updated_at=clock_timestamp() where id=p_id returning * into v_response;
  perform ambassadors_local_replies.response_event(v_response,'completed');return ambassadors_local_replies.response_dto(v_response);
end $$;
revoke all on all functions in schema ambassadors_local_replies from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_replies to service_role;
do $$ declare f record;begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_customer_repl%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-customer-replies.sql

-- BEGIN PORTED local-reply-context.sql
create schema if not exists ambassadors_local_reply_context;
revoke all on schema ambassadors_local_reply_context from public,anon,authenticated;
grant usage on schema ambassadors_local_reply_context to service_role;
create table if not exists ambassadors_local_reply_context.receipts(
 id uuid primary key default gen_random_uuid(),org_id text not null,
 reply_id uuid not null unique references ambassadors_local_replies.replies(id) on delete cascade,
 customer_id text not null references public.customers(id) on delete cascade,
 actor_id text not null check(actor_id='operator_demo'),idempotency_key text not null,fingerprint text not null,
 reply_version integer not null check(reply_version>0),previous_context_revision integer not null check(previous_context_revision>=0),
 context_revision integer not null check(context_revision=previous_context_revision+1),
 applied_fields text[] not null check(cardinality(applied_fields)>0 and applied_fields <@ array['preferredStyles','preferredColors','size','budgetCents','notes']::text[]),
 previous_values jsonb not null,patch jsonb not null,applied_at timestamptz not null default clock_timestamp(),unique(org_id,actor_id,idempotency_key)
);
alter table ambassadors_local_reply_context.receipts enable row level security;
revoke all on ambassadors_local_reply_context.receipts from public,anon,authenticated;
grant select,insert on ambassadors_local_reply_context.receipts to service_role;
do $$ begin
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_reply_context' and tablename='receipts' and policyname='service_only') then
  create policy service_only on ambassadors_local_reply_context.receipts for all to service_role using(true) with check(true);
 end if;
end $$;
create or replace function ambassadors_local_reply_context.immutable_receipt() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if tg_op='DELETE' and pg_trigger_depth()>1 and (not exists(select 1 from ambassadors_local_replies.replies where id=old.reply_id)
  or not exists(select 1 from public.customers where id=old.customer_id)) then return old;end if;
 raise exception 'CONFLICT';
end $$;
drop trigger if exists reply_context_immutable on ambassadors_local_reply_context.receipts;
create trigger reply_context_immutable before update or delete on ambassadors_local_reply_context.receipts for each row execute function ambassadors_local_reply_context.immutable_receipt();
create or replace function ambassadors_local_reply_context.dto(r ambassadors_local_reply_context.receipts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'replyId',r.reply_id,'replyVersion',r.reply_version,'customerId',r.customer_id,
  'previousContextRevision',r.previous_context_revision,'contextRevision',r.context_revision,'appliedFields',to_jsonb(r.applied_fields),
  'previousValues',r.previous_values,'patch',r.patch,'appliedBy',r.actor_id,'appliedAt',r.applied_at);
$$;
create or replace function ambassadors_local_reply_context.contact_matches(r ambassadors_local_replies.replies,c ambassadors_local_contacts.contacts)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(c.id=r.contact_id and c.org_id=r.org_id and c.customer_id=r.customer_id and c.status='active'
  and c.revision=r.contact_revision and c.purpose=r.contact_purpose and c.bot_digest=r.bot_digest
  and encode(public.digest(c.chat_id,'sha256'),'hex')=r.chat_hash
  and (c.mode='shared_demo' or (c.mode='customer_linked' and c.verified_at is not null and c.sender_id=c.chat_id)),false);
$$;
create or replace function public.ambassadors_local_reply_context_get(p_org text,p_actor text,p_reply uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_reply is null then raise exception 'INVALID_INPUT';end if;
 -- A single statement gives a consistent read without business-row locks or writes.
 select jsonb_build_object('replyId',r.id,'replyVersion',r.version,'customerId',r.customer_id,
  'current',jsonb_build_object('revision',coalesce(p.revision,0),'preferredStyles',to_jsonb(u.preferred_styles),'preferredColors',to_jsonb(u.preferred_colors),
   'size',u.size,'budgetCents',u.budget_cents,'notes',coalesce(p.notes,'')),
  'receipt',case when a.id is null then null else ambassadors_local_reply_context.dto(a) end,'canApply',b.reason is null,'blockedReason',b.reason)
 into v_result from ambassadors_local_replies.replies r join public.customers u on u.id=r.customer_id and u.org_id=r.org_id
 left join ambassadors_local_context.profiles p on p.customer_id=r.customer_id and p.org_id=r.org_id
 left join ambassadors_local_contacts.contacts c on c.id=r.contact_id and c.org_id=r.org_id
 left join ambassadors_local_reply_context.receipts a on a.reply_id=r.id and a.org_id=r.org_id
 cross join lateral(select case when p_actor<>'operator_demo' then 'OPERATOR_REQUIRED' when a.id is not null then 'ALREADY_APPLIED'
  when not u.consented then 'CONSENT_WITHDRAWN' when not ambassadors_local_reply_context.contact_matches(r,c) then 'CONTACT_CHANGED' else null end reason) b
 where r.id=p_reply and r.org_id=p_org;
 if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_reply_context_apply(p_org text,p_actor text,p_reply uuid,p_expected_reply_version integer,p_expected_context_revision integer,p_patch jsonb,p_key text,p_enabled boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_patch jsonb:='{}';v_key text;v_array jsonb;v_fingerprint text;v_receipt ambassadors_local_reply_context.receipts%rowtype;
 v_reply ambassadors_local_replies.replies%rowtype;v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;
 v_profile ambassadors_local_context.profiles%rowtype;v_current jsonb;v_before jsonb:='{}';v_changed jsonb:='{}';v_fields text[]:='{}';v_revision integer;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_reply is null or p_expected_reply_version is null or p_expected_reply_version<1 or p_expected_context_revision is null or p_expected_context_revision<0
  or p_key is null or length(p_key) not between 8 and 160 or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
 if p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('preferredStyles','preferredColors','size','budgetCents','notes')) then raise exception 'INVALID_INPUT';end if;
 foreach v_key in array array['preferredStyles','preferredColors'] loop
  if p_patch ? v_key then
   if jsonb_typeof(p_patch->v_key) is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
   if jsonb_array_length(p_patch->v_key)>12 or exists(select 1 from jsonb_array_elements(p_patch->v_key) e where jsonb_typeof(e) is distinct from 'string' or length(trim(e#>>'{}')) not between 1 and 40) then raise exception 'INVALID_INPUT';end if;
   select coalesce(jsonb_agg(lower(trim(value)) order by ord),'[]'::jsonb) into v_array from jsonb_array_elements_text(p_patch->v_key) with ordinality a(value,ord);
   v_patch:=v_patch||jsonb_build_object(v_key,v_array);
  end if;
 end loop;
 if p_patch ? 'size' then
  if jsonb_typeof(p_patch->'size') is distinct from 'string' or length(trim(p_patch->>'size')) not between 1 and 12 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('size',trim(p_patch->>'size'));
 end if;
 if p_patch ? 'budgetCents' then
  if jsonb_typeof(p_patch->'budgetCents') is distinct from 'number' or (p_patch->>'budgetCents')!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;
  if (p_patch->>'budgetCents')::integer>1000000 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('budgetCents',(p_patch->>'budgetCents')::integer);
 end if;
 if p_patch ? 'notes' then
  if jsonb_typeof(p_patch->'notes') is distinct from 'string' or length(trim(p_patch->>'notes'))>2000 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('notes',trim(p_patch->>'notes'));
 end if;
 v_fingerprint:=encode(public.digest(jsonb_build_object('actor',p_actor,'replyId',p_reply,'expectedReplyVersion',p_expected_reply_version,
  'expectedContextRevision',p_expected_context_revision,'patch',v_patch)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('reply-context:'||p_org||':'||p_actor||':'||p_key,0));
 select * into v_receipt from ambassadors_local_reply_context.receipts where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_reply_context.dto(v_receipt);end if;
 if p_enabled is distinct from true then raise exception 'NOT_CONFIGURED';end if;
 -- Existing response enqueue also locks reply -> contact -> customer.
 select * into v_reply from ambassadors_local_replies.replies where id=p_reply and org_id=p_org for share;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into v_contact from ambassadors_local_contacts.contacts where id=v_reply.contact_id and org_id=p_org for share;
 -- Declare write intent before row locking: do not upgrade ROW SHARE while a catalog table fence waits on this row.
 lock table public.customers in row exclusive mode;
 select * into v_customer from public.customers where id=v_reply.customer_id and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if exists(select 1 from ambassadors_local_reply_context.receipts where reply_id=p_reply) then raise exception 'CONFLICT';end if;
 if v_reply.version<>p_expected_reply_version then raise exception 'CONFLICT';end if;
 if not v_customer.consented or not ambassadors_local_reply_context.contact_matches(v_reply,v_contact) then raise exception 'CONSENT_REQUIRED';end if;
 select * into v_profile from ambassadors_local_context.profiles where customer_id=v_customer.id and org_id=p_org for update;
 v_revision:=coalesce(v_profile.revision,0);
 if v_revision<>p_expected_context_revision then raise exception 'CONFLICT';end if;
 v_current:=jsonb_build_object('preferredStyles',to_jsonb(v_customer.preferred_styles),'preferredColors',to_jsonb(v_customer.preferred_colors),
  'size',v_customer.size,'budgetCents',v_customer.budget_cents,'notes',coalesce(v_profile.notes,''));
 foreach v_key in array array['preferredStyles','preferredColors','size','budgetCents','notes'] loop
  if v_patch ? v_key and v_patch->v_key is distinct from v_current->v_key then
   v_fields:=array_append(v_fields,v_key);v_before:=v_before||jsonb_build_object(v_key,v_current->v_key);v_changed:=v_changed||jsonb_build_object(v_key,v_patch->v_key);
  end if;
 end loop;
 if cardinality(v_fields)=0 then raise exception using message='INVALID_INPUT',detail='NO_CONTEXT_CHANGE';end if;
 update public.customers set
  preferred_styles=case when v_changed ? 'preferredStyles' then array(select jsonb_array_elements_text(v_changed->'preferredStyles')) else preferred_styles end,
  preferred_colors=case when v_changed ? 'preferredColors' then array(select jsonb_array_elements_text(v_changed->'preferredColors')) else preferred_colors end,
  size=case when v_changed ? 'size' then v_changed->>'size' else size end,
  budget_cents=case when v_changed ? 'budgetCents' then (v_changed->>'budgetCents')::integer else budget_cents end
 where id=v_customer.id and org_id=p_org;
 update public.customer_agents set brain_revision=brain_revision+1 where customer_id=v_customer.id and org_id=p_org;
 insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
 values(v_customer.id,p_org,case when v_changed ? 'notes' then v_changed->>'notes' else coalesce(v_profile.notes,'') end,1,p_actor,coalesce(v_profile.message_preference,'proactive'))
 on conflict(customer_id) do update set notes=excluded.notes,revision=ambassadors_local_context.profiles.revision+1,source=excluded.source,updated_at=clock_timestamp();
 insert into ambassadors_local_reply_context.receipts(org_id,reply_id,customer_id,actor_id,idempotency_key,fingerprint,reply_version,previous_context_revision,context_revision,applied_fields,previous_values,patch)
 values(p_org,p_reply,v_customer.id,p_actor,p_key,v_fingerprint,v_reply.version,v_revision,v_revision+1,v_fields,v_before,v_changed) returning * into v_receipt;
 perform public.ambassadors_emit_event(p_org,null,'reply_context_applied','operator','ok','customer_reply.context',null,null,
  'An operator applied reviewed customer-reply evidence to context.',jsonb_build_object('replyId',p_reply,'receiptId',v_receipt.id,'customerId',v_customer.id,'appliedFields',to_jsonb(v_fields)));
 return ambassadors_local_reply_context.dto(v_receipt);
end $$;
revoke all on all functions in schema ambassadors_local_reply_context from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_reply_context to service_role;
revoke all on function public.ambassadors_local_reply_context_get(text,text,uuid),public.ambassadors_local_reply_context_apply(text,text,uuid,integer,integer,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.ambassadors_local_reply_context_get(text,text,uuid),public.ambassadors_local_reply_context_apply(text,text,uuid,integer,integer,jsonb,text,boolean) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-reply-context.sql

-- BEGIN PORTED local-zapier-order-events.sql
create schema if not exists ambassadors_local_merchant;
revoke all on schema ambassadors_local_merchant from public,anon,authenticated;
grant usage on schema ambassadors_local_merchant to service_role;
create table if not exists ambassadors_local_merchant.facts(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 external_order_id text not null,product_id text not null references public.products(id),product_name text not null,
 quantity integer not null check(quantity between 1 and 100),paid_total_cents integer not null check(paid_total_cents between 0 and 100000000),currency text not null check(currency='USD'),
 occurred_at timestamptz(3) not null,received_at timestamptz not null default clock_timestamp(),fingerprint text not null,unique(org_id,external_order_id)
);
create table if not exists ambassadors_local_merchant.events(
 id uuid primary key default gen_random_uuid(),org_id text not null,event_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 external_order_id text not null,purchase_fact_id uuid references ambassadors_local_merchant.facts(id) on delete cascade,
 fingerprint text not null,result_json jsonb not null,received_at timestamptz not null default clock_timestamp(),unique(org_id,event_id)
);
create table if not exists ambassadors_local_merchant.notifications(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 purchase_fact_id uuid not null references ambassadors_local_merchant.facts(id) on delete cascade,
 workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup')),
 feedback_revision integer not null,brain_revision bigint not null,memory_consent_id uuid,
 bot_digest text,contact_id uuid,contact_revision integer,contact_purpose text,expires_at timestamptz not null,
 state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
 step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
 version integer not null default 1,attempt integer not null default 0,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,
 checkpoint jsonb not null default '{}',owner uuid,fence bigint not null default 0,lease_until timestamptz,
 checked_at timestamptz not null default '-infinity',created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(purchase_fact_id,workflow_id)
);
create table if not exists ambassadors_local_merchant.delays(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 purchase_fact_id uuid not null references ambassadors_local_merchant.facts(id) on delete cascade,notification_id uuid not null unique,
 occurred_at timestamptz(3) not null,received_at timestamptz not null,expires_at timestamptz not null,
 unique(org_id,purchase_fact_id),check(expires_at=occurred_at+interval '24 hours'),
 foreign key(notification_id) references ambassadors_local_merchant.notifications(id) on delete cascade deferrable initially deferred
);
create table if not exists ambassadors_local_merchant.delay_events(
 id uuid primary key,org_id text not null,event_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 external_order_id text not null,purchase_fact_id uuid not null references ambassadors_local_merchant.facts(id) on delete cascade,
 fingerprint text not null,result_json jsonb not null,received_at timestamptz not null,unique(org_id,event_id)
);
alter table ambassadors_local_merchant.notifications add column if not exists source_delay_id uuid references ambassadors_local_merchant.delays(id) on delete cascade;
alter table ambassadors_local_merchant.notifications drop constraint if exists notifications_workflow_id_check;
alter table ambassadors_local_merchant.notifications add constraint notifications_workflow_id_check check(workflow_id in ('purchase_confirmation','personalized_followup','shipment_delay_update'));
do $$ begin
 if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_merchant.notifications'::regclass and conname='merchant_notification_delay_source_check') then
  alter table ambassadors_local_merchant.notifications add constraint merchant_notification_delay_source_check check(
   (workflow_id='shipment_delay_update' and source_delay_id is not null and feedback_revision=0 and brain_revision=0 and memory_consent_id is null
    and task_id is null and task_version is null and reasoning_receipt_id is null)
   or (workflow_id in ('purchase_confirmation','personalized_followup') and source_delay_id is null));
 end if;
end $$;
create table if not exists ambassadors_local_merchant.reservations(
 id uuid primary key default gen_random_uuid(),notification_id uuid not null unique references ambassadors_local_merchant.notifications(id) on delete cascade,
 owner uuid not null,fence bigint not null,chat_hash text not null,fingerprint text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_merchant.evidence(
 reservation_id uuid not null references ambassadors_local_merchant.reservations(id) on delete cascade,
 status text not null check(status in ('accepted','failed','unknown')),message_id text,error_code text,created_at timestamptz not null default clock_timestamp(),
 primary key(reservation_id,status),check((status='accepted')=(message_id is not null))
);
create index if not exists merchant_notifications_due on ambassadors_local_merchant.notifications(state,created_at);
create or replace function ambassadors_local_merchant.freeze_notification_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if row(new.id,new.org_id,new.customer_id,new.purchase_fact_id,new.workflow_id,new.source_delay_id,new.feedback_revision,new.brain_revision,new.memory_consent_id,new.bot_digest,new.contact_id,new.contact_revision,new.contact_purpose,new.expires_at)
  is distinct from row(old.id,old.org_id,old.customer_id,old.purchase_fact_id,old.workflow_id,old.source_delay_id,old.feedback_revision,old.brain_revision,old.memory_consent_id,old.bot_digest,old.contact_id,old.contact_revision,old.contact_purpose,old.expires_at)
 then raise exception 'IMMUTABLE_MERCHANT_NOTIFICATION_SOURCE';end if;return new;
end $$;
drop trigger if exists merchant_notification_source_immutable on ambassadors_local_merchant.notifications;
create trigger merchant_notification_source_immutable before update on ambassadors_local_merchant.notifications for each row execute function ambassadors_local_merchant.freeze_notification_source();
do $$ declare t text;begin
 foreach t in array array['facts','events','delays','delay_events','notifications','reservations','evidence'] loop
  execute format('alter table ambassadors_local_merchant.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_merchant.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_merchant.%I to service_role',t);
  if t='notifications' then execute format('grant update on ambassadors_local_merchant.%I to service_role',t);
  else
   execute format('drop trigger if exists merchant_immutable on ambassadors_local_merchant.%I',t);
   execute format('create trigger merchant_immutable before update or delete on ambassadors_local_merchant.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
  end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_merchant' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_merchant.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
create or replace function ambassadors_local_merchant.fact_dto(f ambassadors_local_merchant.facts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',f.id,'customerId',f.customer_id,'externalOrderId',f.external_order_id,'productId',f.product_id,'productName',f.product_name,
 'quantity',f.quantity,'paidTotalCents',f.paid_total_cents,'currency',f.currency,'source','merchant_reported','occurredAt',f.occurred_at,'receivedAt',f.received_at);
$$;
create or replace function ambassadors_local_merchant.dto(r ambassadors_local_merchant.notifications) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'purchaseFactId',r.purchase_fact_id,'sourceDelayId',r.source_delay_id,'workflowId',r.workflow_id,'state',r.state,'step',r.step,'version',r.version,'attempt',r.attempt,
 'reasonCode',r.reason_code,'taskId',r.task_id,'taskVersion',r.task_version,'reasoningReceiptId',r.reasoning_receipt_id,'deliveryReceiptId',r.delivery_receipt_id,'createdAt',r.created_at,'updatedAt',r.updated_at);
$$;
create or replace function ambassadors_local_merchant.delay_dto(d ambassadors_local_merchant.delays)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',d.id,'customerId',d.customer_id,'purchaseFactId',d.purchase_fact_id,'externalOrderId',f.external_order_id,
  'productName',f.product_name,'occurredAt',d.occurred_at,'receivedAt',d.received_at,'expiresAt',d.expires_at,'notificationId',d.notification_id)
 from ambassadors_local_merchant.facts f where f.id=d.purchase_fact_id and f.org_id=d.org_id and f.customer_id=d.customer_id;
$$;
create or replace function ambassadors_local_merchant.claim_dto(r ambassadors_local_merchant.notifications,p_owner uuid) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('notification',ambassadors_local_merchant.dto(r),'owner',p_owner,'fence',r.fence,'leaseExpiresAt',r.lease_until,
 'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'botDigest',r.bot_digest,
 'taskKey','merchant-order-task-'||r.id,'reasoningKey','merchant-order-model-'||r.id,'deliveryKey','merchant-order-send-'||r.id,'checkpoint',r.checkpoint,
 'purchase',(select ambassadors_local_merchant.fact_dto(f) from ambassadors_local_merchant.facts f where f.id=r.purchase_fact_id),
 'delay',(select ambassadors_local_merchant.delay_dto(d) from ambassadors_local_merchant.delays d where d.id=r.source_delay_id and d.purchase_fact_id=r.purchase_fact_id and d.org_id=r.org_id and d.customer_id=r.customer_id));
$$;
create or replace function ambassadors_local_merchant.policy(r ambassadors_local_merchant.notifications) returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_brain bigint;v_memory uuid;v_revision integer;v_task public.agent_tasks%rowtype;v_contact jsonb;v_preference text;begin
 if r.workflow_id not in ('purchase_confirmation','personalized_followup','shipment_delay_update') then return 'WORKFLOW_DISABLED';end if;
 if r.workflow_id='shipment_delay_update' and not exists(select 1 from ambassadors_local_merchant.delays d join ambassadors_local_merchant.facts f on f.id=d.purchase_fact_id and f.org_id=d.org_id and f.customer_id=d.customer_id
  where d.id=r.source_delay_id and d.notification_id=r.id and d.org_id=r.org_id and d.customer_id=r.customer_id and d.purchase_fact_id=r.purchase_fact_id and d.expires_at=r.expires_at) then return 'STALE_RECOMMENDATION';end if;
 if r.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;
 if not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=r.bot_digest) then return 'TRANSPORT_DISABLED';end if;
 if r.workflow_id in ('purchase_confirmation','personalized_followup') and not exists(select 1 from ambassadors_local_workflows.rules where id=r.workflow_id and enabled) then return 'WORKFLOW_DISABLED';end if;
 if not exists(select 1 from public.customers where id=r.customer_id and org_id=r.org_id and consented) then return 'CONSENT_REQUIRED';end if;
 select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=r.org_id and customer_id=r.customer_id),'proactive') into v_preference;
 if v_preference='none' then return 'MESSAGING_DISABLED';end if;
 if r.workflow_id='personalized_followup' and v_preference<>'proactive' then return 'PROMOTIONS_DISABLED';end if;
 v_contact:=public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,case when r.workflow_id in ('purchase_confirmation','shipment_delay_update') then 'transactional' else 'proactive' end,r.contact_id,r.contact_revision);
 if r.contact_id is null or v_contact is null or v_contact->>'purpose' is distinct from r.contact_purpose then return 'CONTACT_CHANGED';end if;
 if r.workflow_id in ('purchase_confirmation','shipment_delay_update') then return null;end if;
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=r.customer_id and org_id=r.org_id),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status='active';
 if coalesce(v_brain,0)<>r.brain_revision or v_revision<>r.feedback_revision or exists(select 1 from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status<>'active') then return 'STALE_RECOMMENDATION';end if;
 select id into v_memory from public.agent_memory_consents where org_id=r.org_id and customer_id=r.customer_id and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 if r.memory_consent_id is distinct from v_memory then return 'STALE_RECOMMENDATION';end if;
 if r.task_id is not null then
  select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='merchant-order-task-'||r.id;
  if not found or v_task.state='canceled' or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id then return 'STALE_RECOMMENDATION';end if;
  if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and (v_task.version is distinct from r.task_version or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return 'STALE_RECOMMENDATION';end if;
 end if;return null;
end $$;
drop function if exists public.ambassadors_local_zapier_order_event(text,text,text,text,text,integer,integer,text,timestamptz);
create or replace function public.ambassadors_local_zapier_order_event(p_org text,p_event_id text,p_external_order_id text,p_customer text,p_product text,p_quantity integer,p_paid_total_cents integer,p_currency text,p_occurred_at timestamptz,p_transport_enabled boolean default null,p_bot_digest text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare f ambassadors_local_merchant.facts%rowtype;e ambassadors_local_merchant.events%rowtype;n ambassadors_local_merchant.notifications%rowtype;
 v_fingerprint text;v_order_fingerprint text;v_at timestamptz;v_now timestamptz:=clock_timestamp();v_event uuid:=gen_random_uuid();v_name text;v_status text;v_reason text;v_result jsonb;v_ids jsonb;
 v_brain bigint;v_feedback integer;v_memory uuid;v_bot text;v_contact jsonb;v_workflow text;v_transport_ready boolean;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id) or p_external_order_id is null or length(p_external_order_id) not between 1 and 160 or p_external_order_id<>trim(p_external_order_id)
  or p_customer is null or length(p_customer) not between 1 and 160 or p_product is null or length(p_product) not between 1 and 160
  or p_quantity is null or p_quantity not between 1 and 100 or p_paid_total_cents is null or p_paid_total_cents not between 0 and 100000000 or p_currency is distinct from 'USD'
  or p_occurred_at is null or not isfinite(p_occurred_at) then raise exception 'INVALID_INPUT';end if;
 v_at:=date_trunc('milliseconds',p_occurred_at);
 v_order_fingerprint:=encode(public.digest(jsonb_build_array(p_org,p_external_order_id,p_customer,p_product,p_quantity,p_paid_total_cents,p_currency,to_char(v_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text,'sha256'),'hex');
 v_fingerprint:=encode(public.digest(jsonb_build_array('zapier_order_events',p_event_id,v_order_fingerprint)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('merchant-event:'||p_org||':'||p_event_id,0));
 select * into e from ambassadors_local_merchant.events where org_id=p_org and event_id=p_event_id;
 if found then if e.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return e.result_json;end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-order:'||p_org||':'||p_external_order_id,0));
 perform 1 from public.customers where org_id=p_org and id=p_customer for update;if not found then raise exception 'NOT_FOUND';end if;
 select name into v_name from public.products where org_id=p_org and id=p_product;if not found then raise exception 'NOT_FOUND';end if;
 select * into f from ambassadors_local_merchant.facts where org_id=p_org and external_order_id=p_external_order_id;
 if found then
  if f.fingerprint<>v_order_fingerprint then v_status:='conflict';v_reason:='ORDER_SCOPE_CHANGED';f.id:=null;
  else v_status:='duplicate_order';end if;
 elsif v_at>v_now+interval '5 minutes' then v_status:='conflict';v_reason:='EVENT_TIME_IN_FUTURE';
 else
  insert into ambassadors_local_merchant.facts(org_id,customer_id,external_order_id,product_id,product_name,quantity,paid_total_cents,currency,occurred_at,received_at,fingerprint)
   values(p_org,p_customer,p_external_order_id,p_product,v_name,p_quantity,p_paid_total_cents,p_currency,v_at,v_now,v_order_fingerprint) returning * into f;
  update public.customer_agents set brain_revision=brain_revision+1 where org_id=p_org and customer_id=p_customer returning brain_revision into v_brain;v_brain:=coalesce(v_brain,0);
  select coalesce((select revision from ambassadors_local_feedback.revisions where org_id=p_org and customer_id=p_customer),0) into v_feedback;
  select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=p_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  -- Runtime readiness is server-derived, never part of merchant event identity.
  -- A replay returns the original decisions even after transport is enabled later.
  v_transport_ready:=coalesce(p_transport_enabled and p_bot_digest~'^[a-f0-9]{64}$' and exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=p_bot_digest),false);
  v_bot:=case when v_transport_ready then p_bot_digest else null end;
  foreach v_workflow in array array['purchase_confirmation','personalized_followup'] loop
   v_contact:=case when v_bot~'^[a-f0-9]{64}$' then public.ambassadors_local_telegram_contact_resolve(p_org,p_customer,v_bot,case when v_workflow='purchase_confirmation' then 'transactional' else 'proactive' end) else null end;
   insert into ambassadors_local_merchant.notifications(org_id,customer_id,purchase_fact_id,workflow_id,feedback_revision,brain_revision,memory_consent_id,bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
    values(p_org,p_customer,f.id,v_workflow,v_feedback,v_brain,v_memory,v_bot,(v_contact->>'id')::uuid,(v_contact->>'revision')::integer,v_contact->>'purpose',v_at+interval '15 minutes') returning * into n;
   v_reason:=case when not v_transport_ready then 'TRANSPORT_DISABLED' else ambassadors_local_merchant.policy(n) end;
   if v_reason is not null then update ambassadors_local_merchant.notifications set state='skipped',step='done',reason_code=v_reason where id=n.id;end if;
  end loop;
  v_status:='recorded';v_reason:=null;
  perform public.ambassadors_emit_event(p_org,null,'merchant_purchase_recorded','system','ok','merchant_order.ingest',null,null,'A merchant-reported purchase entered customer history.',jsonb_build_object('customerId',p_customer,'purchaseFactId',f.id,'eventId',v_event));
 end if;
 select coalesce(jsonb_agg(id order by workflow_id),'[]'::jsonb) into v_ids from ambassadors_local_merchant.notifications where purchase_fact_id=f.id and customer_id=p_customer and workflow_id in ('purchase_confirmation','personalized_followup');
 v_result:=jsonb_build_object('id',v_event,'eventId',p_event_id,'externalOrderId',p_external_order_id,'customerId',p_customer,'status',v_status,'reason',v_reason,
  'purchaseFactId',f.id,'notificationIds',v_ids,'occurredAt',v_at,'receivedAt',v_now);
 insert into ambassadors_local_merchant.events(id,org_id,event_id,customer_id,external_order_id,purchase_fact_id,fingerprint,result_json,received_at)
 values(v_event,p_org,p_event_id,p_customer,p_external_order_id,f.id,v_fingerprint,v_result,v_now);return v_result;
end $$;
create or replace function public.ambassadors_local_zapier_shipment_delay_event(
 p_org text,p_event_id text,p_external_order_id text,p_occurred_at timestamptz,p_transport_enabled boolean default null,p_bot_digest text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare f ambassadors_local_merchant.facts%rowtype;d ambassadors_local_merchant.delays%rowtype;e ambassadors_local_merchant.delay_events%rowtype;
 n ambassadors_local_merchant.notifications%rowtype;v_at timestamptz;v_now timestamptz:=clock_timestamp();v_fingerprint text;v_event uuid:=gen_random_uuid();
 v_notification uuid:=gen_random_uuid();v_status text;v_reason text;v_result jsonb;v_ready boolean;v_bot text;v_contact jsonb;v_policy text;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id)
  or p_external_order_id is null or length(p_external_order_id) not between 1 and 160 or p_external_order_id<>trim(p_external_order_id)
  or p_occurred_at is null or not isfinite(p_occurred_at) then raise exception 'INVALID_INPUT';end if;
 v_at:=date_trunc('milliseconds',p_occurred_at);
 v_fingerprint:=encode(public.digest(jsonb_build_array('zapier_shipment_delay_events',p_org,p_event_id,p_external_order_id,
  to_char(v_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('merchant-delay-event:'||p_org||':'||p_event_id,0));
 select * into e from ambassadors_local_merchant.delay_events where org_id=p_org and event_id=p_event_id;
 if found then if e.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return e.result_json;end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-order:'||p_org||':'||p_external_order_id,0));
 select * into f from ambassadors_local_merchant.facts where org_id=p_org and external_order_id=p_external_order_id;
 if not found then return null;end if;
 perform 1 from public.customers where id=f.customer_id and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into d from ambassadors_local_merchant.delays where org_id=p_org and purchase_fact_id=f.id;
 if found then
  if d.occurred_at=v_at then v_status:='duplicate_delay';else v_status:='conflict';v_reason:='DELAY_SCOPE_CHANGED';end if;
 elsif v_at>v_now+interval '5 minutes' then v_status:='conflict';v_reason:='EVENT_TIME_IN_FUTURE';
 elsif v_at<f.occurred_at then v_status:='conflict';v_reason:='DELAY_BEFORE_PURCHASE';
 else
  insert into ambassadors_local_merchant.delays(org_id,customer_id,purchase_fact_id,notification_id,occurred_at,received_at,expires_at)
   values(p_org,f.customer_id,f.id,v_notification,v_at,v_now,v_at+interval '24 hours') returning * into d;
  v_ready:=coalesce(p_transport_enabled and p_bot_digest~'^[a-f0-9]{64}$'
    and exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=p_bot_digest),false);
  v_bot:=case when v_ready then p_bot_digest else null end;
  v_contact:=case when v_bot is not null then public.ambassadors_local_telegram_contact_resolve(p_org,f.customer_id,v_bot,'transactional') else null end;
  insert into ambassadors_local_merchant.notifications(id,org_id,customer_id,purchase_fact_id,workflow_id,source_delay_id,feedback_revision,brain_revision,memory_consent_id,
   bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
   values(v_notification,p_org,f.customer_id,f.id,'shipment_delay_update',d.id,0,0,null,v_bot,(v_contact->>'id')::uuid,(v_contact->>'revision')::integer,v_contact->>'purpose',d.expires_at) returning * into n;
  v_policy:=case when d.expires_at<=clock_timestamp() then 'REQUEST_EXPIRED' when not v_ready then 'TRANSPORT_DISABLED' else ambassadors_local_merchant.policy(n) end;
  if v_policy is not null then update ambassadors_local_merchant.notifications set state='skipped',step='done',reason_code=v_policy where id=n.id;end if;
  v_status:='recorded';
 end if;
 v_result:=jsonb_build_object('id',v_event,'eventId',p_event_id,'externalOrderId',p_external_order_id,'customerId',f.customer_id,'purchaseFactId',f.id,
  'status',v_status,'reason',v_reason,'delayId',case when v_status<>'conflict' then d.id end,'notificationId',case when v_status<>'conflict' then d.notification_id end,
  'occurredAt',v_at,'receivedAt',v_now,'expiresAt',case when v_status<>'conflict' then d.expires_at end);
 insert into ambassadors_local_merchant.delay_events(id,org_id,event_id,customer_id,external_order_id,purchase_fact_id,fingerprint,result_json,received_at)
  values(v_event,p_org,p_event_id,f.customer_id,p_external_order_id,f.id,v_fingerprint,v_result,v_now);
 perform public.ambassadors_emit_event(p_org,null,'merchant_shipment_delay_ingested','system','ok','merchant_delay.ingest',null,null,
  'A merchant shipment-delay event received a persisted decision.',jsonb_build_object('customerId',f.customer_id,'purchaseFactId',f.id,'eventId',v_event,'status',v_status));
 return v_result;
end $$;
create or replace function public.ambassadors_local_merchant_order_history(p_org text,p_actor text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and p_actor<>p_customer) then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where org_id=p_org and id=p_customer) then raise exception 'NOT_FOUND';end if;
 return coalesce((select jsonb_agg(ambassadors_local_merchant.fact_dto(f) order by f.occurred_at desc,f.id) from (select * from ambassadors_local_merchant.facts where org_id=p_org and customer_id=p_customer order by occurred_at desc,id limit 20) f),'[]'::jsonb);
end $$;
create or replace function public.ambassadors_local_merchant_order_source(p_org text,p_actor text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 return jsonb_build_object('customerId',p_customer,'purchases',public.ambassadors_local_merchant_order_history(p_org,p_actor,p_customer),
  'receipts',coalesce((select jsonb_agg(e.result_json order by e.received_at desc,e.id) from (select * from ambassadors_local_merchant.events where org_id=p_org and customer_id=p_customer order by received_at desc,id limit 20)e),'[]'::jsonb),
  'notifications',coalesce((select jsonb_agg(ambassadors_local_merchant.dto(n) order by n.created_at desc,n.id) from (select * from ambassadors_local_merchant.notifications where org_id=p_org and customer_id=p_customer order by created_at desc,id limit 40)n),'[]'::jsonb),
  'shipmentDelays',jsonb_build_object('delays',coalesce((select jsonb_agg(ambassadors_local_merchant.delay_dto(d) order by d.received_at desc,d.id)
    from (select * from ambassadors_local_merchant.delays where org_id=p_org and customer_id=p_customer order by received_at desc,id limit 20)d),'[]'::jsonb),
   'receipts',coalesce((select jsonb_agg(e.result_json order by e.received_at desc,e.id)
    from (select * from ambassadors_local_merchant.delay_events where org_id=p_org and customer_id=p_customer order by received_at desc,id limit 20)e),'[]'::jsonb)));
end $$;
create or replace function ambassadors_local_merchant.ready_reasoning(r ambassadors_local_merchant.notifications)
returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select rr.id from ambassadors_local_reasoning.receipts rr where r.workflow_id='personalized_followup' and rr.org_id=r.org_id and rr.customer_id=r.customer_id and rr.task_id=r.task_id
  and rr.task_version=r.task_version and rr.brain_revision=r.brain_revision and rr.idempotency_key='merchant-order-model-'||r.id
  and rr.status='ready' and rr.result_json is not null limit 1;
$$;
create or replace function ambassadors_local_merchant.delivery_proven(r ambassadors_local_merchant.notifications)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select case when r.workflow_id in ('purchase_confirmation','shipment_delay_update') then exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='accepted') when r.workflow_id='personalized_followup' then coalesce(jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
   and r.reasoning_receipt_id is not null and r.reasoning_receipt_id=ambassadors_local_merchant.ready_reasoning(r)
   and exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id
    and p.task_version=r.task_version and p.idempotency_key='merchant-order-send-'||r.id and p.message_id is not null
    and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
    and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id
        and c.task_id=r.task_id and c.task_version=r.task_version and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null
        and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
        and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision))),false) else false end;
$$;
create or replace function ambassadors_local_merchant.delivery_reference(r ambassadors_local_merchant.notifications) returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select case when r.workflow_id in ('purchase_confirmation','shipment_delay_update') then (select q.id from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='accepted')
 when r.workflow_id='personalized_followup' then (select id from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='merchant-order-send-'||r.id) else null end;
$$;
create or replace function ambassadors_local_merchant.claim(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_ready uuid;v_parent uuid;v_reason text;begin
 if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 600 or p_lane is null or p_lane not in ('all','transactional','recommendation') then raise exception 'INVALID_INPUT';end if;
 -- Reconcile old evidence before selecting new work. Late proof is historical truth even after policy changes.
 for r in select * from ambassadors_local_merchant.notifications where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id='personalized_followup')) and ((state='running' and lease_until<clock_timestamp()) or state='needs_attention')
   order by checked_at,created_at limit 20 for no key update skip locked loop
   if ambassadors_local_merchant.delivery_proven(r) then
     v_parent:=ambassadors_local_merchant.delivery_reference(r);
     update ambassadors_local_merchant.notifications set state='accepted',step='done',delivery_receipt_id=v_parent,reason_code=null,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='failed') then
     update ambassadors_local_merchant.notifications set state='failed',step='done',reason_code='PROVIDER_REJECTED',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif r.state='running' then
     v_ready:=ambassadors_local_merchant.ready_reasoning(r);
     v_reason:=ambassadors_local_merchant.policy(r);
     if coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and v_ready is null) then
       update ambassadors_local_merchant.notifications set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     elsif v_reason is not null then
       update ambassadors_local_merchant.notifications set state='skipped',step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     else
       update ambassadors_local_merchant.notifications set state='queued',owner=null,lease_until=null,reasoning_receipt_id=coalesce(v_ready,reasoning_receipt_id),
         checkpoint=case when v_ready is null then checkpoint else checkpoint||jsonb_build_object('reasoningReceiptId',v_ready) end,
         version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     end if;
   elsif r.reason_code='PROVIDER_OUTCOME_UNKNOWN' and not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false)
     and ambassadors_local_merchant.ready_reasoning(r) is not null and ambassadors_local_merchant.policy(r) is null then
     v_ready:=ambassadors_local_merchant.ready_reasoning(r);
     update ambassadors_local_merchant.notifications set state='queued',step='reasoning',reason_code=null,reasoning_receipt_id=v_ready,checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',v_ready),
       version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   else update ambassadors_local_merchant.notifications set checked_at=clock_timestamp() where id=r.id;end if;
 end loop;
 select * into r from ambassadors_local_merchant.notifications where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id='personalized_followup')) and state='queued' order by created_at,id limit 1 for no key update skip locked;
 if not found then return null;end if;
 update ambassadors_local_merchant.notifications set state='running',step=case when step='queued' then 'preparing' else step end,
   owner=p_owner,fence=fence+1,attempt=attempt+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_merchant.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_merchant_order_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
 select ambassadors_local_merchant.claim(p_owner,p_lease_seconds,'all');
$$;
create or replace function public.ambassadors_local_merchant_order_claim_lane(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if p_lane is null or p_lane not in ('transactional','recommendation') then raise exception 'INVALID_INPUT';end if;
 return ambassadors_local_merchant.claim(p_owner,p_lease_seconds,p_lane);
end $$;
create or replace function ambassadors_local_merchant.owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_merchant.notifications language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_merchant.notifications%rowtype;begin
 select * into r from ambassadors_local_merchant.notifications where id=p_id for no key update;
 if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until is null or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 return r;
end $$;
create or replace function public.ambassadors_local_merchant_order_guard(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_reason text;begin
 r:=ambassadors_local_merchant.owned(p_id,p_owner,p_fence);
 if r.workflow_id not in ('purchase_confirmation','personalized_followup','shipment_delay_update') then raise exception 'INVALID_INPUT';end if;
 if r.workflow_id='shipment_delay_update' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if ambassadors_local_merchant.delivery_proven(r) then
   update ambassadors_local_merchant.notifications set state='accepted',step='done',delivery_receipt_id=ambassadors_local_merchant.delivery_reference(r),
    reason_code=null,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
   return ambassadors_local_merchant.claim_dto(r,p_owner);
  end if;
 end if;
 perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
 if r.workflow_id='shipment_delay_update' then
  perform 1 from ambassadors_local_context.profiles where org_id=r.org_id and customer_id=r.customer_id for share;
  perform 1 from ambassadors_local_workflow_jobs.config where id for share;
  perform 1 from ambassadors_local_contacts.contacts where id=r.contact_id for share;
 end if;
 v_reason:=ambassadors_local_merchant.policy(r);
 if v_reason is not null then
   update ambassadors_local_merchant.notifications set state=case when coalesce((checkpoint->>'modelStarted')::boolean,false) or coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'needs_attention' else 'skipped' end,
     step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 else update ambassadors_local_merchant.notifications set lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=r.id returning * into r;end if;
 return ambassadors_local_merchant.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_merchant_order_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_checkpoint jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_guard jsonb;v_data jsonb;v_task public.agent_tasks%rowtype;v_ready uuid;v_required jsonb;v_key text;begin
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' or (p_checkpoint-array['taskId','taskVersion','reasoningReceiptId','deliveryReceiptId','requiredProductIds','modelStarted','deliveryStarted'])<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 v_guard:=public.ambassadors_local_merchant_order_guard(p_id,p_owner,p_fence);
 if v_guard->'notification'->>'state'<>'running' then return v_guard;end if;
 r:=ambassadors_local_merchant.owned(p_id,p_owner,p_fence);if r.workflow_id<>'personalized_followup' then raise exception 'INVALID_INPUT';end if;v_data:=r.checkpoint||p_checkpoint;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'string' or (p_checkpoint->>v_key)!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'INVALID_INPUT';end if;
 end loop;
 if p_checkpoint ? 'requiredProductIds' and (jsonb_typeof(p_checkpoint->'requiredProductIds') is distinct from 'array' or v_data->>'deliveryStarted' is distinct from 'true') then raise exception 'INVALID_INPUT';end if;
 if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and p_checkpoint ? 'taskVersion' and (p_checkpoint->>'taskVersion')::integer is distinct from r.task_version then raise exception 'CONFLICT';end if;
 foreach v_key in array array['modelStarted','deliveryStarted'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'boolean' or (coalesce((r.checkpoint->>v_key)::boolean,false) and p_checkpoint->>v_key<>'true')) then raise exception 'INVALID_INPUT';end if;
 end loop;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId','requiredProductIds'] loop
   if r.checkpoint ? v_key and p_checkpoint ? v_key and r.checkpoint->v_key is distinct from p_checkpoint->v_key then raise exception 'CONFLICT';end if;
 end loop;
 if v_data ? 'taskId' then
   select * into v_task from public.agent_tasks where id=(v_data->>'taskId')::uuid and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='merchant-order-task-'||r.id;
   if not found or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.state='canceled' then raise exception 'CONFLICT';end if;
   if v_data ? 'taskVersion' and (v_data->>'taskVersion')::integer<>v_task.version then raise exception 'CONFLICT';end if;
   r.task_id:=v_task.id;r.task_version:=v_task.version;v_data:=v_data||jsonb_build_object('taskVersion',v_task.version);
 end if;
 if coalesce((v_data->>'modelStarted')::boolean,false) then
   if v_task.id is null or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready' then raise exception 'CONFLICT';end if;
 end if;
 v_ready:=ambassadors_local_merchant.ready_reasoning(r);
 if v_data ? 'reasoningReceiptId' and (v_data->>'reasoningReceiptId')::uuid is distinct from v_ready then raise exception 'CONFLICT';end if;
 if coalesce((v_data->>'deliveryStarted')::boolean,false) then
   if v_ready is null or not(v_data ? 'reasoningReceiptId') then raise exception 'CONFLICT';end if;
   select jsonb_agg(x.value->>'productId' order by x.n) into v_required from ambassadors_local_reasoning.receipts rr,
     lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=v_ready and x.n<=3;
   if jsonb_typeof(v_required) is distinct from 'array' or jsonb_array_length(v_required) not between 1 and 3 or v_data->'requiredProductIds' is distinct from v_required then raise exception 'CONFLICT';end if;
 end if;
 if v_data ? 'deliveryReceiptId' and not exists(select 1 from ambassadors_local_telegram.receipts where id=(v_data->>'deliveryReceiptId')::uuid and org_id=r.org_id and customer_id=r.customer_id
   and task_id=r.task_id and task_version=r.task_version and idempotency_key='merchant-order-send-'||r.id and contact_id=r.contact_id and contact_revision=r.contact_revision and contact_purpose=r.contact_purpose) then raise exception 'CONFLICT';end if;
 update ambassadors_local_merchant.notifications set checkpoint=v_data,task_id=r.task_id,task_version=r.task_version,
   reasoning_receipt_id=case when v_data ? 'reasoningReceiptId' then (v_data->>'reasoningReceiptId')::uuid else null end,
   delivery_receipt_id=case when v_data ? 'deliveryReceiptId' then (v_data->>'deliveryReceiptId')::uuid else null end,
   step=case when coalesce((v_data->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((v_data->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end,
   version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_merchant.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_merchant_order_finish(p_id uuid,p_owner uuid,p_fence bigint,p_state text,p_reason text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_state text;v_parent uuid;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','MESSAGING_DISABLED','PROMOTIONS_DISABLED','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','WORKFLOW_DISABLED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_merchant.owned(p_id,p_owner,p_fence);v_state:=p_state;
 if ambassadors_local_merchant.delivery_proven(r) then
   v_state:='accepted';v_parent:=ambassadors_local_merchant.delivery_reference(r);
 elsif exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='failed') then v_state:='failed';
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_merchant.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_merchant.notifications set state=v_state,step='done',reason_code=case when v_state='accepted' then null else p_reason end,
   delivery_receipt_id=coalesce(v_parent,delivery_receipt_id),owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_merchant.dto(r);
end $$;
create or replace function public.ambassadors_local_merchant_order_confirmation_reserve(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;q ambassadors_local_merchant.reservations%rowtype;v_guard jsonb;v_contact jsonb;v_new boolean:=false;begin
 v_guard:=public.ambassadors_local_merchant_order_guard(p_id,p_owner,p_fence);
 select * into r from ambassadors_local_merchant.notifications where id=p_id;
 if r.workflow_id not in ('purchase_confirmation','shipment_delay_update') then raise exception 'INVALID_INPUT';end if;
 select * into q from ambassadors_local_merchant.reservations where notification_id=p_id;
 if r.state='running' and q.id is null then
  v_contact:=public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,'transactional',r.contact_id,r.contact_revision);
  if v_contact is null then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_merchant.reservations(notification_id,owner,fence,chat_hash,fingerprint)
   values(p_id,p_owner,p_fence,encode(public.digest(v_contact->>'chatId','sha256'),'hex'),encode(public.digest((case when r.workflow_id='shipment_delay_update' then jsonb_build_array(r.id,r.purchase_fact_id,r.customer_id,r.workflow_id,r.source_delay_id,r.expires_at,r.contact_id,r.contact_revision,r.contact_purpose,r.bot_digest,v_contact->>'chatId')
     else jsonb_build_array(r.id,r.purchase_fact_id,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose,r.bot_digest,v_contact->>'chatId') end)::text,'sha256'),'hex')) returning * into q;
  update ambassadors_local_merchant.notifications set checkpoint=checkpoint||'{"deliveryStarted":true}',step='delivery',version=version+1,updated_at=clock_timestamp() where id=p_id returning * into r;
  v_new:=true;
 end if;
 return ambassadors_local_merchant.claim_dto(r,p_owner)||jsonb_build_object('reservationId',q.id,'newlyReserved',v_new);
end $$;
create or replace function public.ambassadors_local_merchant_order_confirmation_settle(p_id uuid,p_owner uuid,p_fence bigint,p_reservation uuid,p_status text,p_message_id text,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare q ambassadors_local_merchant.reservations%rowtype;e ambassadors_local_merchant.evidence%rowtype;r ambassadors_local_merchant.notifications%rowtype;begin
 if p_status is null or p_status not in ('accepted','failed','unknown') or p_owner is null or p_fence is null or p_reservation is null then raise exception 'INVALID_INPUT';end if;
 if (p_status='accepted' and (p_message_id is null or p_message_id!~'^[1-9][0-9]{0,19}$' or p_error_code is not null))
  or (p_status<>'accepted' and (p_message_id is not null or p_error_code is null or p_error_code not in ('CONTACT_CHANGED','CONSENT_REQUIRED','TRANSPORT_DISABLED','WORKFLOW_DISABLED','REQUEST_EXPIRED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN'))) then raise exception 'INVALID_INPUT';end if;
 select * into r from ambassadors_local_merchant.notifications where id=p_id;
 if not found or r.workflow_id not in ('purchase_confirmation','shipment_delay_update') then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-confirmation-evidence:'||p_id::text,0));
 select * into q from ambassadors_local_merchant.reservations where id=p_reservation and notification_id=p_id;
 if not found or q.owner<>p_owner or q.fence<>p_fence then raise exception 'CONFLICT';end if;
 if exists(select 1 from ambassadors_local_merchant.evidence where reservation_id=q.id and status in ('accepted','failed') and status<>p_status) then raise exception 'CONFLICT';end if;
 select * into e from ambassadors_local_merchant.evidence where reservation_id=q.id and status=p_status;
 if found then if e.message_id is distinct from p_message_id or e.error_code is distinct from p_error_code then raise exception 'CONFLICT';end if;
 else insert into ambassadors_local_merchant.evidence(reservation_id,status,message_id,error_code) values(q.id,p_status,p_message_id,p_error_code);end if;
 -- Original owner evidence survives lease expiry. It never advances or renews the notification.
 select * into r from ambassadors_local_merchant.notifications where id=p_id;return ambassadors_local_merchant.dto(r);
end $$;
create or replace function public.ambassadors_local_merchant_order_reply_sources(p_bot_digest text,p_chat_hash text,p_message_id text)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('kind',case when n.workflow_id='shipment_delay_update' then 'merchant_shipment_delay_update' else 'merchant_order_confirmation' end,'id',q.id,'reference_id',case when n.workflow_id='shipment_delay_update' then n.source_delay_id::text else n.purchase_fact_id::text end,
 'customer_id',n.customer_id,'contact_id',n.contact_id,'contact_revision',n.contact_revision,'contact_purpose',n.contact_purpose)),'[]'::jsonb)
 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.notifications n on n.id=q.notification_id
 join ambassadors_local_merchant.evidence e on e.reservation_id=q.id and e.status='accepted'
 where n.org_id='northline' and n.workflow_id in ('purchase_confirmation','shipment_delay_update') and n.bot_digest=p_bot_digest and q.chat_hash=p_chat_hash and e.message_id=p_message_id;
$$;
revoke all on all functions in schema ambassadors_local_merchant from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_merchant to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and (proname like 'ambassadors_local_merchant_order_%' or proname in ('ambassadors_local_zapier_order_event','ambassadors_local_zapier_shipment_delay_event')) loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-zapier-order-events.sql

-- BEGIN PORTED local-recommendation-preview.sql
create or replace function public.ambassadors_local_recommendation_preview_get(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare snapshot record;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED'; end if;
  -- One statement observes the profile and applicable confirmed preferences together.
  select c.id,c.consented,a.status as agent_status,
    jsonb_build_object('id',c.id,'name',c.name,'segment',c.segment,
      'preferredStyles',to_jsonb(c.preferred_styles),'preferredColors',to_jsonb(c.preferred_colors),
      'size',c.size,'budgetCents',c.budget_cents,'consented',c.consented)
      ||case when c.last_purchased is null then '{}'::jsonb else jsonb_build_object('lastPurchased',c.last_purchased) end as customer,
    coalesce(x.revision,0) as profile_revision,a.brain_revision,
    coalesce((select jsonb_agg(jsonb_build_object('key',m.memory_key,'value',m.value_json) order by m.memory_key)
      from public.agent_memories m where m.org_id=p_org and m.customer_agent_id=a.id and m.customer_id=c.id
        and m.memory_consent_id=consent.id and m.status='active'
        and m.memory_key in ('preferred_styles','preferred_colors')),'[]'::jsonb) as memories,
    coalesce((select jsonb_agg(jsonb_build_object('orderId',h.id,'productId',h.product_id,'productName',h.product_name,
      'totalCents',h.total_cents,'purchasedAt',h.created_at) order by h.created_at desc)
      from (select o.id,o.product_id,p.name as product_name,o.total_cents,o.created_at
        from public.orders o join public.products p on p.id=o.product_id
        where o.org_id=p_org and o.customer_id=c.id and o.status='simulated_completed'
        order by o.created_at desc limit 5) h),'[]'::jsonb) as history
    into snapshot
    from public.customers c
    left join ambassadors_local_context.profiles x on x.org_id=p_org and x.customer_id=c.id
    left join public.customer_agents a on a.org_id=p_org and a.customer_id=c.id
    left join lateral (select mc.id from public.agent_memory_consents mc
      where mc.org_id=p_org and mc.customer_agent_id=a.id and mc.customer_id=c.id
        and mc.purpose='recommendations' and mc.revoked_at is null and mc.expires_at>statement_timestamp()
      order by mc.created_at desc,mc.id desc limit 1) consent on true
    where c.org_id=p_org and c.id=p_customer;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not snapshot.consented or snapshot.agent_status is not null and snapshot.agent_status<>'active' then raise exception 'UNAUTHORIZED'; end if;
  return jsonb_build_object('customer',snapshot.customer,'profileRevision',snapshot.profile_revision,
    'brainRevision',snapshot.brain_revision,'memories',snapshot.memories,'purchaseHistory',snapshot.history);
end $$;
revoke all on function public.ambassadors_local_recommendation_preview_get(text,text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_recommendation_preview_get(text,text,text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-recommendation-preview.sql

-- BEGIN PORTED local-customer-experiences.sql
create schema if not exists ambassadors_local_customer_experiences;
revoke all on schema ambassadors_local_customer_experiences from public,anon,authenticated;
grant usage on schema ambassadors_local_customer_experiences to service_role;
create table if not exists ambassadors_local_customer_experiences.commands(
 id uuid primary key default gen_random_uuid(),org_id text not null,actor_id text not null check(actor_id in ('operator_demo','manager_demo')),
 customer_id text not null references public.customers(id) on delete cascade,idempotency_key text not null,
 feedback_revision integer,brain_revision bigint,memory_consent_id uuid,
 bot_digest text,contact_id uuid,contact_revision integer,contact_purpose text,
 state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
 step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
 version integer not null default 1 check(version>0),attempt integer not null default 0 check(attempt>=0),
 reason_code text check(reason_code in ('CONSENT_REQUIRED','PROMOTIONS_DISABLED','CONTACT_UNAVAILABLE','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')),
 task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,
 checkpoint jsonb not null default '{}',owner uuid,fence bigint not null default 0,lease_until timestamptz,
 checked_at timestamptz not null default '-infinity',created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null default clock_timestamp()+interval '15 minutes',unique(org_id,actor_id,idempotency_key)
);
alter table ambassadors_local_customer_experiences.commands enable row level security;
revoke all on ambassadors_local_customer_experiences.commands from public,anon,authenticated;
grant select,insert,update on ambassadors_local_customer_experiences.commands to service_role;
do $$ begin
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_customer_experiences' and tablename='commands' and policyname='service_only') then
  create policy service_only on ambassadors_local_customer_experiences.commands for all to service_role using(true) with check(true);
 end if;
end $$;
create or replace function ambassadors_local_customer_experiences.ready_reasoning(r ambassadors_local_customer_experiences.commands)
returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select rr.id from ambassadors_local_reasoning.receipts rr where rr.org_id=r.org_id and rr.customer_id=r.customer_id and rr.task_id=r.task_id
  and rr.task_version=r.task_version and rr.brain_revision=r.brain_revision and rr.idempotency_key='customer-experience-model-'||r.id
  and rr.status='ready' and rr.result_json is not null limit 1;
$$;
create or replace function ambassadors_local_customer_experiences.delivery_proven(r ambassadors_local_customer_experiences.commands)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
   and r.checkpoint->'requiredProductIds'=(select jsonb_agg(x.value->>'productId' order by x.n) from ambassadors_local_reasoning.receipts rr,lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=r.reasoning_receipt_id and x.n<=3)
   and r.reasoning_receipt_id is not null and r.reasoning_receipt_id=ambassadors_local_customer_experiences.ready_reasoning(r)
   and exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id
    and p.task_version=r.task_version and p.idempotency_key='customer-experience-send-'||r.id and p.message_id is not null
    and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
    and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id
        and c.task_id=r.task_id and c.task_version=r.task_version and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null
        and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
        and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision
        and c.idempotency_key='telegram-card-'||encode(public.digest(convert_to(p.id::text,'UTF8')||decode('00','hex')||convert_to(c.product_id,'UTF8'),'sha256'),'hex')))),false);
$$;
create or replace function ambassadors_local_customer_experiences.effective_outcome(r ambassadors_local_customer_experiences.commands)
returns text language sql stable security invoker set search_path=pg_catalog as $$
 select case when ambassadors_local_customer_experiences.delivery_proven(r) then 'accepted'
 when not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) and exists(select 1 from ambassadors_local_reasoning.receipts q
  where q.org_id=r.org_id and q.customer_id=r.customer_id and q.task_id=r.task_id and q.task_version=r.task_version and q.brain_revision=r.brain_revision
   and q.idempotency_key='customer-experience-model-'||r.id and q.status='failed') then 'failed'
 when r.reasoning_receipt_id=ambassadors_local_customer_experiences.ready_reasoning(r) and exists(
  select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id and p.task_version=r.task_version
   and p.idempotency_key='customer-experience-send-'||r.id and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
   and ((p.status='failed' and p.message_id is null and not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id))
    or (p.message_id is not null and jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
     and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') x(product_id) where not exists(
      select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id and c.task_id=r.task_id and c.task_version=r.task_version
       and c.chat_hash=p.chat_hash and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.product_id=x.product_id
       and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision
        and c.idempotency_key='telegram-card-'||encode(public.digest(convert_to(p.id::text,'UTF8')||decode('00','hex')||convert_to(c.product_id,'UTF8'),'sha256'),'hex')
       and ((c.status='accepted' and c.message_id is not null) or (c.status='failed' and c.message_id is null))))
     and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.product_id in(select jsonb_array_elements_text(r.checkpoint->'requiredProductIds')) and c.status='failed')))) then 'failed' else null end;
$$;
create or replace function ambassadors_local_customer_experiences.accepted_at(r ambassadors_local_customer_experiences.commands)
returns timestamptz language sql stable security invoker set search_path=pg_catalog as $$
 select max(c.updated_at) from ambassadors_local_telegram.receipts p join ambassadors_local_telegram.children c on c.parent_id=p.id
 where ambassadors_local_customer_experiences.delivery_proven(r) and p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id and p.task_version=r.task_version
  and p.idempotency_key='customer-experience-send-'||r.id and c.product_id in(select jsonb_array_elements_text(r.checkpoint->'requiredProductIds'))
  and c.org_id=r.org_id and c.customer_id=r.customer_id and c.task_id=r.task_id and c.task_version=r.task_version
  and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
  and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision
  and c.idempotency_key='telegram-card-'||encode(public.digest(convert_to(p.id::text,'UTF8')||decode('00','hex')||convert_to(c.product_id,'UTF8'),'sha256'),'hex')
  and c.status='accepted' and c.message_id is not null;
$$;
create or replace function ambassadors_local_customer_experiences.dto(r ambassadors_local_customer_experiences.commands)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'customerName',(select name from public.customers where id=r.customer_id and org_id=r.org_id),
  'state',r.state,'step',r.step,'version',r.version,'attempt',r.attempt,'reasonCode',r.reason_code,'effectiveOutcome',ambassadors_local_customer_experiences.effective_outcome(r),
  'taskId',r.task_id,'taskVersion',r.task_version,'reasoningReceiptId',r.reasoning_receipt_id,'deliveryReceiptId',r.delivery_receipt_id,
  'createdAt',r.created_at,'updatedAt',r.updated_at,'expiresAt',r.expires_at);
$$;
create or replace function ambassadors_local_customer_experiences.claim_dto(r ambassadors_local_customer_experiences.commands,p_owner uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('command',ambassadors_local_customer_experiences.dto(r),'owner',p_owner,'fence',r.fence,'leaseExpiresAt',r.lease_until,
  'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'botDigest',r.bot_digest,
  'taskKey','customer-experience-task-'||r.id,'reasoningKey','customer-experience-model-'||r.id,'deliveryKey','customer-experience-send-'||r.id,'checkpoint',r.checkpoint);
$$;
create or replace function public.ambassadors_local_customer_experience_enqueue(p_org text,p_actor text,p_customer text,p_key text,p_transport_enabled boolean,p_bot_digest text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_customer public.customers%rowtype;v_reason text;v_contact jsonb;v_agent uuid;v_brain bigint;v_feedback integer;v_memory uuid;v_active uuid;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or p_customer='' or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key) or p_transport_enabled is null
  or (p_bot_digest is not null and p_bot_digest !~ '^[a-f0-9]{64}$') then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-experience:'||p_org||':'||p_actor||':'||p_key,0));
 select * into r from ambassadors_local_customer_experiences.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if r.customer_id<>p_customer then raise exception 'CONFLICT';end if;return ambassadors_local_customer_experiences.dto(r);end if;
 select * into v_customer from public.customers where id=p_customer and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 -- Never acquire another command row lock while holding the customer lock: workers lock command then customer.
 select id into v_active from ambassadors_local_customer_experiences.commands x where x.org_id=p_org and x.customer_id=p_customer
  and (x.state in ('queued','running') or (x.state='needs_attention' and ambassadors_local_customer_experiences.effective_outcome(x) is null)) order by created_at,id limit 1;
 if found then raise exception using message='CONFLICT',detail=jsonb_build_object('reason','CUSTOMER_EXPERIENCE_ACTIVE','commandId',v_active)::text;end if;
 if not v_customer.consented then v_reason:='CONSENT_REQUIRED';
 elsif coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive')<>'proactive' then v_reason:='PROMOTIONS_DISABLED';
 elsif not p_transport_enabled or p_bot_digest is null or not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=p_bot_digest) then v_reason:='TRANSPORT_DISABLED';
 else
  v_contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_customer,p_bot_digest,'proactive');
  if v_contact is null then v_reason:='CONTACT_UNAVAILABLE';
  else
   v_agent:=public.ambassadors_resolve_customer_agent(p_org,p_customer);
   select brain_revision into v_brain from public.customer_agents where id=v_agent and org_id=p_org for update;
   select coalesce((select revision from ambassadors_local_feedback.revisions where org_id=p_org and customer_id=p_customer),0) into v_feedback;
   select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=p_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  end if;
 end if;
 insert into ambassadors_local_customer_experiences.commands(org_id,actor_id,customer_id,idempotency_key,feedback_revision,brain_revision,memory_consent_id,
  bot_digest,contact_id,contact_revision,contact_purpose,state,step,reason_code)
 values(p_org,p_actor,p_customer,p_key,v_feedback,v_brain,v_memory,p_bot_digest,(v_contact->>'id')::uuid,(v_contact->>'revision')::integer,v_contact->>'purpose',
  case when v_reason is null then 'queued' else 'skipped' end,case when v_reason is null then 'queued' else 'done' end,v_reason) returning * into r;
 perform public.ambassadors_emit_event(p_org,null,'customer_experience_'||r.state,case when p_actor='manager_demo' then 'manager' else 'operator' end,'ok','customer_experience',null,null,
  'Staff submitted a durable customer experience.',jsonb_build_object('workflowId','customer_experience','commandId',r.id,'customerId',r.customer_id,'state',r.state));
 return ambassadors_local_customer_experiences.dto(r);
end $$;
create or replace function ambassadors_local_customer_experiences.policy(r ambassadors_local_customer_experiences.commands)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_brain bigint;v_memory uuid;v_revision integer;v_task public.agent_tasks%rowtype;begin
 if r.expires_at is null or r.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;
 if not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=r.bot_digest) then return 'TRANSPORT_DISABLED';end if;
 if not exists(select 1 from public.customers where id=r.customer_id and org_id=r.org_id and consented) then return 'CONSENT_REQUIRED';end if;
 if coalesce((select message_preference from ambassadors_local_context.profiles where org_id=r.org_id and customer_id=r.customer_id),'proactive')<>'proactive' then return 'PROMOTIONS_DISABLED';end if;
 if public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,'proactive',r.contact_id,r.contact_revision) is null then return 'CONTACT_CHANGED';end if;
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=r.customer_id and org_id=r.org_id),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status='active';
 if v_brain is null or v_brain<>r.brain_revision or v_revision<>r.feedback_revision then return 'STALE_RECOMMENDATION';end if;
 select id into v_memory from public.agent_memory_consents where org_id=r.org_id and customer_id=r.customer_id and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 if r.memory_consent_id is distinct from v_memory then return 'STALE_RECOMMENDATION';end if;
 if r.task_id is not null then
   select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-task-'||r.id;
   if not found or v_task.state='canceled' or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id then return 'STALE_RECOMMENDATION';end if;
   if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and (v_task.version is distinct from r.task_version or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return 'STALE_RECOMMENDATION';end if;
 end if;
 return null;
end $$;
create or replace function public.ambassadors_local_customer_experience_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_ready uuid;v_parent uuid;v_reason text;begin
 if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 600 then raise exception 'INVALID_INPUT';end if;
 -- Reconcile old evidence before selecting new work. Late proof is historical truth even after policy changes.
 for r in select * from ambassadors_local_customer_experiences.commands where (state='running' and lease_until<clock_timestamp()) or state='needs_attention'
   order by checked_at,created_at limit 20 for no key update skip locked loop
   if ambassadors_local_customer_experiences.delivery_proven(r) then
     select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-send-'||r.id;
     update ambassadors_local_customer_experiences.commands set state='accepted',step='done',delivery_receipt_id=v_parent,reason_code=null,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif r.state='running' then
     v_ready:=ambassadors_local_customer_experiences.ready_reasoning(r);
     v_reason:=ambassadors_local_customer_experiences.policy(r);
     if coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and v_ready is null) then
       update ambassadors_local_customer_experiences.commands set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     elsif v_reason is not null then
       update ambassadors_local_customer_experiences.commands set state='skipped',step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     else
       update ambassadors_local_customer_experiences.commands set state='queued',owner=null,lease_until=null,reasoning_receipt_id=coalesce(v_ready,reasoning_receipt_id),
         checkpoint=case when v_ready is null then checkpoint else checkpoint||jsonb_build_object('reasoningReceiptId',v_ready) end,
         version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     end if;
   elsif coalesce((r.checkpoint->>'modelStarted')::boolean,false) and not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false)
     and ambassadors_local_customer_experiences.ready_reasoning(r) is not null and ambassadors_local_customer_experiences.policy(r) is null then
     v_ready:=ambassadors_local_customer_experiences.ready_reasoning(r);
     update ambassadors_local_customer_experiences.commands set state='queued',step='reasoning',reason_code=null,reasoning_receipt_id=v_ready,checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',v_ready),
       version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   else update ambassadors_local_customer_experiences.commands set checked_at=clock_timestamp() where id=r.id;end if;
 end loop;
 select * into r from ambassadors_local_customer_experiences.commands where state='queued' order by created_at,id limit 1 for no key update skip locked;
 if not found then return null;end if;
 update ambassadors_local_customer_experiences.commands set state='running',step=case when step='queued' then 'preparing' else step end,
   owner=p_owner,fence=fence+1,attempt=attempt+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_customer_experiences.claim_dto(r,p_owner);
end $$;
create or replace function ambassadors_local_customer_experiences.owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_customer_experiences.commands language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;begin
 select * into r from ambassadors_local_customer_experiences.commands where id=p_id for no key update;
 if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until is null or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 return r;
end $$;
create or replace function public.ambassadors_local_customer_experience_guard(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_reason text;begin
 r:=ambassadors_local_customer_experiences.owned(p_id,p_owner,p_fence);
 perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
 v_reason:=ambassadors_local_customer_experiences.policy(r);
 if v_reason is not null then
   update ambassadors_local_customer_experiences.commands set state=case when coalesce((checkpoint->>'modelStarted')::boolean,false) or coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'needs_attention' else 'skipped' end,
     step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 else update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=r.id returning * into r;end if;
 return ambassadors_local_customer_experiences.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_customer_experience_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_checkpoint jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_guard jsonb;v_data jsonb;v_task public.agent_tasks%rowtype;v_ready uuid;v_required jsonb;v_key text;begin
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' or (p_checkpoint-array['taskId','taskVersion','reasoningReceiptId','deliveryReceiptId','requiredProductIds','modelStarted','deliveryStarted'])<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 v_guard:=public.ambassadors_local_customer_experience_guard(p_id,p_owner,p_fence);
 if v_guard->'command'->>'state'<>'running' then return v_guard;end if;
 r:=ambassadors_local_customer_experiences.owned(p_id,p_owner,p_fence);v_data:=r.checkpoint||p_checkpoint;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'string' or (p_checkpoint->>v_key)!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'INVALID_INPUT';end if;
 end loop;
 if p_checkpoint ? 'requiredProductIds' and (jsonb_typeof(p_checkpoint->'requiredProductIds') is distinct from 'array' or v_data->>'deliveryStarted' is distinct from 'true') then raise exception 'INVALID_INPUT';end if;
 if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and p_checkpoint ? 'taskVersion' and (p_checkpoint->>'taskVersion')::integer is distinct from r.task_version then raise exception 'CONFLICT';end if;
 foreach v_key in array array['modelStarted','deliveryStarted'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'boolean' or (coalesce((r.checkpoint->>v_key)::boolean,false) and p_checkpoint->>v_key<>'true')) then raise exception 'INVALID_INPUT';end if;
 end loop;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId','requiredProductIds'] loop
   if r.checkpoint ? v_key and p_checkpoint ? v_key and r.checkpoint->v_key is distinct from p_checkpoint->v_key then raise exception 'CONFLICT';end if;
 end loop;
 if v_data ? 'taskId' then
   select * into v_task from public.agent_tasks where id=(v_data->>'taskId')::uuid and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-task-'||r.id;
   if not found or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.state='canceled' then raise exception 'CONFLICT';end if;
   if v_data ? 'taskVersion' and (v_data->>'taskVersion')::integer<>v_task.version then raise exception 'CONFLICT';end if;
   r.task_id:=v_task.id;r.task_version:=v_task.version;v_data:=v_data||jsonb_build_object('taskVersion',v_task.version);
 end if;
 if coalesce((v_data->>'modelStarted')::boolean,false) then
   if v_task.id is null or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready' then raise exception 'CONFLICT';end if;
 end if;
 v_ready:=ambassadors_local_customer_experiences.ready_reasoning(r);
 if v_data ? 'reasoningReceiptId' and (v_data->>'reasoningReceiptId')::uuid is distinct from v_ready then raise exception 'CONFLICT';end if;
 if coalesce((v_data->>'deliveryStarted')::boolean,false) then
   if v_ready is null or not(v_data ? 'reasoningReceiptId') then raise exception 'CONFLICT';end if;
   select jsonb_agg(x.value->>'productId' order by x.n) into v_required from ambassadors_local_reasoning.receipts rr,
     lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=v_ready and x.n<=3;
   if jsonb_typeof(v_required) is distinct from 'array' or jsonb_array_length(v_required) not between 1 and 3 or v_data->'requiredProductIds' is distinct from v_required then raise exception 'CONFLICT';end if;
 end if;
 if v_data ? 'deliveryReceiptId' and not exists(select 1 from ambassadors_local_telegram.receipts where id=(v_data->>'deliveryReceiptId')::uuid and org_id=r.org_id and customer_id=r.customer_id
   and task_id=r.task_id and task_version=r.task_version and idempotency_key='customer-experience-send-'||r.id and contact_id=r.contact_id and contact_revision=r.contact_revision and contact_purpose=r.contact_purpose) then raise exception 'CONFLICT';end if;
 update ambassadors_local_customer_experiences.commands set checkpoint=v_data,task_id=r.task_id,task_version=r.task_version,
   reasoning_receipt_id=case when v_data ? 'reasoningReceiptId' then (v_data->>'reasoningReceiptId')::uuid else null end,
   delivery_receipt_id=case when v_data ? 'deliveryReceiptId' then (v_data->>'deliveryReceiptId')::uuid else null end,
   step=case when coalesce((v_data->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((v_data->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end,
   version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_customer_experiences.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_customer_experience_finish(p_id uuid,p_owner uuid,p_fence bigint,p_state text,p_reason text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_state text;v_parent uuid;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','PROMOTIONS_DISABLED','CONTACT_UNAVAILABLE','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_customer_experiences.owned(p_id,p_owner,p_fence);v_state:=p_state;
 if ambassadors_local_customer_experiences.delivery_proven(r) then
   v_state:='accepted';select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-send-'||r.id;
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_customer_experiences.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_customer_experiences.commands set state=v_state,step='done',reason_code=case when v_state='accepted' then null else p_reason end,
   delivery_receipt_id=coalesce(v_parent,delivery_receipt_id),owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_customer_experiences.dto(r);
end $$;
create or replace function public.ambassadors_local_customer_experience_list(p_org text,p_actor text,p_customer text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_customer is not null and not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 with matching as materialized(select * from ambassadors_local_customer_experiences.commands where org_id=p_org and (p_customer is null or customer_id=p_customer)),
 limited as(select * from matching order by created_at desc,id limit 50)
 select jsonb_build_object('customerId',p_customer,'commands',coalesce((select jsonb_agg(ambassadors_local_customer_experiences.dto(r) order by r.created_at desc,r.id) from limited r),'[]'::jsonb),
  'total',(select count(*) from matching),'limit',50) into v_result;return v_result;
end $$;
create or replace function public.ambassadors_local_customer_experience_get(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select * into r from ambassadors_local_customer_experiences.commands where org_id=p_org and id=p_id;
 if not found then raise exception 'NOT_FOUND';end if;return ambassadors_local_customer_experiences.dto(r);
end $$;
revoke all on all functions in schema ambassadors_local_customer_experiences from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_customer_experiences to service_role;
do $$ declare f regprocedure;begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_local_customer_experience_%' loop
  execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-customer-experiences.sql

-- BEGIN PORTED local-queued-campaigns.sql
create schema if not exists ambassadors_local_queued_campaigns;
revoke all on schema ambassadors_local_queued_campaigns from public,anon,authenticated;
grant usage on schema ambassadors_local_queued_campaigns to service_role;
create table if not exists ambassadors_local_queued_campaigns.campaigns(
 id uuid primary key,org_id text not null references public.organizations(id),actor_id text not null check(actor_id in ('operator_demo','manager_demo')),
 idempotency_key text not null,name text not null,fingerprint text not null,receipt jsonb not null,created_at timestamptz not null,
 unique(org_id,actor_id,idempotency_key)
);
create table if not exists ambassadors_local_queued_campaigns.members(
 campaign_id uuid not null references ambassadors_local_queued_campaigns.campaigns(id) on delete restrict,
 customer_id text not null references public.customers(id) on delete restrict,
 command_id uuid not null unique references ambassadors_local_customer_experiences.commands(id) on delete restrict,
 primary key(campaign_id,customer_id)
);
do $$ declare t text;begin foreach t in array array['campaigns','members'] loop
 execute format('alter table ambassadors_local_queued_campaigns.%I enable row level security',t);
 execute format('revoke all on ambassadors_local_queued_campaigns.%I from public,anon,authenticated,service_role',t);
 execute format('grant select,insert on ambassadors_local_queued_campaigns.%I to service_role',t);
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_queued_campaigns' and tablename=t and policyname='service_only') then
  execute format('create policy service_only on ambassadors_local_queued_campaigns.%I for all to service_role using(true) with check(true)',t);
 end if;
 execute format('drop trigger if exists queued_campaign_immutable on ambassadors_local_queued_campaigns.%I',t);
 execute format('create trigger queued_campaign_immutable before update or delete on ambassadors_local_queued_campaigns.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
end loop;end $$;
create or replace function ambassadors_local_queued_campaigns.member_key(p_campaign uuid,p_customer text)
returns text language sql immutable security invoker set search_path=pg_catalog as $$
 select 'queued-campaign-'||p_campaign::text||'-'||encode(public.digest(convert_to(p_customer,'UTF8'),'sha256'),'hex');
$$;
create or replace function ambassadors_local_queued_campaigns.snapshot(p ambassadors_local_queued_campaigns.campaigns)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare row record;v_recipients jsonb:='[]';v_members jsonb:='[]';v_expected jsonb;begin
 for row in select m.customer_id,m.command_id,c as command from ambassadors_local_queued_campaigns.members m
  left join ambassadors_local_customer_experiences.commands c on c.id=m.command_id where m.campaign_id=p.id order by m.customer_id collate "C" loop
  if (row.command).id is null or (row.command).id is distinct from row.command_id or (row.command).customer_id is distinct from row.customer_id
   or (row.command).org_id is distinct from p.org_id or (row.command).actor_id is distinct from p.actor_id
   or (row.command).idempotency_key is distinct from ambassadors_local_queued_campaigns.member_key(p.id,row.customer_id) then raise exception 'INTERNAL_ERROR';end if;
  v_recipients:=v_recipients||jsonb_build_array(jsonb_build_object('customerId',row.customer_id,'commandId',row.command_id));
  v_members:=v_members||jsonb_build_array(ambassadors_local_customer_experiences.dto(row.command));
 end loop;
 v_expected:=jsonb_build_object('id',p.id,'name',p.name,'recipients',v_recipients);
 if jsonb_array_length(v_recipients) not between 1 and 10 or jsonb_typeof(p.receipt) is distinct from 'object'
  or p.receipt-'createdAt' is distinct from v_expected or p.receipt->>'createdAt' is null
  or (p.receipt->>'createdAt')::timestamptz is distinct from p.created_at then raise exception 'INTERNAL_ERROR';end if;
 return jsonb_build_object('receipt',p.receipt,'members',v_members);
end $$;
create or replace function public.ambassadors_local_queued_campaign_enqueue(p_org text,p_actor text,p_name text,p_customers text[],p_key text,p_transport_enabled boolean,p_bot_digest text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare p ambassadors_local_queued_campaigns.campaigns%rowtype;v_id uuid:=gen_random_uuid();v_customers text[];v_customer text;v_child jsonb;v_mapping jsonb:='[]';v_receipt jsonb;v_fingerprint text;v_created timestamptz;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_name is null or length(trim(p_name)) not between 1 and 120 or p_name ~ '[[:cntrl:]]' or p_customers is null or cardinality(p_customers) not between 1 and 10
  or exists(select 1 from unnest(p_customers) c where c is null or length(c) not between 1 and 120 or c<>trim(c) or c ~ '[[:cntrl:]]')
  or (select count(distinct c) from unnest(p_customers) c)<>cardinality(p_customers)
  or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key) then raise exception 'INVALID_INPUT';end if;
 select array_agg(c order by c collate "C") into v_customers from unnest(p_customers) c;
 v_fingerprint:=encode(public.digest(jsonb_build_object('name',trim(p_name),'customerIds',to_jsonb(v_customers))::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('queued-campaign:'||p_org||':'||p_actor||':'||p_key,0));
 select * into p from ambassadors_local_queued_campaigns.campaigns where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if p.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return p.receipt;end if;
 if p_transport_enabled is null or (p_bot_digest is not null and p_bot_digest !~ '^[a-f0-9]{64}$') then raise exception 'INVALID_INPUT';end if;
 if (select count(*) from public.customers where org_id=p_org and id=any(v_customers))<>cardinality(v_customers) then raise exception 'NOT_FOUND';end if;
 -- Canonical enqueue owns advisory -> customer locks. Never prelock command rows.
 foreach v_customer in array v_customers loop
  v_child:=public.ambassadors_local_customer_experience_enqueue(p_org,p_actor,v_customer,ambassadors_local_queued_campaigns.member_key(v_id,v_customer),p_transport_enabled,p_bot_digest);
  if v_child->>'customerId' is distinct from v_customer or v_child->>'id' is null then raise exception 'INTERNAL_ERROR';end if;
  v_mapping:=v_mapping||jsonb_build_array(jsonb_build_object('customerId',v_customer,'commandId',v_child->>'id'));
 end loop;
 v_created:=clock_timestamp();v_receipt:=jsonb_build_object('id',v_id,'name',trim(p_name),'createdAt',v_created,'recipients',v_mapping);
 insert into ambassadors_local_queued_campaigns.campaigns(id,org_id,actor_id,idempotency_key,name,fingerprint,receipt,created_at)
  values(v_id,p_org,p_actor,p_key,trim(p_name),v_fingerprint,v_receipt,v_created);
 insert into ambassadors_local_queued_campaigns.members(campaign_id,customer_id,command_id)
  select v_id,x->>'customerId',(x->>'commandId')::uuid from jsonb_array_elements(v_mapping) x;
 perform public.ambassadors_emit_event(p_org,null,'queued_campaign_created',case when p_actor='manager_demo' then 'manager' else 'operator' end,'ok','queued_campaign',null,null,
  'Staff queued a campaign.',jsonb_build_object('campaignId',v_id,'recipientCount',cardinality(v_customers)));
 return v_receipt;
end $$;
create or replace function public.ambassadors_local_queued_campaign_get(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare p ambassadors_local_queued_campaigns.campaigns%rowtype;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_id is null then raise exception 'INVALID_INPUT';end if;
 select * into p from ambassadors_local_queued_campaigns.campaigns where id=p_id and org_id=p_org;
 if not found then raise exception 'NOT_FOUND';end if;
 return ambassadors_local_queued_campaigns.snapshot(p)||jsonb_build_object('asOf',statement_timestamp());
end $$;
create or replace function public.ambassadors_local_queued_campaign_list(p_org text,p_actor text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 with scoped as materialized(select * from ambassadors_local_queued_campaigns.campaigns where org_id=p_org),
 limited as(select * from scoped order by created_at desc,id desc limit 20)
 select jsonb_build_object('asOf',statement_timestamp(),'total',(select count(*) from scoped),'limit',20,
  'campaigns',coalesce((select jsonb_agg(ambassadors_local_queued_campaigns.snapshot(p) order by p.created_at desc,p.id desc) from limited p),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on all functions in schema ambassadors_local_queued_campaigns from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_queued_campaigns to service_role;
revoke all on function public.ambassadors_local_queued_campaign_enqueue(text,text,text,text[],text,boolean,text),public.ambassadors_local_queued_campaign_get(text,text,uuid),public.ambassadors_local_queued_campaign_list(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_queued_campaign_enqueue(text,text,text,text[],text,boolean,text),public.ambassadors_local_queued_campaign_get(text,text,uuid),public.ambassadors_local_queued_campaign_list(text,text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-queued-campaigns.sql

-- BEGIN PORTED local-automation-reviews.sql
create schema if not exists ambassadors_local_automation_reviews;
revoke all on schema ambassadors_local_automation_reviews from public,anon,authenticated;
grant usage on schema ambassadors_local_automation_reviews to service_role;
create table if not exists ambassadors_local_automation_reviews.reviews(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 source_kind text not null,source_version integer not null check(source_version>0),
 review_phase text not null check(review_phase in ('preparing','reasoning','delivery')),
 purchase_workflow_id uuid references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
 telegram_refresh_id uuid references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
 merchant_notification_id uuid references ambassadors_local_merchant.notifications(id) on delete cascade,
 version integer not null default 1 check(version=1),actor_id text not null check(actor_id='manager_demo'),
 notes text not null check(length(trim(notes)) between 10 and 2000),created_at timestamptz not null default clock_timestamp(),
 check(num_nonnulls(purchase_workflow_id,telegram_refresh_id,merchant_notification_id)=1),
 check((source_kind='purchase_workflow' and purchase_workflow_id is not null) or (source_kind='telegram_refresh' and telegram_refresh_id is not null) or (source_kind='merchant_notification' and merchant_notification_id is not null))
);
-- Add the fourth closed source family without rewriting historical investigations.
alter table ambassadors_local_automation_reviews.reviews add column if not exists manual_experience_id uuid references ambassadors_local_customer_experiences.commands(id) on delete cascade;
alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_check;
alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_check1;
alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_source_identity_check;
alter table ambassadors_local_automation_reviews.reviews add constraint reviews_source_identity_check check(
 num_nonnulls(purchase_workflow_id,telegram_refresh_id,merchant_notification_id,manual_experience_id)=1 and
 ((source_kind='purchase_workflow' and purchase_workflow_id is not null) or (source_kind='telegram_refresh' and telegram_refresh_id is not null)
 or (source_kind='merchant_notification' and merchant_notification_id is not null) or (source_kind='manual_experience' and manual_experience_id is not null)));
-- The initial local installer had one review per source. No live review existed
-- before this upgrade; never guess or rewrite the phase of an immutable record.
alter table ambassadors_local_automation_reviews.reviews add column if not exists review_phase text;
do $$ begin
 if exists(select 1 from ambassadors_local_automation_reviews.reviews where review_phase is null) then raise exception 'Existing automation review phase requires explicit migration';end if;
 alter table ambassadors_local_automation_reviews.reviews alter column review_phase set not null;
 alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_purchase_workflow_id_key;
 alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_telegram_refresh_id_key;
 alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_merchant_notification_id_key;
 if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_automation_reviews.reviews'::regclass and conname='reviews_review_phase_check') then
  alter table ambassadors_local_automation_reviews.reviews add constraint reviews_review_phase_check check(review_phase in ('preparing','reasoning','delivery'));
 end if;
end $$;
create unique index if not exists automation_review_experience_phase on ambassadors_local_automation_reviews.reviews(manual_experience_id,review_phase);
create unique index if not exists automation_review_purchase_phase on ambassadors_local_automation_reviews.reviews(purchase_workflow_id,review_phase);
create unique index if not exists automation_review_refresh_phase on ambassadors_local_automation_reviews.reviews(telegram_refresh_id,review_phase);
create unique index if not exists automation_review_merchant_phase on ambassadors_local_automation_reviews.reviews(merchant_notification_id,review_phase);
create table if not exists ambassadors_local_automation_reviews.commands(
 org_id text not null,actor_id text not null,key text not null,fingerprint text not null,
 review_id uuid not null references ambassadors_local_automation_reviews.reviews(id) on delete cascade,
 response_json jsonb not null,created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,key)
);
do $$ declare t text;begin
 foreach t in array array['reviews','commands'] loop
  execute format('alter table ambassadors_local_automation_reviews.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_automation_reviews.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_automation_reviews.%I to service_role',t);
  execute format('drop trigger if exists automation_review_immutable on ambassadors_local_automation_reviews.%I',t);
  execute format('create trigger automation_review_immutable before update or delete on ambassadors_local_automation_reviews.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_automation_reviews' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_automation_reviews.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
-- A failed wrapper alone says nothing about partial child effects.
create or replace function ambassadors_local_automation_reviews.cards_failed(p_org text,p_customer text,p_task uuid,p_version integer,p_key text,p_contact uuid,p_revision integer,p_purpose text,p_required jsonb)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=p_org and p.customer_id=p_customer and p.task_id=p_task and p.task_version=p_version and p.idempotency_key=p_key
  and p.contact_id=p_contact and p.contact_revision=p_revision and p.contact_purpose=p_purpose
  and ((p.status='failed' and p.message_id is null and not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id))
   or (p.message_id is not null and jsonb_typeof(p_required)='array' and jsonb_array_length(p_required) between 1 and 3
    and not exists(select 1 from jsonb_array_elements_text(p_required) x(product_id) where not exists(
      select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p_org and c.customer_id=p_customer and c.task_id=p_task and c.task_version=p_version
       and c.chat_hash=p.chat_hash and c.contact_id=p_contact and c.contact_revision=p_revision and c.contact_purpose=p_purpose and c.product_id=x.product_id
       and ((c.status='accepted' and c.message_id is not null) or (c.status='failed' and c.message_id is null))))
    and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.product_id in(select jsonb_array_elements_text(p_required)) and c.status='failed'))));
$$;
create or replace function ambassadors_local_automation_reviews.model_failed(p_org text,p_customer text,p_task uuid,p_version integer,p_key text,p_delivery_started boolean)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select not coalesce(p_delivery_started,false) and exists(select 1 from ambassadors_local_reasoning.receipts r where r.org_id=p_org and r.customer_id=p_customer and r.task_id=p_task and r.task_version=p_version and r.idempotency_key=p_key and r.status='failed');
$$;
create or replace function ambassadors_local_automation_reviews.sources(p_org text,p_customer text default null)
returns table(source_kind text,source_id uuid,source_version integer,customer_id text,workflow_id text,state text,step text,attempt integer,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,created_at timestamptz,updated_at timestamptz,effective_outcome text)
language sql stable security invoker set search_path=pg_catalog as $$
 select 'purchase_workflow',j.id,j.version,j.customer_id,j.workflow_id,j.state,j.step,j.attempt,j.reason_code,
  (j.checkpoint_data->>'taskId')::uuid,(j.checkpoint_data->>'taskVersion')::integer,(j.checkpoint_data->>'reasoningReceiptId')::uuid,(j.checkpoint_data->>'deliveryReceiptId')::uuid,j.created_at,j.updated_at,
  case when ambassadors_local_workflow_jobs.delivery_proven(j) then 'accepted'
   when j.workflow_id='purchase_confirmation' and exists(select 1 from ambassadors_local_workflows.deliveries d where d.org_id=j.org_id and d.customer_id=j.customer_id and d.receipt_id=j.source_receipt_id and d.workflow_id=j.workflow_id and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose and d.status='failed' and d.message_id is null) then 'failed'
   when j.workflow_id='shipment_recovery_offer' and exists(select 1 from ambassadors_local_workflow_jobs.recovery_deliveries d where d.job_id=j.id and d.org_id=j.org_id and d.customer_id=j.customer_id and d.offer_id=j.source_offer_id and d.offer_version=j.source_offer_version and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose and d.status='failed' and d.message_id is null) then 'failed'
   when j.workflow_id='shipment_delay_update' and exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries d where d.job_id=j.id and d.org_id=j.org_id and d.customer_id=j.customer_id and d.case_id=j.source_case_id and d.report_version=j.source_report_version and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose and d.status='failed' and d.message_id is null) then 'failed'
   when j.workflow_id='personalized_followup' and (ambassadors_local_automation_reviews.model_failed(j.org_id,j.customer_id,(j.checkpoint_data->>'taskId')::uuid,(j.checkpoint_data->>'taskVersion')::integer,'job-'||j.id||'-reasoning',j.delivery_started)
     or (ambassadors_local_workflow_jobs.model_proven(j) and ambassadors_local_automation_reviews.cards_failed(j.org_id,j.customer_id,(j.checkpoint_data->>'taskId')::uuid,(j.checkpoint_data->>'taskVersion')::integer,'job-'||j.id||'-telegram',j.contact_id,j.contact_revision,j.contact_purpose,j.checkpoint_data->'requiredProductIds'))) then 'failed' else null end
 from ambassadors_local_workflow_jobs.jobs j where j.org_id=p_org and (p_customer is null or j.customer_id=p_customer)
 union all
 select 'telegram_refresh',r.id,r.version,r.customer_id,'recommendation_refresh',r.state,r.step,null::integer,r.reason_code,r.task_id,r.task_version,r.reasoning_receipt_id,r.delivery_receipt_id,r.created_at,r.updated_at,
  case when ambassadors_local_telegram_feedback.delivery_proven(r) then 'accepted'
   when ambassadors_local_automation_reviews.model_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'telegram-feedback-model-'||r.id,coalesce((r.checkpoint->>'deliveryStarted')::boolean,false))
    or (r.reasoning_receipt_id=ambassadors_local_telegram_feedback.ready_reasoning(r) and ambassadors_local_automation_reviews.cards_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'telegram-feedback-send-'||r.id,r.contact_id,r.contact_revision,r.contact_purpose,r.checkpoint->'requiredProductIds')) then 'failed' else null end
 from ambassadors_local_telegram_feedback.refreshes r where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer)
 union all
 select 'merchant_notification',r.id,r.version,r.customer_id,r.workflow_id,r.state,r.step,r.attempt,r.reason_code,r.task_id,r.task_version,r.reasoning_receipt_id,r.delivery_receipt_id,r.created_at,r.updated_at,
  case when ambassadors_local_merchant.delivery_proven(r) then 'accepted'
   when r.workflow_id in ('purchase_confirmation','shipment_delay_update') and exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='failed') then 'failed'
   when r.workflow_id='personalized_followup' and (ambassadors_local_automation_reviews.model_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'merchant-order-model-'||r.id,coalesce((r.checkpoint->>'deliveryStarted')::boolean,false))
    or (r.reasoning_receipt_id=ambassadors_local_merchant.ready_reasoning(r) and ambassadors_local_automation_reviews.cards_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'merchant-order-send-'||r.id,r.contact_id,r.contact_revision,r.contact_purpose,r.checkpoint->'requiredProductIds'))) then 'failed' else null end
 from ambassadors_local_merchant.notifications r where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer)
 union all
 select 'manual_experience',r.id,r.version,r.customer_id,'customer_experience',r.state,r.step,r.attempt,r.reason_code,r.task_id,r.task_version,r.reasoning_receipt_id,r.delivery_receipt_id,r.created_at,r.updated_at,
  ambassadors_local_customer_experiences.effective_outcome(r)
 from ambassadors_local_customer_experiences.commands r where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer);
$$;
create or replace function ambassadors_local_automation_reviews.phase(p_kind text,p_id uuid)
returns text language sql stable security invoker set search_path=pg_catalog as $$
 select case when delivery_started then 'delivery' when model_started then 'reasoning' else 'preparing' end
 from ambassadors_local_workflow_jobs.jobs where p_kind='purchase_workflow' and id=p_id
 union all
 select case when coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((checkpoint->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end
 from ambassadors_local_telegram_feedback.refreshes where p_kind='telegram_refresh' and id=p_id
 union all
 select case when coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((checkpoint->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end
 from ambassadors_local_merchant.notifications where p_kind='merchant_notification' and id=p_id
 union all
 select case when coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((checkpoint->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end
 from ambassadors_local_customer_experiences.commands where p_kind='manual_experience' and id=p_id;
$$;
create or replace function ambassadors_local_automation_reviews.receipt(v ambassadors_local_automation_reviews.reviews)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',v.id,'sourceKind',v.source_kind,'sourceId',coalesce(v.purchase_workflow_id,v.telegram_refresh_id,v.merchant_notification_id,v.manual_experience_id),
  'sourceVersion',v.source_version,'customerId',v.customer_id,'reviewPhase',v.review_phase,'reviewVersion',1,'notes',v.notes,'reviewedBy',v.actor_id,'reviewedAt',v.created_at);
$$;
create or replace function ambassadors_local_automation_reviews.items(p_org text,p_actor text,p_customer text default null)
returns setof jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
begin
 if exists(select 1 from ambassadors_local_telegram_feedback.refreshes r join ambassadors_local_telegram_feedback.dispositions d on d.command_id=r.id
  where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer) and r.origin='fresh_request'
   and (d.org_id is distinct from r.org_id or d.customer_id is distinct from r.customer_id or d.actor_id is distinct from 'manager_demo' or d.original_version>=r.version)) then
  raise exception 'Invalid fresh request disposition';
 end if;
 return query
 select jsonb_build_object('sourceKind',s.source_kind,'sourceId',s.source_id,'sourceVersion',s.source_version,'customerId',s.customer_id,'customerName',c.name,
  'reviewPhase',phase.value,'reviewHistory',coalesce((select jsonb_agg(ambassadors_local_automation_reviews.receipt(h) order by h.created_at,h.id) from ambassadors_local_automation_reviews.reviews h where h.org_id=p_org and h.source_kind=s.source_kind and coalesce(h.purchase_workflow_id,h.telegram_refresh_id,h.merchant_notification_id,h.manual_experience_id)=s.source_id),'[]'::jsonb),
  'workflowId',s.workflow_id,'state',s.state,'effectiveOutcome',s.effective_outcome,'step',s.step,'attempt',s.attempt,
  'reasonCode',case when s.reason_code ~ '^[A-Z][A-Z0-9_]{0,79}$' then s.reason_code else null end,
  'taskId',s.task_id,'taskVersion',s.task_version,'reasoningReceiptId',s.reasoning_receipt_id,'deliveryReceiptId',s.delivery_receipt_id,'createdAt',s.created_at,'updatedAt',s.updated_at,
  'freshRequest',case when fresh.id is not null then jsonb_build_object('expiresAt',fresh.expires_at,
   'disposition',case when disposition.id is not null then ambassadors_local_telegram_feedback.disposition_dto(disposition) end,
   'canRelease',release_permission.reason is null,'releaseBlockedReason',release_permission.reason) end,
  'review',jsonb_build_object('version',coalesce(v.version,0),'status',case when v.id is null then 'unreviewed' else 'acknowledged' end,
   'receiptId',v.id,'notes',v.notes,'reviewedBy',v.actor_id,'reviewedAt',v.created_at,'canAcknowledge',permission.reason is null,'blockedReason',permission.reason))
 from ambassadors_local_automation_reviews.sources(p_org,p_customer) s join public.customers c on c.id=s.customer_id and c.org_id=p_org
 cross join lateral(select ambassadors_local_automation_reviews.phase(s.source_kind,s.source_id) value) phase
 left join ambassadors_local_telegram_feedback.refreshes fresh on s.source_kind='telegram_refresh' and fresh.id=s.source_id
  and fresh.org_id=p_org and fresh.customer_id=s.customer_id and fresh.origin='fresh_request'
 left join ambassadors_local_telegram_feedback.dispositions disposition on disposition.command_id=fresh.id
 left join ambassadors_local_automation_reviews.reviews v on v.review_phase=phase.value and v.org_id=p_org and v.source_kind=s.source_kind and coalesce(v.purchase_workflow_id,v.telegram_refresh_id,v.merchant_notification_id,v.manual_experience_id)=s.source_id
 cross join lateral(select case when s.effective_outcome='accepted' then 'OUTCOME_ACCEPTED'
  when disposition.id is not null then 'ALREADY_RELEASED' when s.state<>'needs_attention' then 'NOT_UNCERTAIN'
  when p_actor<>'manager_demo' then 'MANAGER_REQUIRED'
  when fresh.lease_until is not null and fresh.lease_until>statement_timestamp() then 'LIVE_LEASE' else null end reason) release_permission
 cross join lateral(select case when p_actor<>'manager_demo' then 'MANAGER_REQUIRED' when s.effective_outcome is not null then 'OUTCOME_KNOWN'
  when v.id is not null then 'ALREADY_ACKNOWLEDGED' when s.state<>'needs_attention' then 'NOT_UNCERTAIN' else null end reason) permission;
end
$$;
create or replace function public.ambassadors_local_automation_reviews_list(p_org text,p_actor text,p_customer text default null,p_filter text default 'unreviewed')
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_filter is null or p_filter not in ('unreviewed','reviewed','all','blocked_requests') then raise exception 'INVALID_INPUT';end if;
 if p_customer is not null and not exists(select 1 from public.customers where org_id=p_org and id=p_customer) then raise exception 'NOT_FOUND';end if;
 with rows as materialized(select x as item,x->>'state'='needs_attention' and x->'effectiveOutcome'='null'::jsonb uncertain,x->'review'->>'status'='acknowledged' reviewed,jsonb_array_length(x->'reviewHistory')>0 history,
  jsonb_typeof(x->'freshRequest')='object' and x->>'state'='needs_attention' and x->'freshRequest'->'disposition'='null'::jsonb
   and x->>'effectiveOutcome' is distinct from 'accepted' blocked from ambassadors_local_automation_reviews.items(p_org,p_actor,p_customer) x),
 matching as(select * from rows where p_filter='all' or (p_filter='unreviewed' and uncertain and not reviewed) or (p_filter='reviewed' and history) or (p_filter='blocked_requests' and blocked)),
 limited as(select item from matching order by (item->>'createdAt')::timestamptz,item->>'sourceKind',item->>'sourceId' limit 50)
 select jsonb_build_object('customerId',p_customer,'filter',p_filter,'counts',jsonb_build_object('needsReview',(select count(*) from rows where uncertain and not reviewed),'reviewedAttention',(select count(*) from rows where uncertain and reviewed),'activity',(select count(*) from rows),'blockedRequests',(select count(*) from rows where blocked)),
  'total',(select count(*) from matching),'limit',50,'items',coalesce((select jsonb_agg(item order by (item->>'createdAt')::timestamptz,item->>'sourceKind',item->>'sourceId') from limited),'[]'::jsonb)) into v_result;
 return v_result;
end $$;
create or replace function public.ambassadors_local_automation_reviews_get(p_org text,p_actor text,p_source_kind text,p_source_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_source_kind is null or p_source_kind not in ('purchase_workflow','telegram_refresh','merchant_notification','manual_experience') or p_source_id is null then raise exception 'INVALID_INPUT';end if;
 select x into v_result from ambassadors_local_automation_reviews.items(p_org,p_actor) x where x->>'sourceKind'=p_source_kind and x->>'sourceId'=p_source_id::text;
 if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_automation_reviews_acknowledge(p_org text,p_actor text,p_source_kind text,p_source_id uuid,p_expected_source_version integer,p_expected_review_version integer,p_notes text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_notes text:=trim(p_notes);v_fingerprint text;v_saved text;v_result jsonb;v_item jsonb;v_customer text;v_phase text;
 v_task uuid;v_task_version integer;v_model_key text;v_send_key text;v_parent uuid;v_workflow text;v_source_receipt uuid;v_review ambassadors_local_automation_reviews.reviews%rowtype;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_source_kind is null or p_source_kind not in ('purchase_workflow','telegram_refresh','merchant_notification','manual_experience') or p_source_id is null
  or p_expected_source_version is null or p_expected_source_version<1 or p_expected_review_version is null or p_expected_review_version<>0
  or v_notes is null or length(v_notes) not between 10 and 2000 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 v_fingerprint:=encode(public.digest(jsonb_build_object('sourceKind',p_source_kind,'sourceId',p_source_id,'sourceVersion',p_expected_source_version,'reviewVersion',p_expected_review_version,'notes',v_notes)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('automation-review-command:'||p_org||':'||p_actor||':'||p_key,0));
 select fingerprint,response_json into v_saved,v_result from ambassadors_local_automation_reviews.commands where org_id=p_org and actor_id=p_actor and key=p_key;
 if found then if v_saved<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
 perform pg_advisory_xact_lock(hashtextextended('automation-review-source:'||p_source_kind||':'||p_source_id,0));
 -- Match append-only confirmation settlement before reading evidence. Shared source locks
 -- block worker transitions but remain compatible with recovery settlement's source read.
 if p_source_kind='merchant_notification' then
  perform pg_advisory_xact_lock(hashtextextended('merchant-confirmation-evidence:'||p_source_id::text,0));
  select customer_id,workflow_id,task_id,task_version into v_customer,v_workflow,v_task,v_task_version from ambassadors_local_merchant.notifications where id=p_source_id and org_id=p_org for share;
  v_model_key:='merchant-order-model-'||p_source_id;v_send_key:='merchant-order-send-'||p_source_id;
 elsif p_source_kind='manual_experience' then
  select customer_id,task_id,task_version into v_customer,v_task,v_task_version from ambassadors_local_customer_experiences.commands where id=p_source_id and org_id=p_org for share;
  v_model_key:='customer-experience-model-'||p_source_id;v_send_key:='customer-experience-send-'||p_source_id;
 elsif p_source_kind='telegram_refresh' then
  select customer_id,task_id,task_version into v_customer,v_task,v_task_version from ambassadors_local_telegram_feedback.refreshes where id=p_source_id and org_id=p_org for share;
  v_model_key:='telegram-feedback-model-'||p_source_id;v_send_key:='telegram-feedback-send-'||p_source_id;
 else
  select customer_id,workflow_id,source_receipt_id,(checkpoint_data->>'taskId')::uuid,(checkpoint_data->>'taskVersion')::integer
   into v_customer,v_workflow,v_source_receipt,v_task,v_task_version from ambassadors_local_workflow_jobs.jobs where id=p_source_id and org_id=p_org for share;
  v_model_key:='job-'||p_source_id||'-reasoning';v_send_key:='job-'||p_source_id||'-telegram';
  if v_workflow='purchase_confirmation' then
   perform 1 from ambassadors_local_workflows.deliveries where org_id=p_org and customer_id=v_customer and receipt_id=v_source_receipt and workflow_id=v_workflow for share;
  elsif v_workflow='shipment_recovery_offer' then
   perform 1 from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=p_source_id for share;
  elsif v_workflow='shipment_delay_update' then
   perform 1 from ambassadors_local_workflow_jobs.delay_deliveries where job_id=p_source_id for share;
  end if;
 end if;
 if v_customer is null then raise exception 'NOT_FOUND';end if;
 -- Existing model/message settlements update these rows. Lock in model, parent,
 -- then child order; never acquire customer/task locks from this review transaction.
 perform 1 from ambassadors_local_reasoning.receipts where org_id=p_org and customer_id=v_customer and task_id=v_task and task_version=v_task_version and idempotency_key=v_model_key for share;
 select id into v_parent from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=v_customer and task_id=v_task and task_version=v_task_version and idempotency_key=v_send_key for update;
 perform 1 from ambassadors_local_telegram.children where parent_id=v_parent order by id for share;
 -- Read again after evidence locks: proof committed before us denies acknowledgment.
 v_item:=public.ambassadors_local_automation_reviews_get(p_org,p_actor,p_source_kind,p_source_id);
 v_phase:=v_item->>'reviewPhase';
 if (v_item->>'sourceVersion')::integer<>p_expected_source_version or v_item->'review'->>'canAcknowledge'<>'true' then raise exception 'CONFLICT';end if;
 insert into ambassadors_local_automation_reviews.reviews(org_id,customer_id,source_kind,source_version,review_phase,purchase_workflow_id,telegram_refresh_id,merchant_notification_id,manual_experience_id,actor_id,notes)
 values(p_org,v_customer,p_source_kind,p_expected_source_version,v_phase,case when p_source_kind='purchase_workflow' then p_source_id end,case when p_source_kind='telegram_refresh' then p_source_id end,case when p_source_kind='merchant_notification' then p_source_id end,case when p_source_kind='manual_experience' then p_source_id end,p_actor,v_notes) returning * into v_review;
 v_result:=ambassadors_local_automation_reviews.receipt(v_review);
 insert into ambassadors_local_automation_reviews.commands(org_id,actor_id,key,fingerprint,review_id,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_review.id,v_result);
 perform public.ambassadors_emit_event(p_org,null,'automation_investigation_acknowledged','manager','ok','automation.review',null,null,
  'A Manager acknowledged investigation of an uncertain automation outcome.',jsonb_build_object('sourceKind',p_source_kind,'sourceId',p_source_id,'customerId',v_customer,'reviewId',v_review.id,'sourceVersion',p_expected_source_version,'reviewPhase',v_phase));
 return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_automation_reviews from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_automation_reviews to service_role;
do $$ declare f regprocedure;begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('ambassadors_local_automation_reviews_list','ambassadors_local_automation_reviews_get','ambassadors_local_automation_reviews_acknowledge') loop
  execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-automation-reviews.sql

-- BEGIN PORTED local-fulfillment-approvals.sql
create schema if not exists ambassadors_local_fulfillment;
revoke all on schema ambassadors_local_fulfillment from public,anon,authenticated;
grant usage on schema ambassadors_local_fulfillment to service_role;
create or replace function ambassadors_local_fulfillment.approval_view(p_org text,p_case uuid)
returns jsonb language sql volatile security invoker set search_path=pg_catalog,public as $$
  select jsonb_build_object('caseId',h.id,'orderId',o.id,'customerId',h.customer_id,
    'product',jsonb_build_object('id',p.id,'name',p.name,'color',p.color),'quantity',o.quantity,
    'unitPriceCents',o.unit_price_cents,'totalCents',o.total_cents,'location','SF-STORE',
    'consentReference',c.id,'expiresAt',c.expires_at,
    'approvalStatus',case when c.id is null then 'missing' when c.expires_at<=clock_timestamp() then 'expired' else 'active' end,
    'canApprove',policy.reason is null,'blockedReason',policy.reason)
  from public.human_cases h
  join lateral(select ord.* from public.orders ord where ord.org_id=h.org_id and ord.run_id=h.run_id order by ord.id limit 1) o on true
  join public.customers u on u.id=h.customer_id and u.org_id=h.org_id
  join public.products p on p.id=o.product_id and p.org_id=o.org_id
  left join public.agent_runs r on r.id=o.run_id and r.org_id=o.org_id
  left join public.demo_consents c on c.id=o.consent_id and c.org_id=o.org_id
  left join public.inventory i on i.org_id=o.org_id and i.product_id=o.product_id and i.location_id='SF-STORE'
  cross join lateral(select case
    when h.state<>'pending' or o.status not in ('needs_human','pending') then 'CASE_NOT_PENDING'
    when h.customer_id is distinct from o.customer_id or h.product_id is distinct from o.product_id
      or r.customer_id is distinct from o.customer_id or c.id is null or c.used_run_id is distinct from o.run_id
      or c.customer_id is distinct from o.customer_id or c.product_id is distinct from o.product_id
      or c.max_price_cents<o.total_cents or c.recovery_offer_id is not null
      or o.quantity<=0 or o.unit_price_cents<=0 or o.total_cents::bigint<>o.unit_price_cents::bigint*o.quantity::bigint
      or (select count(*) from public.orders duplicate where duplicate.org_id=h.org_id and duplicate.run_id=h.run_id)<>1 then 'SCOPE_MISMATCH'
    when not u.consented then 'CUSTOMER_DISABLED'
    when p.price_cents<>o.unit_price_cents then 'PRICE_CHANGED'
    when o.total_cents>u.budget_cents then 'OVER_BUDGET'
    when o.total_cents>10000 then 'POLICY_LIMIT'
    when i.qty is null or i.qty<o.quantity then 'STOCK_UNAVAILABLE'
    when c.expires_at>clock_timestamp() then 'ACTIVE_APPROVAL'
    else null end reason) policy
  where h.id=p_case and h.org_id=p_org;
$$;
create or replace function public.ambassadors_local_fulfillment_approvals(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where id=p_actor and org_id=p_org) then raise exception 'UNAUTHORIZED';end if;
  select jsonb_build_object('customerId',p_actor,'cases',coalesce(jsonb_agg(v.dto order by h.created_at,h.id) filter(where v.dto is not null),'[]'::jsonb)) into v_result
    from public.human_cases h cross join lateral(select ambassadors_local_fulfillment.approval_view(p_org,h.id) dto) v
    where h.org_id=p_org and h.customer_id=p_actor and h.state in ('pending','in_progress');
  return v_result;
end $$;
create or replace function public.ambassadors_local_fulfillment_approval_get(p_org text,p_actor text,p_case uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  v_result:=ambassadors_local_fulfillment.approval_view(p_org,p_case);
  if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_fulfillment_reapprove(p_org text,p_actor text,p_case uuid,p_expected_consent uuid,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case public.human_cases%rowtype;v_order public.orders%rowtype;v_consent public.demo_consents%rowtype;
  v_request jsonb;v_result jsonb;v_view jsonb;v_reason text;v_id uuid:=gen_random_uuid();v_expires timestamptz;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where id=p_actor and org_id=p_org) then raise exception 'UNAUTHORIZED';end if;
  if p_case is null or p_expected_consent is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  if not exists(select 1 from public.human_cases where id=p_case and org_id=p_org and customer_id=p_actor) then raise exception 'NOT_FOUND';end if;
  v_request:=jsonb_build_object('actorId',p_actor,'caseId',p_case,'expectedConsentReference',p_expected_consent);
  v_result:=public.ambassadors_mutation_replay(p_org,'fulfillment_reapproval',p_key,v_request);
  if v_result is not null then return v_result;end if;
  -- Keep canonical complete_pending_order lock order, including the stock wait.
  select * into v_case from public.human_cases where id=p_case and org_id=p_org and customer_id=p_actor for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into v_order from public.orders where org_id=p_org and run_id=v_case.run_id order by id limit 1 for update;
  if not found then raise exception 'CONFLICT';end if;
  if v_order.consent_id is distinct from p_expected_consent then raise exception 'CONFLICT';end if;
  select * into v_consent from public.demo_consents where id=v_order.consent_id and org_id=p_org for update;
  perform 1 from public.customers where id=v_order.customer_id and org_id=p_org for share;
  perform 1 from public.products where id=v_order.product_id and org_id=p_org for share;
  perform 1 from public.inventory where org_id=p_org and product_id=v_order.product_id and location_id='SF-STORE' for update;
  -- Evaluate again after every lock wait. A quote read is never authority to bypass current policy.
  v_view:=ambassadors_local_fulfillment.approval_view(p_org,p_case);v_reason:=v_view->>'blockedReason';
  if v_view is null or v_view->>'canApprove' is distinct from 'true' then
    if v_reason='STOCK_UNAVAILABLE' then raise exception 'INSUFFICIENT_STOCK';
    elsif v_reason in ('CUSTOMER_DISABLED','OVER_BUDGET') then raise exception 'CONSENT_REQUIRED';
    elsif v_reason='POLICY_LIMIT' then raise exception 'APPROVAL_REQUIRED';
    else raise exception 'CONFLICT';end if;
  end if;
  v_expires:=clock_timestamp()+interval '15 minutes';
  -- Store only a random hash, already consumed by this original run. No bearer is issued.
  insert into public.demo_consents(id,org_id,customer_id,product_id,token_hash,max_price_cents,expires_at,used_run_id)
    values(v_id,p_org,p_actor,v_order.product_id,encode(public.digest(public.gen_random_bytes(32),'sha256'),'hex'),v_order.total_cents,v_expires,v_order.run_id);
  update public.orders set consent_id=v_id where id=v_order.id and org_id=p_org;
  v_result:=jsonb_build_object('id',v_id,'caseId',p_case,'orderId',v_order.id,'customerId',p_actor,'totalCents',v_order.total_cents,'expiresAt',v_expires,'simulated',true);
  perform public.ambassadors_emit_event(p_org,v_order.run_id,'fulfillment_reapproved','customer','ok','fulfillment.reapprove',p_case,null,
    'The customer reapproved the existing simulated store order.',jsonb_build_object('receiptId',v_id,'orderId',v_order.id,'customerId',p_actor,'totalCents',v_order.total_cents,'expiresAt',v_expires));
  perform public.ambassadors_save_mutation(p_org,'fulfillment_reapproval',p_key,v_request,v_result);
  return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_fulfillment from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_fulfillment to service_role;
revoke all on function public.ambassadors_local_fulfillment_approvals(text,text),public.ambassadors_local_fulfillment_approval_get(text,text,uuid),public.ambassadors_local_fulfillment_reapprove(text,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_fulfillment_approvals(text,text),public.ambassadors_local_fulfillment_approval_get(text,text,uuid),public.ambassadors_local_fulfillment_reapprove(text,text,uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-fulfillment-approvals.sql

-- BEGIN PORTED local-relationship-outcomes.sql
create schema if not exists ambassadors_local_outcomes;
revoke all on schema ambassadors_local_outcomes from public,anon,authenticated;
grant usage on schema ambassadors_local_outcomes to service_role;
-- One source receipt per purchase workflow. Wrapper state/events do not establish delivery.
create or replace function ambassadors_local_outcomes.accepted_workflows(p_org text)
returns table(workflow_id text,source_receipt_id uuid,accepted_at timestamptz) language sql stable security invoker set search_path=pg_catalog as $$
  with proof as (
    select d.workflow_id,d.receipt_id as source_receipt_id,d.updated_at as accepted_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      where d.org_id=p_org and d.workflow_id='purchase_confirmation' and d.status='accepted' and d.message_id is not null
    union all
    -- Legacy inline follow-ups use the immutable purchase-receipt-derived send key.
    select d.workflow_id,d.receipt_id,p.updated_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      join ambassadors_local_telegram.receipts p on p.org_id=d.org_id and p.customer_id=d.customer_id
        and p.idempotency_key='portal-purchase-'||d.receipt_id::text||'-telegram'
        and (d.result_json->>'id' is null or d.result_json->>'id'=p.id::text)
      where d.org_id=p_org and d.workflow_id='personalized_followup' and p.status='accepted' and p.message_id is not null
        and not exists(select 1 from ambassadors_local_workflow_jobs.jobs j where j.org_id=d.org_id and j.source_receipt_id=d.receipt_id and j.workflow_id=d.workflow_id)
        and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p.org_id and c.customer_id=p.customer_id
          and c.task_id=p.task_id and c.task_version=p.task_version and c.chat_hash=p.chat_hash and c.contact_id is not distinct from p.contact_id
          and c.contact_revision is not distinct from p.contact_revision and c.contact_purpose is not distinct from p.contact_purpose and c.status='accepted' and c.message_id is not null)
    union all
    -- Recovery proves the complete original card set. Only required child acceptance
    -- determines its time; later parent settlement, callback cards and job recovery do not.
    select j.workflow_id,j.source_receipt_id,(
      select max(c.updated_at) from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p.org_id and c.customer_id=p.customer_id
        and c.task_id=p.task_id and c.task_version=p.task_version and c.chat_hash=p.chat_hash and c.contact_id=p.contact_id
        and c.contact_revision=p.contact_revision and c.contact_purpose=p.contact_purpose and c.status='accepted' and c.message_id is not null
        and c.product_id in(select jsonb_array_elements_text(j.checkpoint_data->'requiredProductIds')))
      from ambassadors_local_workflow_jobs.jobs j join public.action_receipts a on a.id=j.source_receipt_id and a.org_id=j.org_id and a.order_id=j.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=j.customer_id and o.status='simulated_completed'
      join ambassadors_local_telegram.receipts p on p.org_id=j.org_id and p.customer_id=j.customer_id and p.idempotency_key='job-'||j.id::text||'-telegram'
        and p.task_id=(j.checkpoint_data->>'taskId')::uuid and p.task_version=(j.checkpoint_data->>'taskVersion')::integer
      where j.org_id=p_org and j.workflow_id='personalized_followup' and ambassadors_local_workflow_jobs.delivery_proven(j)
  ) select proof.workflow_id,proof.source_receipt_id,min(proof.accepted_at) from proof group by proof.workflow_id,proof.source_receipt_id;
$$;
create or replace function ambassadors_local_outcomes.failed_workflows(p_org text)
returns table(workflow_id text,source_receipt_id uuid,failed_at timestamptz) language sql stable security invoker set search_path=pg_catalog as $$
  with evidence as (
    select d.workflow_id,d.receipt_id as source_receipt_id,d.updated_at as failed_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      where d.org_id=p_org and d.status in ('failed','unknown')
    union all
    select d.workflow_id,d.receipt_id,p.updated_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      join ambassadors_local_telegram.receipts p on p.org_id=d.org_id and p.customer_id=d.customer_id
        and (p.idempotency_key='portal-purchase-'||d.receipt_id::text||'-telegram' or exists(
          select 1 from ambassadors_local_workflow_jobs.jobs j where j.org_id=d.org_id and j.customer_id=d.customer_id and j.source_receipt_id=d.receipt_id and j.workflow_id=d.workflow_id and p.idempotency_key='job-'||j.id::text||'-telegram'))
      where d.org_id=p_org and d.workflow_id='personalized_followup' and p.status in ('failed','unknown')
  ) select e.workflow_id,e.source_receipt_id,min(e.failed_at) from evidence e
    where not exists(select 1 from ambassadors_local_outcomes.accepted_workflows(p_org) accepted where accepted.workflow_id=e.workflow_id and accepted.source_receipt_id=e.source_receipt_id)
    group by e.workflow_id,e.source_receipt_id;
$$;
create or replace function public.ambassadors_local_relationship_outcomes(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  -- One statement supplies one MVCC snapshot and one inclusive time window.
  with anchor as (select statement_timestamp() as as_of,statement_timestamp()-interval '24 hours' as window_start),
  completed as (
    select o.id,o.customer_id,a.id receipt_id,a.created_at from public.orders o join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id
      where o.org_id=p_org and o.status='simulated_completed'
  ), accepted_workflows as (select * from ambassadors_local_outcomes.accepted_workflows(p_org)),
  promotions as (
    select m.id,p.updated_at accepted_at from ambassadors_local_workflows.manual_runs m join ambassadors_local_telegram.receipts p
      on p.org_id=m.org_id and p.customer_id=m.customer_id and p.idempotency_key='promotion-'||m.id::text||'-telegram'
      and (m.receipt_id is null or m.receipt_id=p.id) and (m.task_id is null or m.task_id=p.task_id)
      where m.org_id=p_org and p.status='accepted' and p.message_id is not null
      and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p.org_id and c.customer_id=p.customer_id
        and c.task_id=p.task_id and c.task_version=p.task_version and c.chat_hash=p.chat_hash and c.contact_id is not distinct from p.contact_id
        and c.contact_revision is not distinct from p.contact_revision and c.contact_purpose is not distinct from p.contact_purpose and c.status='accepted' and c.message_id is not null)
    union all
    select r.id,ambassadors_local_customer_experiences.accepted_at(r) from ambassadors_local_customer_experiences.commands r
      where r.org_id=p_org and ambassadors_local_customer_experiences.delivery_proven(r)
  ), replies as (select * from ambassadors_local_replies.replies where org_id=p_org),
  unresolved_responses as (
    select r.* from ambassadors_local_replies.responses r where r.org_id=p_org
      and not exists(select 1 from ambassadors_local_replies.response_evidence e where e.response_id=r.id and e.status in ('accepted','failed'))
  ), fulfillment as (
    select c.id,c.customer_id,c.state,c.created_at from public.human_cases c where c.org_id=p_org and c.state in ('pending','in_progress')
  ), proposed as (
    select o.* from ambassadors_local_recovery.offers o join ambassadors_local_recovery.cases c on c.id=o.case_id and c.org_id=o.org_id and c.customer_id=o.customer_id and c.current_offer_id=o.id
      cross join anchor a where o.org_id=p_org and o.status='proposed' and o.expires_at>a.as_of
  ), attention_rows as (
    select 0 priority,'operator_response'::text kind,r.id,r.customer_id,r.reply_id reference_id,q.status reply_status,'needs_attention'::text status,
      case when r.reason_code in ('SOURCE_UNAVAILABLE','CONTACT_CHANGED','CONSENT_WITHDRAWN','MESSAGING_DISABLED','TRANSPORT_DISABLED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN','LEASE_EXPIRED_BEFORE_SEND','LEASE_EXPIRED_AFTER_RESERVATION') then r.reason_code else null end reason_code,r.created_at
      from unresolved_responses r join replies q on q.id=r.reply_id and q.customer_id=r.customer_id where r.status='needs_attention' and not exists(select 1 from ambassadors_local_replies.response_reviews v where v.response_id=r.id)
    union all
    select 1,'incoming_reply',q.id,q.customer_id,q.id,q.status,q.status,null,q.received_at from replies q where q.status in ('open','reviewed')
    union all
    select 2,'fulfillment_case',c.id,c.customer_id,c.id,null,c.state,null,c.created_at from fulfillment c
    union all
    select 3,'recovery_offer',o.id,o.customer_id,o.case_id,null,'proposed',null,o.created_at from proposed o
  ), attention as (
    select a.*,c.name customer_name from attention_rows a join public.customers c on c.id=a.customer_id and c.org_id=p_org order by a.priority,a.created_at,a.id limit 5
  )
  select jsonb_build_object('asOf',a.as_of,'windowStart',a.window_start,'periodHours',24,
    'sales',jsonb_build_object('completedOrders',(select count(distinct id) from completed where created_at between a.window_start and a.as_of)),
    'marketing',jsonb_build_object('promotionsAccepted',(select count(distinct id) from promotions where accepted_at between a.window_start and a.as_of),
      'followupsAccepted',(select count(*) from accepted_workflows where workflow_id='personalized_followup' and accepted_at between a.window_start and a.as_of)),
    'support',jsonb_build_object('repliesReceived',(select count(*) from replies where received_at between a.window_start and a.as_of),
      'repliesResolved',(select count(distinct q.id) from replies q join ambassadors_local_replies.audit e on e.reply_id=q.id and e.action='resolved' where e.created_at between a.window_start and a.as_of),
      'operatorRepliesAccepted',(select count(distinct r.id) from ambassadors_local_replies.responses r join ambassadors_local_replies.response_evidence e on e.response_id=r.id and e.status='accepted' where r.org_id=p_org and e.created_at between a.window_start and a.as_of),
      'recoveryPurchasesCompleted',(select count(distinct o.id) from ambassadors_local_recovery.offers o join completed c on c.id=o.redemption_order_id and c.receipt_id=o.redemption_receipt_id and c.customer_id=o.customer_id where o.org_id=p_org and o.status='redeemed' and c.created_at between a.window_start and a.as_of)),
    'backlog',jsonb_build_object('unresolvedReplies',(select count(*) from replies where status in ('open','reviewed')),
      'pendingResponses',(select count(*) from unresolved_responses where status in ('queued','running')),
      'responseAttention',(select count(*) from unresolved_responses r where status='needs_attention' and not exists(select 1 from ambassadors_local_replies.response_reviews v where v.response_id=r.id)),
      'acknowledgedResponseUncertainty',(select count(*) from unresolved_responses r where status='needs_attention' and exists(select 1 from ambassadors_local_replies.response_reviews v where v.response_id=r.id)),
      'pendingRecoveryApprovals',(select count(*) from proposed),
      'fulfillmentCases',(select count(*) from fulfillment)),
    'attention',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'id',id,'customerId',customer_id,'customerName',customer_name,'referenceId',reference_id,
      'replyStatus',reply_status,'status',status,'reasonCode',reason_code,'createdAt',created_at) order by priority,created_at,id) from attention),'[]'::jsonb)) into v_result from anchor a;
  return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_outcomes from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_outcomes to service_role;
revoke all on function public.ambassadors_local_relationship_outcomes(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_relationship_outcomes(text,text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-relationship-outcomes.sql

-- BEGIN PORTED local-workflow-proposal-decisions.sql
create schema if not exists ambassadors_local_workflow_proposals;
revoke all on schema ambassadors_local_workflow_proposals from public,anon,authenticated;
grant usage on schema ambassadors_local_workflow_proposals to service_role;
create table if not exists ambassadors_local_workflow_proposals.decisions (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup')),
  expected_revision integer not null check(expected_revision>0),
  decision text not null check(decision='kept_paused'),
  actor_id text not null check(actor_id='manager_demo'),
  created_at timestamptz not null,
  evidence jsonb not null,
  unique(org_id,workflow_id,expected_revision,decision)
);
alter table ambassadors_local_workflow_proposals.decisions enable row level security;
revoke all on ambassadors_local_workflow_proposals.decisions from public,anon,authenticated,service_role;
grant select,insert on ambassadors_local_workflow_proposals.decisions to service_role;
drop policy if exists service_only on ambassadors_local_workflow_proposals.decisions;
create policy service_only on ambassadors_local_workflow_proposals.decisions for all to service_role using(true) with check(true);
drop trigger if exists workflow_proposal_immutable on ambassadors_local_workflow_proposals.decisions;
create trigger workflow_proposal_immutable before update or delete on ambassadors_local_workflow_proposals.decisions
  for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_workflow_proposals.decision_json(r ambassadors_local_workflow_proposals.decisions)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'proposalId',r.workflow_id||'-enable-r'||r.expected_revision,
    'workflowId',r.workflow_id,'expectedRevision',r.expected_revision,'decision',r.decision,'actorId',r.actor_id,
    'scope','organization','createdAt',r.created_at,'evidence',r.evidence);
$$;
create or replace function public.ambassadors_local_workflow_proposal_decide(p_org text,p_actor text,p_id text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare rule ambassadors_local_workflows.rules%rowtype;saved ambassadors_local_workflow_proposals.decisions%rowtype;
  request jsonb;result jsonb;v_as_of timestamptz;v_purchases bigint;v_permitting bigint;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_id is null or p_id not in ('purchase_confirmation','personalized_followup') or p_expected_revision is null or p_expected_revision<1
    or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  request:=jsonb_build_object('actorId',p_actor,'id',p_id,'expectedRevision',p_expected_revision,'decision','kept_paused');
  result:=public.ambassadors_mutation_replay(p_org,'workflow_proposal_keep_paused',p_key,request);
  if result is not null then return result;end if;
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  select * into rule from ambassadors_local_workflows.rules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into saved from ambassadors_local_workflow_proposals.decisions
    where org_id=p_org and workflow_id=p_id and expected_revision=p_expected_revision and decision='kept_paused';
  if found then
    result:=ambassadors_local_workflow_proposals.decision_json(saved);
    perform public.ambassadors_save_mutation(p_org,'workflow_proposal_keep_paused',p_key,request,result);
    return result;
  end if;
  if rule.enabled or rule.revision<>p_expected_revision then raise exception 'CONFLICT';end if;
  -- A new statement snapshot and clock are taken after the shared activation-rule lock wait.
  with anchor as materialized(select clock_timestamp() as as_of)
  select a.as_of,
    (select count(distinct o.id) from public.orders o join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id
      where o.org_id=p_org and o.status='simulated_completed' and r.created_at between a.as_of-interval '24 hours' and a.as_of),
    (select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id
      where c.org_id=p_org and c.consented and (coalesce(x.message_preference,'proactive')='proactive'
        or (p_id='purchase_confirmation' and x.message_preference='transactional')))
    into v_as_of,v_purchases,v_permitting from anchor a;
  if v_purchases<1 or v_permitting<1 then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_workflow_proposals.decisions(org_id,workflow_id,expected_revision,decision,actor_id,created_at,evidence)
    values(p_org,p_id,p_expected_revision,'kept_paused',p_actor,v_as_of,
      jsonb_build_object('asOf',v_as_of,'periodHours',24,'completedPurchases',v_purchases,'permittingCustomers',v_permitting)) returning * into saved;
  result:=ambassadors_local_workflow_proposals.decision_json(saved);
  perform public.ambassadors_save_mutation(p_org,'workflow_proposal_keep_paused',p_key,request,result);
  perform public.ambassadors_emit_event(p_org,null,'workflow_proposal_kept_paused','manager','ok','workflow.proposal_decide',null,null,
    'A manager kept an eligible workflow proposal paused for this revision.',
    jsonb_build_object('workflowId',p_id,'proposalId',result->>'proposalId','decisionId',saved.id,'expectedRevision',p_expected_revision,'decision','kept_paused'));
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_proposal_decisions(p_org text,p_revisions jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare item jsonb;seen text[]:='{}';v_revision numeric;result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_revisions is null or jsonb_typeof(p_revisions)<>'array' then raise exception 'INVALID_INPUT';end if;
  if jsonb_array_length(p_revisions)>2 then raise exception 'INVALID_INPUT';end if;
  for item in select value from jsonb_array_elements(p_revisions) loop
    if jsonb_typeof(item)<>'object' then raise exception 'INVALID_INPUT';end if;
    if (select count(*) from jsonb_object_keys(item))<>2 or not(item ?& array['id','revision'])
      or jsonb_typeof(item->'id')<>'string' or (item->>'id') not in ('purchase_confirmation','personalized_followup')
      or (item->>'id')=any(seen) or jsonb_typeof(item->'revision')<>'number' then raise exception 'INVALID_INPUT';end if;
    v_revision:=(item->>'revision')::numeric;
    if v_revision<1 or v_revision>2147483647 or v_revision<>trunc(v_revision) then raise exception 'INVALID_INPUT';end if;
    seen:=array_append(seen,item->>'id');
  end loop;
  with anchor as materialized(select clock_timestamp() as as_of),
    matching as(select d.* from ambassadors_local_workflow_proposals.decisions d join jsonb_array_elements(p_revisions) requested
      on d.workflow_id=requested->>'id' and d.expected_revision=(requested->>'revision')::numeric::integer where d.org_id=p_org),
    history as(select d.* from ambassadors_local_workflow_proposals.decisions d where d.org_id=p_org order by d.created_at desc,d.id desc limit 20)
  select jsonb_build_object('asOf',a.as_of,
    'matching',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.decision_json(d::ambassadors_local_workflow_proposals.decisions) order by d.workflow_id) from matching d),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.decision_json(d::ambassadors_local_workflow_proposals.decisions) order by d.created_at desc,d.id desc) from history d),'[]'::jsonb))
    into result from anchor a;
  return result;
end $$;
revoke all on all functions in schema ambassadors_local_workflow_proposals from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_workflow_proposals to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_decide(text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_decide(text,text,text,integer,text) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_decisions(text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_decisions(text,jsonb) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-workflow-proposal-decisions.sql

-- BEGIN PORTED local-workflow-proposal-activations.sql
create table if not exists ambassadors_local_workflow_proposals.activations (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup')),
  expected_revision integer not null check(expected_revision between 1 and 2147483646),
  actor_id text not null check(actor_id='manager_demo'),
  created_at timestamptz not null,
  evidence jsonb not null,
  unique(org_id,workflow_id,expected_revision)
);
alter table ambassadors_local_workflow_proposals.activations enable row level security;
revoke all on ambassadors_local_workflow_proposals.activations from public,anon,authenticated,service_role;
grant select,insert on ambassadors_local_workflow_proposals.activations to service_role;
drop policy if exists service_only on ambassadors_local_workflow_proposals.activations;
create policy service_only on ambassadors_local_workflow_proposals.activations for all to service_role using(true) with check(true);
drop trigger if exists workflow_proposal_activation_immutable on ambassadors_local_workflow_proposals.activations;
create trigger workflow_proposal_activation_immutable before update or delete on ambassadors_local_workflow_proposals.activations
  for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_workflow_proposals.activation_json(r ambassadors_local_workflow_proposals.activations)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'proposalId',r.workflow_id||'-enable-r'||r.expected_revision,
    'workflowId',r.workflow_id,'expectedRevision',r.expected_revision,'action','activated','actorId',r.actor_id,
    'scope','organization','createdAt',r.created_at,'before',jsonb_build_object('enabled',false,'revision',r.expected_revision),
    'after',jsonb_build_object('enabled',true,'revision',r.expected_revision+1),'evidence',r.evidence);
$$;
create or replace function public.ambassadors_local_workflow_proposal_activate(p_org text,p_actor text,p_id text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare rule ambassadors_local_workflows.rules%rowtype;saved ambassadors_local_workflow_proposals.activations%rowtype;
  request jsonb;result jsonb;activation jsonb;reason text;v_event text;v_as_of timestamptz;v_purchases bigint;v_permitting bigint;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_id is null or p_id not in ('purchase_confirmation','personalized_followup') or p_expected_revision is null
    or p_expected_revision not between 1 and 2147483646 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  request:=jsonb_build_object('actorId',p_actor,'id',p_id,'expectedRevision',p_expected_revision,'action','activated');
  result:=public.ambassadors_mutation_replay(p_org,'workflow_proposal_activate',p_key,request);
  if result is not null then return result;end if;
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  select * into rule from ambassadors_local_workflows.rules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into saved from ambassadors_local_workflow_proposals.activations
    where org_id=p_org and workflow_id=p_id and expected_revision=p_expected_revision;
  if found then
    activation:=ambassadors_local_workflow_proposals.activation_json(saved);
    v_as_of:=clock_timestamp();v_event:='workflow_proposal_activation_recovered';
  else
    if rule.enabled or rule.revision<>p_expected_revision then reason:='RULE_CHANGED';
    elsif exists(select 1 from ambassadors_local_workflow_proposals.decisions where org_id=p_org and workflow_id=p_id
      and expected_revision=p_expected_revision and decision='kept_paused') then reason:='KEPT_PAUSED';
    else
      -- Both cohort counts use one fresh snapshot and clock after any activation-rule lock wait.
      with anchor as materialized(select clock_timestamp() as as_of)
      select a.as_of,
        (select count(distinct o.id) from public.orders o join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id
          where o.org_id=p_org and o.status='simulated_completed' and r.created_at between a.as_of-interval '24 hours' and a.as_of),
        (select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id
          where c.org_id=p_org and c.consented and (coalesce(x.message_preference,'proactive')='proactive'
            or (p_id='purchase_confirmation' and x.message_preference='transactional')))
        into v_as_of,v_purchases,v_permitting from anchor a;
      if v_purchases<1 or v_permitting<1 then reason:='INSUFFICIENT_EVIDENCE';end if;
    end if;
    if reason is null then
      update ambassadors_local_workflows.rules set enabled=true,revision=revision+1,updated_at=v_as_of where id=p_id;
      insert into ambassadors_local_workflow_proposals.activations(org_id,workflow_id,expected_revision,actor_id,created_at,evidence)
        values(p_org,p_id,p_expected_revision,p_actor,v_as_of,
          jsonb_build_object('asOf',v_as_of,'periodHours',24,'completedPurchases',v_purchases,'permittingCustomers',v_permitting)) returning * into saved;
      activation:=ambassadors_local_workflow_proposals.activation_json(saved);v_event:='workflow_updated';
    else
      v_as_of:=coalesce(v_as_of,clock_timestamp());v_event:='workflow_proposal_activation_not_applied';
    end if;
  end if;
  result:=jsonb_build_object('id',gen_random_uuid(),'proposalId',p_id||'-enable-r'||p_expected_revision,
    'workflowId',p_id,'expectedRevision',p_expected_revision,'idempotencyKey',p_key,'actorId',p_actor,'scope','organization',
    'createdAt',v_as_of,'status',case when reason is null then 'activated' else 'not_applied' end,'reasonCode',reason,'activation',activation);
  perform public.ambassadors_save_mutation(p_org,'workflow_proposal_activate',p_key,request,result);
  perform public.ambassadors_emit_event(p_org,null,v_event,'manager','ok',
    case when v_event='workflow_updated' then 'workflow.update' else 'workflow.proposal_activate' end,null,null,
    case when v_event='workflow_updated' then 'A manager explicitly activated an eligible workflow proposal.'
      when reason is not null then 'A manager proposal activation command was not applied.' else 'A manager recovered an existing proposal activation.' end,
    jsonb_build_object('workflowId',p_id,'proposalId',result->>'proposalId','commandId',result->>'id','activationId',activation->>'id',
      'sourceRevision',p_expected_revision,'action','activated','status',result->>'status','reasonCode',reason)
      ||case when v_event='workflow_updated' then jsonb_build_object('enabled',true,'revision',p_expected_revision+1) else '{}'::jsonb end);
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_proposal_activations(p_org text,p_revisions jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare item jsonb;seen text[]:='{}';v_revision numeric;result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_revisions is null or jsonb_typeof(p_revisions)<>'array' then raise exception 'INVALID_INPUT';end if;
  if jsonb_array_length(p_revisions)>2 then raise exception 'INVALID_INPUT';end if;
  for item in select value from jsonb_array_elements(p_revisions) loop
    if jsonb_typeof(item)<>'object' then raise exception 'INVALID_INPUT';end if;
    if (select count(*) from jsonb_object_keys(item))<>2 or not(item ?& array['id','revision'])
      or jsonb_typeof(item->'id')<>'string' or (item->>'id') not in ('purchase_confirmation','personalized_followup')
      or (item->>'id')=any(seen) or jsonb_typeof(item->'revision')<>'number' then raise exception 'INVALID_INPUT';end if;
    v_revision:=(item->>'revision')::numeric;
    if v_revision<1 or v_revision>2147483647 or v_revision<>trunc(v_revision) then raise exception 'INVALID_INPUT';end if;
    seen:=array_append(seen,item->>'id');
  end loop;
  with anchor as materialized(select clock_timestamp() as as_of),
    matching as(select a.* from ambassadors_local_workflow_proposals.activations a join jsonb_array_elements(p_revisions) requested
      on a.workflow_id=requested->>'id' and a.expected_revision=(requested->>'revision')::numeric::integer where a.org_id=p_org),
    history as(select a.* from ambassadors_local_workflow_proposals.activations a where a.org_id=p_org order by a.created_at desc,a.id desc limit 20)
  select jsonb_build_object('asOf',anchor.as_of,
    'matching',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.activation_json(a::ambassadors_local_workflow_proposals.activations) order by a.workflow_id) from matching a),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.activation_json(a::ambassadors_local_workflow_proposals.activations) order by a.created_at desc,a.id desc) from history a),'[]'::jsonb))
    into result from anchor;
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_proposal_activation_outcome(p_org text,p_id text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare request jsonb;fingerprint text;saved public.mutation_receipts%rowtype;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_id is null or p_id not in ('purchase_confirmation','personalized_followup') or p_expected_revision is null
    or p_expected_revision not between 1 and 2147483646 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  request:=jsonb_build_object('actorId','manager_demo','id',p_id,'expectedRevision',p_expected_revision,'action','activated');
  fingerprint:=encode(public.digest(request::text,'sha256'),'hex');
  select * into saved from public.mutation_receipts where org_id=p_org and action='workflow_proposal_activate' and idempotency_key=p_key;
  if not found then return jsonb_build_object('command',null);end if;
  if saved.request_fingerprint<>fingerprint then raise exception 'CONFLICT';end if;
  return jsonb_build_object('command',saved.response_json);
end $$;
revoke all on function ambassadors_local_workflow_proposals.activation_json(ambassadors_local_workflow_proposals.activations) from public,anon,authenticated;
grant execute on function ambassadors_local_workflow_proposals.activation_json(ambassadors_local_workflow_proposals.activations) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_activate(text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_activate(text,text,text,integer,text) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_activations(text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_activations(text,jsonb) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_activation_outcome(text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_activation_outcome(text,text,integer,text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-workflow-proposal-activations.sql

-- BEGIN PORTED local-worker-health.sql
create schema if not exists ambassadors_local_worker_health;
revoke all on schema ambassadors_local_worker_health from public,anon,authenticated;
grant usage on schema ambassadors_local_worker_health to service_role;
create table if not exists ambassadors_local_worker_health.processes(
 id uuid primary key,sequence bigint not null default 0,stopped boolean not null default false,last_seen_at timestamptz,
 dispatch_sequence bigint not null default 0,dispatch jsonb,dispatch_observed_at timestamptz
);
alter table ambassadors_local_worker_health.processes add column if not exists dispatch_observations jsonb;
alter table ambassadors_local_worker_health.processes enable row level security;
revoke all on all tables in schema ambassadors_local_worker_health from public,anon,authenticated;
grant select,insert,update on all tables in schema ambassadors_local_worker_health to service_role;
create or replace function public.ambassadors_local_worker_heartbeat(p_process uuid,p_sequence bigint,p_stopped boolean,p_dispatch_sequence bigint,p_dispatch jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_worker_health.processes%rowtype;v_payload jsonb;v_prior jsonb;v_now timestamptz;begin
 if p_process is null or p_sequence is null or p_sequence not between 1 and 9007199254740991 or p_stopped is null or p_dispatch_sequence is null or p_dispatch_sequence not between 0 and 9007199254740991
  or (p_dispatch_sequence=0)<>(p_dispatch is null) then raise exception 'INVALID_INPUT';end if;
 if p_dispatch is not null and (jsonb_typeof(p_dispatch)<>'object' or (select count(*) from jsonb_object_keys(p_dispatch))<>3
  or not p_dispatch ?& array['queue','outcome','errorCode']
  or coalesce(p_dispatch->>'queue','') not in ('purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience','purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation')
  or coalesce(p_dispatch->>'outcome','') not in ('idle','processed','error')
  or (p_dispatch->>'outcome'='error' and coalesce(p_dispatch->>'errorCode','') not in ('HTTP_ERROR','TIMEOUT','INVALID_RESPONSE','TRANSPORT_ERROR'))
  or (p_dispatch->>'outcome'<>'error' and p_dispatch->'errorCode'<>'null'::jsonb)) then raise exception 'INVALID_INPUT';end if;
 v_payload:=jsonb_build_object('stopped',p_stopped,'dispatchSequence',p_dispatch_sequence,'lastDispatch',p_dispatch);
 insert into ambassadors_local_worker_health.processes(id) values(p_process) on conflict do nothing;
 select * into r from ambassadors_local_worker_health.processes where id=p_process for update;
 if r.dispatch_observations is not null then raise exception 'CONFLICT';end if;
 v_prior:=jsonb_build_object('stopped',r.stopped,'dispatchSequence',r.dispatch_sequence,'lastDispatch',r.dispatch);
 if p_sequence=r.sequence then
  if v_prior<>v_payload then raise exception 'CONFLICT';end if;
  return jsonb_build_object('recorded',true);
 end if;
 if p_sequence<=r.sequence or r.stopped or p_dispatch_sequence<r.dispatch_sequence
  or (p_dispatch_sequence=r.dispatch_sequence and p_dispatch is distinct from r.dispatch) then raise exception 'CONFLICT';end if;
 v_now:=clock_timestamp();
 update ambassadors_local_worker_health.processes set sequence=p_sequence,stopped=p_stopped,last_seen_at=v_now,
  dispatch_sequence=p_dispatch_sequence,dispatch=p_dispatch,
  dispatch_observed_at=case when p_dispatch_sequence>r.dispatch_sequence then v_now else r.dispatch_observed_at end where id=p_process;
 return jsonb_build_object('recorded',true);
end $$;
create or replace function public.ambassadors_local_worker_heartbeat_v2(p_process uuid,p_sequence bigint,p_stopped boolean,p_dispatch_sequence bigint,p_dispatch jsonb,p_observations jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_worker_health.processes%rowtype;v_entry jsonb;v_old jsonb;v_observations jsonb;v_prior jsonb;v_saved jsonb:='[]';v_max jsonb;v_now timestamptz;begin
 if p_process is null or p_sequence is null or p_sequence not between 1 and 9007199254740991 or p_stopped is null
  or p_dispatch_sequence is null or p_dispatch_sequence not between 0 and 9007199254740991
  or p_observations is null or jsonb_typeof(p_observations)<>'array' then raise exception 'INVALID_INPUT';end if;
 if jsonb_array_length(p_observations)>9 then raise exception 'INVALID_INPUT';end if;
 for v_entry in select value from jsonb_array_elements(p_observations) loop
  if jsonb_typeof(v_entry)<>'object' then raise exception 'INVALID_INPUT';end if;
  if (select count(*) from jsonb_object_keys(v_entry))<>4 or not v_entry ?& array['queue','sequence','outcome','errorCode']
   or jsonb_typeof(v_entry->'queue')<>'string' or jsonb_typeof(v_entry->'outcome')<>'string'
   or coalesce(v_entry->>'queue','') not in ('purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience','purchase_transactional','purchase_recommendation','merchant_transactional','merchant_recommendation')
   or coalesce(v_entry->>'outcome','') not in ('idle','processed','error')
   or (v_entry->>'outcome'='error' and (jsonb_typeof(v_entry->'errorCode')<>'string' or coalesce(v_entry->>'errorCode','') not in ('HTTP_ERROR','TIMEOUT','INVALID_RESPONSE','TRANSPORT_ERROR')))
   or (v_entry->>'outcome'<>'error' and v_entry->'errorCode'<>'null'::jsonb)
   or jsonb_typeof(v_entry->'sequence')<>'number' then raise exception 'INVALID_INPUT';end if;
  if (v_entry->>'sequence')::numeric not between 1 and 9007199254740991
   or trunc((v_entry->>'sequence')::numeric)<>(v_entry->>'sequence')::numeric then raise exception 'INVALID_INPUT';end if;
 end loop;
 if (select count(distinct value->>'queue') from jsonb_array_elements(p_observations))<>jsonb_array_length(p_observations)
  or (select count(distinct (value->>'sequence')::bigint) from jsonb_array_elements(p_observations))<>jsonb_array_length(p_observations) then raise exception 'INVALID_INPUT';end if;
 select coalesce(jsonb_agg(value order by value->>'queue'),'[]'::jsonb) into v_observations from jsonb_array_elements(p_observations);
 select value into v_max from jsonb_array_elements(v_observations) order by (value->>'sequence')::bigint desc limit 1;
 if p_dispatch_sequence is distinct from coalesce((v_max->>'sequence')::bigint,0)
  or p_dispatch is distinct from (v_max-'sequence') then raise exception 'INVALID_INPUT';end if;
 insert into ambassadors_local_worker_health.processes(id,dispatch_observations) values(p_process,'[]') on conflict do nothing;
 select * into r from ambassadors_local_worker_health.processes where id=p_process for update;
 if r.dispatch_observations is null then raise exception 'CONFLICT';end if;
 select coalesce(jsonb_agg(value-'observedAt' order by value->>'queue'),'[]'::jsonb) into v_prior from jsonb_array_elements(r.dispatch_observations);
 if p_sequence=r.sequence then
  if p_stopped is distinct from r.stopped or p_dispatch_sequence is distinct from r.dispatch_sequence
   or p_dispatch is distinct from r.dispatch or v_observations is distinct from v_prior then raise exception 'CONFLICT';end if;
  return jsonb_build_object('recorded',true);
 end if;
 if p_sequence<=r.sequence or r.stopped or p_dispatch_sequence<r.dispatch_sequence then raise exception 'CONFLICT';end if;
 if exists(select 1 from jsonb_array_elements(r.dispatch_observations) old where not exists(
  select 1 from jsonb_array_elements(v_observations) incoming where incoming->>'queue'=old->>'queue')) then raise exception 'CONFLICT';end if;
 v_now:=clock_timestamp();
 for v_entry in select value from jsonb_array_elements(v_observations) loop
  select value into v_old from jsonb_array_elements(r.dispatch_observations) where value->>'queue'=v_entry->>'queue';
  if v_entry is distinct from (v_old-'observedAt') then
   if (v_entry->>'sequence')::bigint<=r.dispatch_sequence then raise exception 'CONFLICT';end if;
   v_saved:=v_saved||jsonb_build_array(v_entry||jsonb_build_object('observedAt',v_now));
  else
   v_saved:=v_saved||jsonb_build_array(v_old);
  end if;
 end loop;
 update ambassadors_local_worker_health.processes set sequence=p_sequence,stopped=p_stopped,last_seen_at=v_now,
  dispatch_sequence=p_dispatch_sequence,dispatch=p_dispatch,dispatch_observations=v_saved,
  dispatch_observed_at=case when p_dispatch_sequence>r.dispatch_sequence then v_now else r.dispatch_observed_at end where id=p_process;
 return jsonb_build_object('recorded',true);
end $$;
create or replace function public.ambassadors_local_worker_health()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 with moment as(select statement_timestamp() as ts),raw as(
 select 'purchase_workflow' as id,state,lease_until,created_at from ambassadors_local_workflow_jobs.jobs where org_id='northline'
 union all select 'customer_reply',status,lease_until,created_at from ambassadors_local_replies.responses where org_id='northline'
 union all select 'recommendation_refresh',state,lease_until,created_at from ambassadors_local_telegram_feedback.refreshes where org_id='northline'
 union all select 'merchant_order',state,lease_until,created_at from ambassadors_local_merchant.notifications where org_id='northline'
 union all select 'manual_experience',state,lease_until,created_at from ambassadors_local_customer_experiences.commands where org_id='northline'
 ),ids as(select unnest(array['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience']) as id),queues as(
 select ids.id,count(*) filter(where r.state='queued') as queued,count(*) filter(where r.state='running') as running,
 count(*) filter(where r.state='running' and (r.lease_until is null or r.lease_until<=m.ts)) as expired,
 count(*) filter(where r.state='needs_attention') as attention,min(r.created_at) filter(where r.state='queued') as oldest
 from ids cross join moment m left join raw r on r.id=ids.id group by ids.id
 ) select jsonb_build_object('asOf',m.ts,'databaseEnabled',coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false),
 'lastSeenAt',(select max(last_seen_at) from ambassadors_local_worker_health.processes),
 'activeProcesses',(select count(*) from ambassadors_local_worker_health.processes where not stopped and last_seen_at>m.ts-interval '45 seconds'),
 'lastDispatch',(select case when dispatch is null then null else dispatch||jsonb_build_object('observedAt',dispatch_observed_at) end
 from ambassadors_local_worker_health.processes where last_seen_at is not null order by last_seen_at desc,id limit 1),
 'queues',(select jsonb_agg(jsonb_build_object('id',id,'queued',queued,'running',running,'expiredLeases',expired,'needsAttention',attention,'oldestQueuedAt',oldest) order by id) from queues)) from moment m;
$$;
create or replace function public.ambassadors_local_worker_health_v2()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 with moment as(select statement_timestamp() as ts),selected as materialized(
 select * from ambassadors_local_worker_health.processes where last_seen_at is not null order by last_seen_at desc,id limit 1
 ),raw as(
 select 'purchase_workflow' as id,state,lease_until,created_at from ambassadors_local_workflow_jobs.jobs where org_id='northline'
 union all select 'customer_reply',status,lease_until,created_at from ambassadors_local_replies.responses where org_id='northline'
 union all select 'recommendation_refresh',state,lease_until,created_at from ambassadors_local_telegram_feedback.refreshes where org_id='northline'
 union all select 'merchant_order',state,lease_until,created_at from ambassadors_local_merchant.notifications where org_id='northline'
 union all select 'manual_experience',state,lease_until,created_at from ambassadors_local_customer_experiences.commands where org_id='northline'
 ),ids as(select unnest(array['purchase_workflow','customer_reply','recommendation_refresh','merchant_order','manual_experience']) as id),queues as(
 select ids.id,count(*) filter(where r.state='queued') as queued,count(*) filter(where r.state='running') as running,
 count(*) filter(where r.state='running' and (r.lease_until is null or r.lease_until<=m.ts)) as expired,
 count(*) filter(where r.state='needs_attention') as attention,min(r.created_at) filter(where r.state='queued') as oldest
 from ids cross join moment m left join raw r on r.id=ids.id group by ids.id
 ) select jsonb_build_object('asOf',m.ts,'databaseEnabled',coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false),
 'lastSeenAt',(select last_seen_at from selected),
 'activeProcesses',(select count(*) from ambassadors_local_worker_health.processes where not stopped and last_seen_at>m.ts-interval '45 seconds'),
 'lastDispatch',(select case when dispatch is null then null else dispatch||jsonb_build_object('observedAt',dispatch_observed_at) end
 from selected),
 'selectedProcess',(select jsonb_build_object('id',id,'stopped',stopped,'lastSeenAt',last_seen_at,'dispatchSequence',dispatch_sequence,
  'observationMode',case when dispatch_observations is null then 'legacy' else 'per_dispatch' end,'observations',dispatch_observations) from selected),
 'queues',(select jsonb_agg(jsonb_build_object('id',id,'queued',queued,'running',running,'expiredLeases',expired,'needsAttention',attention,'oldestQueuedAt',oldest) order by id) from queues)) from moment m;
$$;
revoke all on function public.ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb),public.ambassadors_local_worker_health(),public.ambassadors_local_worker_heartbeat_v2(uuid,bigint,boolean,bigint,jsonb,jsonb),public.ambassadors_local_worker_health_v2() from public,anon,authenticated;
grant execute on function public.ambassadors_local_worker_heartbeat(uuid,bigint,boolean,bigint,jsonb),public.ambassadors_local_worker_health(),public.ambassadors_local_worker_heartbeat_v2(uuid,bigint,boolean,bigint,jsonb,jsonb),public.ambassadors_local_worker_health_v2() to service_role;
-- END PORTED local-worker-health.sql

-- BEGIN PORTED local-relationship-objectives.sql
create schema if not exists ambassadors_local_relationship_objectives;
revoke all on schema ambassadors_local_relationship_objectives from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_objectives to service_role;
create table if not exists ambassadors_local_relationship_objectives.objectives(
 id uuid primary key default gen_random_uuid(),org_id text not null references public.organizations(id) on delete cascade,
 customer_id text not null references public.customers(id) on delete cascade,
 state text not null check(state in ('waiting','review_required','paused','stopped','expired','budget_exhausted','consent_withdrawn')),
 version integer not null default 1 check(version>0),reason text not null check(length(reason)<=500),last_brain_fingerprint text,
 created_at timestamptz not null default clock_timestamp(),deadline_at timestamptz not null,
 last_evaluated_at timestamptz,next_wake_at timestamptz,evaluations integer not null default 0 check(evaluations between 0 and 2880)
);
create unique index if not exists relationship_one_active_customer on ambassadors_local_relationship_objectives.objectives(org_id,customer_id)
 where state in ('waiting','review_required','paused');
create table if not exists ambassadors_local_relationship_objectives.proposals(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 org_id text not null,customer_id text not null,kind text not null check(kind in ('fulfillment_review','delivery_recovery_review','post_purchase_check_in')),
 state text not null default 'pending' check(state in ('pending','reviewed','dismissed','superseded')),
 title text not null,rationale text not null,source_kind text not null,source_id text not null,source_revision text not null,evidence jsonb not null,
 created_at timestamptz not null default clock_timestamp(),decided_at timestamptz,decided_by text,
 unique(objective_id,kind,source_kind,source_id,source_revision)
);
create unique index if not exists relationship_one_pending_proposal on ambassadors_local_relationship_objectives.proposals(objective_id) where state='pending';
create table if not exists ambassadors_local_relationship_objectives.commands(
 id uuid primary key default gen_random_uuid(),org_id text not null,actor_id text not null,idempotency_key text not null,fingerprint text not null,
 objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,receipt jsonb not null,
 unique(org_id,actor_id,idempotency_key)
);
create table if not exists ambassadors_local_relationship_objectives.audit(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 actor_id text not null,event_type text not null,version integer not null,reason text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_relationship_objectives.worker_state(id boolean primary key default true check(id),last_check_at timestamptz);
insert into ambassadors_local_relationship_objectives.worker_state(id) values(true) on conflict do nothing;
do $$ declare t text;begin
 foreach t in array array['objectives','proposals','commands','audit','worker_state'] loop
  execute format('alter table ambassadors_local_relationship_objectives.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_relationship_objectives.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_relationship_objectives.%I to service_role',t);
  if t in ('objectives','proposals','worker_state') then execute format('grant update on ambassadors_local_relationship_objectives.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_objectives' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_relationship_objectives.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
drop trigger if exists relationship_commands_immutable on ambassadors_local_relationship_objectives.commands;
create trigger relationship_commands_immutable before update or delete on ambassadors_local_relationship_objectives.commands for each row execute function public.ambassadors_reject_event_mutation();
drop trigger if exists relationship_audit_immutable on ambassadors_local_relationship_objectives.audit;
create trigger relationship_audit_immutable before update or delete on ambassadors_local_relationship_objectives.audit for each row execute function public.ambassadors_reject_event_mutation();
-- One statement supplies a consistent, bounded view; private agent memories are not consulted.
create or replace function ambassadors_local_relationship_objectives.brain(p_org text,p_customer text) returns jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 with observed as materialized (select clock_timestamp() at_time), customer as (
  select c.*,coalesce(x.revision,0) profile_revision,coalesce(x.source,'Canonical profile') profile_source,
   coalesce(x.updated_at,c.created_at) profile_updated_at,coalesce(x.message_preference,'proactive') message_preference,a.brain_revision
  from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id
  left join public.customer_agents a on a.customer_id=c.id and a.org_id=c.org_id where c.id=p_customer and c.org_id=p_org
 ), purchases as (
  select o.id::text id,o.product_id,p.name product_name,o.total_cents,o.created_at purchased_at,'ambassadors_checkout'::text source
  from public.orders o join public.products p on p.id=o.product_id and p.org_id=o.org_id
  join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id and r.run_id=o.run_id
  where o.org_id=p_org and o.customer_id=p_customer and o.status='simulated_completed'
  union all
  select f.id::text,f.product_id,f.product_name,f.paid_total_cents,f.occurred_at,'merchant_reported'
  from ambassadors_local_merchant.facts f where f.org_id=p_org and f.customer_id=p_customer
 ), limited_purchases as (select * from purchases order by purchased_at desc,id limit 20),
 issues as (
  select h.id::text id,'fulfillment_case'::text kind,o.id::text purchase_id,h.product_id,h.state,
   encode(public.digest(jsonb_build_array(h.id,h.state,h.resolved_at,o.status,h.run_id)::text,'sha256'),'hex') revision,h.created_at
  from public.human_cases h join public.orders o on o.run_id=h.run_id and o.org_id=h.org_id and o.customer_id=h.customer_id
  where h.org_id=p_org and h.customer_id=p_customer and h.state in ('pending','in_progress')
  union all
  select k.id::text,'recovery_case',k.order_id::text,k.order_snapshot->>'productId',
   case when f.status='approved' and f.expires_at<=(select at_time from observed) then 'expired' else coalesce(f.status,'reported') end,
   encode(public.digest(jsonb_build_array(k.id,k.version,k.current_offer_id,f.version,
    case when f.status='approved' and f.expires_at<=(select at_time from observed) then 'expired' else coalesce(f.status,'reported') end)::text,'sha256'),'hex'),k.created_at
  from ambassadors_local_recovery.cases k left join ambassadors_local_recovery.offers f on f.id=k.current_offer_id and f.org_id=k.org_id
  where k.org_id=p_org and k.customer_id=p_customer and coalesce(f.status,'reported')<>'redeemed'
 ), limited_issues as (select * from issues order by created_at,id limit 20),
 procedures as (
  select id,code,revision,approved_by,coalesce((conditions->>'max_order_value_cents')::integer,(conditions->>'maxOrderValueCents')::integer,0) max_value,requires_customer_consent
  from public.playbooks where org_id=p_org and status='approved' and enabled and approved_by is not null
 ), limited_procedures as (select * from procedures order by code,revision,id limit 20),
 content as (select jsonb_build_object(
  'customer',jsonb_build_object('profile',jsonb_strip_nulls(jsonb_build_object('id',c.id,'name',c.name,'segment',c.segment,
   'preferredStyles',c.preferred_styles,'preferredColors',c.preferred_colors,'size',c.size,'budgetCents',c.budget_cents,
   'lastPurchased',c.last_purchased,'consented',c.consented,'beauty',to_jsonb(c)->'beauty')),
   'profileRevision',c.profile_revision,'brainRevision',c.brain_revision,'messagePreference',c.message_preference,'source',c.profile_source,'updatedAt',c.profile_updated_at),
  'purchases',coalesce((select jsonb_agg(jsonb_build_object('id',id,'productId',product_id,'productName',product_name,'totalCents',total_cents,'purchasedAt',purchased_at,'source',source) order by purchased_at desc,id) from limited_purchases),'[]'::jsonb),
  'issues',coalesce((select jsonb_agg(jsonb_build_object('id',id,'kind',kind,'purchaseId',purchase_id,'productId',product_id,'state',state,'revision',revision,'createdAt',created_at) order by created_at,id) from limited_issues),'[]'::jsonb),
  'business',jsonb_build_object('procedures',coalesce((select jsonb_agg(jsonb_build_object('id',id,'code',code,'revision',revision,'approvedBy',approved_by,'maxOrderValueCents',max_value,'requiresCustomerConsent',requires_customer_consent) order by code,revision,id) from limited_procedures),'[]'::jsonb),
   'workflows',coalesce((select jsonb_agg(jsonb_build_object('id',id,'revision',revision,'enabled',enabled) order by id) from ambassadors_local_workflows.rules where id in ('purchase_confirmation','personalized_followup')),'[]'::jsonb)),
  'limits',jsonb_build_object('purchases',20,'issues',20,'procedures',20,'truncated',(select count(*)>20 from purchases) or (select count(*)>20 from issues) or (select count(*)>20 from procedures))) body from customer c)
 select body||jsonb_build_object('asOf',(select at_time from observed),'fingerprint',encode(public.digest(body::text,'sha256'),'hex')) from content;
$$;
create or replace function ambassadors_local_relationship_objectives.objective_json(o ambassadors_local_relationship_objectives.objectives) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',o.id,'customerId',o.customer_id,'kind','relationship_care','state',o.state,'version',o.version,'reason',o.reason,
  'lastBrainFingerprint',o.last_brain_fingerprint,'createdAt',o.created_at,'deadlineAt',o.deadline_at,'lastEvaluatedAt',o.last_evaluated_at,
  'nextWakeAt',o.next_wake_at,'evaluations',o.evaluations,'maxEvaluations',2880,'cadenceSeconds',900,'modelCalls',0,'externalActions',0);
$$;
create or replace function ambassadors_local_relationship_objectives.proposal_json(p ambassadors_local_relationship_objectives.proposals,p_current boolean default true) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',p.id,'objectiveId',p.objective_id,'customerId',p.customer_id,'kind',p.kind,
  'state',case when p.state='pending' and not p_current then 'superseded' else p.state end,'title',p.title,'rationale',p.rationale,
  'source',jsonb_build_object('kind',p.source_kind,'id',p.source_id,'revision',p.source_revision),'evidence',p.evidence,
  'createdAt',p.created_at,'decidedAt',p.decided_at,'decidedBy',p.decided_by);
$$;
-- Installed as a no-op until the optional execution module supplies exact-offer suppression.
create schema if not exists ambassadors_local_relationship_execution;
do $install$ begin
 if to_regprocedure('ambassadors_local_relationship_execution.awaiting_offer(text,text,text)') is null then
  execute 'create function ambassadors_local_relationship_execution.awaiting_offer(p_org text,p_customer text,p_case text) returns boolean language sql volatile security invoker set search_path=pg_catalog as ''select false;''';
 end if;
end $install$;
revoke all on schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_execution to service_role;
revoke all on function ambassadors_local_relationship_execution.awaiting_offer(text,text,text) from public,anon,authenticated;
grant execute on function ambassadors_local_relationship_execution.awaiting_offer(text,text,text) to service_role;
-- Proposals are review suggestions. They never approve or perform an operational action.
create or replace function ambassadors_local_relationship_objectives.candidates(b jsonb,p_org text,p_customer text) returns setof jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 select jsonb_build_object('kind',case i->>'kind' when 'fulfillment_case' then 'fulfillment_review' else 'delivery_recovery_review' end,
  'title',case i->>'kind' when 'fulfillment_case' then 'Review the blocked fulfillment' else 'Review the delivery recovery' end,
  'rationale',case i->>'kind' when 'fulfillment_case' then 'A saved fulfillment case is still open. Review the existing case and its customer authorization before choosing an operational action.'
   else 'A reported delivery problem still needs review. Consider the existing recovery workflow; any offer keeps its separate manager and customer approvals.' end,
  'source',jsonb_build_object('kind',i->>'kind','id',i->>'id','revision',i->>'revision'),
  'evidence',jsonb_build_object('brainFingerprint',b->>'fingerprint','purchaseIds',case when exists(select 1 from jsonb_array_elements(b->'purchases') p where p->>'id'=i->>'purchaseId') then jsonb_build_array(i->>'purchaseId') else '[]'::jsonb end,
   'issueIds',jsonb_build_array(i->>'id'),'procedureIds','[]'::jsonb))
 from jsonb_array_elements(b->'issues') i
 where coalesce((b->'customer'->'profile'->>'consented')::boolean,false) and b->'customer'->>'messagePreference'<>'none' and not (b->'limits'->>'truncated')::boolean
  and (i->>'kind'='fulfillment_case' or (i->>'state' in ('reported','proposed','rejected','revoked','expired') and not ambassadors_local_relationship_execution.awaiting_offer(p_org,p_customer,i->>'id')))
 union all
 select jsonb_build_object('kind','post_purchase_check_in','title','Plan a post-purchase check-in',
  'rationale','A recorded purchase is at least seven days old, proactive contact is permitted, and no supported issue is open. Review whether a personal check-in would help; no message is sent by this proposal.',
  'source',jsonb_build_object('kind','purchase','id',p->>'id','revision',encode(public.digest((p-'productName')::text,'sha256'),'hex')),
  'evidence',jsonb_build_object('brainFingerprint',b->>'fingerprint','purchaseIds',jsonb_build_array(p->>'id'),'issueIds','[]'::jsonb,'procedureIds','[]'::jsonb))
 from jsonb_array_elements(b->'purchases') p
 where coalesce((b->'customer'->'profile'->>'consented')::boolean,false) and b->'customer'->>'messagePreference'<>'none' and not (b->'limits'->>'truncated')::boolean
  and b->'customer'->>'messagePreference'='proactive' and jsonb_array_length(b->'issues')=0
  and (p->>'purchasedAt')::timestamptz<=(b->>'asOf')::timestamptz-interval '604800 seconds' and (p->>'purchasedAt')::timestamptz>=(b->>'asOf')::timestamptz-interval '2592000 seconds'
  and exists(select 1 from jsonb_array_elements(b->'business'->'workflows') w where w->>'id'='personalized_followup' and (w->>'enabled')::boolean)
  and not exists(select 1 from ambassadors_local_merchant.delays d where d.org_id=p_org and d.customer_id=p_customer);
$$;
create or replace function ambassadors_local_relationship_objectives.proposal_current(p ambassadors_local_relationship_objectives.proposals,b jsonb) returns boolean
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(exists(select 1 from ambassadors_local_relationship_objectives.candidates(b,p.org_id,p.customer_id) c
  where c->>'kind'=p.kind and c->'source'->>'kind'=p.source_kind and c->'source'->>'id'=p.source_id and c->'source'->>'revision'=p.source_revision)
  and not exists(select 1 from jsonb_array_elements_text(p.evidence->'procedureIds') id where not exists(select 1 from jsonb_array_elements(b->'business'->'procedures') proc where proc->>'id'=id)),false);
$$;
create or replace function ambassadors_local_relationship_objectives.evaluate(p_id uuid,p_actor text) returns ambassadors_local_relationship_objectives.objectives
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; p ambassadors_local_relationship_objectives.proposals; b jsonb; candidate jsonb; planning jsonb; next_state text; why text; at_time timestamptz:=clock_timestamp();
begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_id for update;
 b:=ambassadors_local_relationship_objectives.brain(o.org_id,o.customer_id);
 if not coalesce((b->'customer'->'profile'->>'consented')::boolean,false) then next_state:='consent_withdrawn';why:='Customer consent was withdrawn. Start a new objective only after consent is restored.';
 elsif o.deadline_at<=at_time then next_state:='expired';why:='The thirty-day observation window has ended.';
 elsif o.evaluations>=2880 then next_state:='budget_exhausted';why:='The fixed check budget has been used. No further checks will run.';
 end if;
 if next_state is null then
  o.evaluations:=o.evaluations+1;
  if o.evaluations>=2880 then
   next_state:='budget_exhausted';why:='The fixed check budget has been used. No further checks will run.';
  else
  select * into p from ambassadors_local_relationship_objectives.proposals where objective_id=o.id and state='pending' for update;
  if p.id is not null and not ambassadors_local_relationship_objectives.proposal_current(p,b) then
   update ambassadors_local_relationship_objectives.proposals set state='superseded',decided_at=at_time,decided_by=p_actor where id=p.id;
   p:=null;
  end if;
  if p.id is null then
   select c into candidate from ambassadors_local_relationship_objectives.candidates(b,o.org_id,o.customer_id) c
    where not exists(select 1 from ambassadors_local_relationship_objectives.proposals old where old.objective_id=o.id and old.kind=c->>'kind'
      and old.source_kind=c->'source'->>'kind' and old.source_id=c->'source'->>'id' and old.source_revision=c->'source'->>'revision')
    order by case c->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end,c->'source'->>'id' limit 1;
   if candidate is not null and to_regprocedure('ambassadors_local_relationship_planning.reserve(uuid,jsonb)') is not null then
    planning:=ambassadors_local_relationship_planning.reserve(o.id,b);
    if coalesce((planning->>'handled')::boolean,false) then candidate:=null;end if;
   end if;
   if candidate is not null then
    insert into ambassadors_local_relationship_objectives.proposals(objective_id,org_id,customer_id,kind,title,rationale,source_kind,source_id,source_revision,evidence)
     values(o.id,o.org_id,o.customer_id,candidate->>'kind',candidate->>'title',candidate->>'rationale',candidate->'source'->>'kind',candidate->'source'->>'id',candidate->'source'->>'revision',candidate->'evidence') returning * into p;
   end if;
  end if;
  if p.id is not null then next_state:='review_required';why:='A source-grounded care proposal is ready for staff review. Reviewing it does not send a message or approve an operational action.';
  else
   next_state:='waiting';
   if coalesce((planning->>'handled')::boolean,false) then why:=planning->>'reason';
   elsif (b->'limits'->>'truncated')::boolean then why:='The bounded brain snapshot is incomplete. No proposal is permitted until the source volume is reviewed.';
   elsif b->'customer'->>'messagePreference'='none' then why:='Messaging permission is off. Observation continues without proposing care actions.';
   elsif exists(select 1 from ambassadors_local_merchant.delays d where d.org_id=o.org_id and d.customer_id=o.customer_id) then why:='A merchant-reported delivery delay exists outside this observer’s supported case workflow. Review the merchant issue before proposing a check-in.';
   elsif jsonb_array_length(b->'issues')>0 then why:='Known issues are awaiting an existing approval or customer action, or this source was already reviewed. No new action is proposed.';
   elsif b->'customer'->>'messagePreference'<>'proactive' then why:='Only transactional contact is permitted. No eligible operational issue currently needs a new review.';
   else why:='No new eligible care action was found. Previously reviewed or dismissed source revisions will not be proposed again.';end if;
  end if;
  end if;
 end if;
 if next_state in ('consent_withdrawn','expired','budget_exhausted') then
  update ambassadors_local_relationship_objectives.proposals set state='superseded',decided_at=at_time,decided_by=p_actor where objective_id=o.id and state='pending';
 end if;
 update ambassadors_local_relationship_objectives.objectives set state=next_state,reason=why,version=version+1,
  last_brain_fingerprint=b->>'fingerprint',last_evaluated_at=at_time,evaluations=o.evaluations,
  next_wake_at=case when next_state in ('waiting','review_required') then at_time+interval '15 minutes' else null end where id=o.id returning * into o;
 insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,'evaluated',o.version,o.reason);
 return o;
end $$;
create or replace function public.ambassadors_relationship_workspace(p_org text,p_actor text,p_customer text) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; b jsonb; active_proposal jsonb; history jsonb; result jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
 if to_regprocedure('ambassadors_local_relationship_knowledge.retrieval(text,text,jsonb,text)') is not null then
  b:=b||jsonb_build_object('retrieval',ambassadors_local_relationship_knowledge.retrieval(p_org,p_customer,b,null));
 end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=p_customer order by created_at desc,id desc limit 1;
 if o.id is not null then
  select ambassadors_local_relationship_objectives.proposal_json(p,
   o.state in ('waiting','review_required') and o.deadline_at>(b->>'asOf')::timestamptz and o.evaluations<2880 and ambassadors_local_relationship_objectives.proposal_current(p,b))
   into active_proposal from ambassadors_local_relationship_objectives.proposals p where p.objective_id=o.id and p.state='pending';
 end if;
 select coalesce(jsonb_agg(item order by created_at desc,id desc),'[]'::jsonb) into history from (
  select p.id,p.created_at,ambassadors_local_relationship_objectives.proposal_json(p,
   p.state<>'pending' or (o.id=p.objective_id and o.state in ('waiting','review_required') and o.deadline_at>(b->>'asOf')::timestamptz and o.evaluations<2880 and ambassadors_local_relationship_objectives.proposal_current(p,b))) item
  from ambassadors_local_relationship_objectives.proposals p where p.org_id=p_org and p.customer_id=p_customer order by p.created_at desc,p.id desc limit 20) rows;
 result:=jsonb_build_object('customerId',p_customer,'brain',b,'objective',case when o.id is null then null else ambassadors_local_relationship_objectives.objective_json(o) end,
  'runtime',jsonb_build_object('enabled',false,'lastWorkerCheckAt',(select last_check_at from ambassadors_local_relationship_objectives.worker_state where id)),
  'proposal',active_proposal,'history',history,'historyLimit',20);
 if o.id is not null and to_regprocedure('public.ambassadors_relationship_planner_get(text,text,text,uuid)') is not null then
  result:=result||jsonb_build_object('planner',public.ambassadors_relationship_planner_get(p_org,p_actor,p_customer,o.id));
 end if;
 return result;
end $$;
create or replace function public.ambassadors_relationship_command(p_org text,p_actor text,p_customer text,p_action text,p_objective uuid,p_expected_version integer,p_proposal uuid,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; prior ambassadors_local_relationship_objectives.commands; proposal ambassadors_local_relationship_objectives.proposals;
 fingerprint text; result jsonb; at_time timestamptz:=clock_timestamp();b jsonb;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_action is null or p_action not in ('start','check','pause','resume','stop','reviewed','dismissed') or p_key is null or length(p_key) not between 8 and 160
  or (p_action='start' and (p_objective is not null or p_expected_version is not null or p_proposal is not null))
  or (p_action<>'start' and (p_objective is null or p_expected_version is null or p_expected_version<1))
  or (p_action in ('reviewed','dismissed') and p_proposal is null) or (p_action not in ('reviewed','dismissed') and p_proposal is not null) then raise exception 'INVALID_INPUT';end if;
 fingerprint:=encode(public.digest(jsonb_build_array(p_customer,p_action,p_objective,p_expected_version,p_proposal)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_org||':'||p_actor||':'||p_key,0));
 select * into prior from ambassadors_local_relationship_objectives.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if prior.fingerprint<>fingerprint then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if p_action='start' then
  at_time:=clock_timestamp();
  if exists(select 1 from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=p_customer and state in ('waiting','review_required','paused')) then raise exception 'CONFLICT';end if;
  if not (select consented from public.customers where id=p_customer and org_id=p_org) then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_relationship_objectives.objectives(org_id,customer_id,state,reason,deadline_at,next_wake_at)
   values(p_org,p_customer,'waiting','Scheduled to observe canonical purchases and supported issues. No messages or operational actions are authorized.',at_time+interval '2592000 seconds',at_time) returning * into o;
 else
  select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if o.version<>p_expected_version then raise exception 'CONFLICT';end if;
  at_time:=clock_timestamp();
  if p_action='check' then
   if o.state not in ('waiting','review_required') then raise exception 'CONFLICT';end if;
   o:=ambassadors_local_relationship_objectives.evaluate(o.id,p_actor);
  elsif p_action in ('reviewed','dismissed') then
   if o.state<>'review_required' or o.deadline_at<=at_time or o.evaluations>=2880 then raise exception 'CONFLICT';end if;
   select * into proposal from ambassadors_local_relationship_objectives.proposals where id=p_proposal and objective_id=o.id and state='pending' for update;
   b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
   if proposal.id is null or not ambassadors_local_relationship_objectives.proposal_current(proposal,b) then raise exception 'CONFLICT';end if;
   update ambassadors_local_relationship_objectives.proposals set state=p_action,decided_at=at_time,decided_by=p_actor where id=proposal.id;
   update ambassadors_local_relationship_objectives.objectives set state='waiting',version=version+1,next_wake_at=at_time+interval '15 minutes',
    reason='The proposal was '||p_action||' by staff. No message, purchase, recovery offer, or operational approval was executed.' where id=o.id returning * into o;
  else
   if o.state not in ('waiting','review_required','paused') or (p_action='resume' and o.state<>'paused') or (p_action='pause' and o.state='paused') then raise exception 'CONFLICT';end if;
   if p_action='resume' and (o.deadline_at<=at_time or o.evaluations>=2880 or not (select consented from public.customers where id=p_customer and org_id=p_org)) then raise exception 'CONFLICT';end if;
   update ambassadors_local_relationship_objectives.objectives set state=case p_action when 'pause' then 'paused' when 'stop' then 'stopped' else 'waiting' end,
    version=version+1,next_wake_at=case when p_action='resume' then at_time else null end,
    reason=case p_action when 'pause' then 'Observation is paused by staff. The original deadline and check budget remain in force.' when 'stop' then 'Observation was stopped by staff. No future checks will run.' else 'Observation resumed within its original deadline and check budget.' end where id=o.id returning * into o;
   if p_action='stop' then update ambassadors_local_relationship_objectives.proposals set state='superseded',decided_at=at_time,decided_by=p_actor where objective_id=o.id and state='pending';end if;
  end if;
 end if;
 result:=jsonb_build_object('id',gen_random_uuid(),'action',p_action,'objectiveId',o.id,'customerId',p_customer,'actorId',p_actor,'idempotencyKey',p_key,'version',o.version,'createdAt',at_time);
 insert into ambassadors_local_relationship_objectives.commands(org_id,actor_id,idempotency_key,fingerprint,objective_id,receipt) values(p_org,p_actor,p_key,fingerprint,o.id,result);
 if p_action<>'check' then insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,p_action,o.version,o.reason);end if;
 return result;
end $$;
create or replace function public.ambassadors_relationship_due_tick(p_org text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare customer_key text;o ambassadors_local_relationship_objectives.objectives;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 update ambassadors_local_relationship_objectives.worker_state set last_check_at=clock_timestamp() where id;
 -- Match the customer-before-objective lock order of staff commands and commerce.
 select c.id into customer_key from public.customers c where c.org_id=p_org and exists(
  select 1 from ambassadors_local_relationship_objectives.objectives x where x.org_id=p_org and x.customer_id=c.id and x.state in ('waiting','review_required') and x.next_wake_at<=clock_timestamp())
  order by c.id for update of c skip locked limit 1;
 if customer_key is null then return jsonb_build_object('processed',false);end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=customer_key and state in ('waiting','review_required') and next_wake_at<=clock_timestamp() for update skip locked;
 if o.id is null then return jsonb_build_object('processed',false);end if;
 o:=ambassadors_local_relationship_objectives.evaluate(o.id,'relationship_worker');
 return jsonb_build_object('processed',true,'objectiveId',o.id,'state',o.state);
end $$;
revoke all on all functions in schema ambassadors_local_relationship_objectives from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_objectives to service_role;
revoke all on function public.ambassadors_relationship_workspace(text,text,text),public.ambassadors_relationship_command(text,text,text,text,uuid,integer,uuid,text),public.ambassadors_relationship_due_tick(text) from public,anon,authenticated;
grant execute on function public.ambassadors_relationship_workspace(text,text,text),public.ambassadors_relationship_command(text,text,text,text,uuid,integer,uuid,text),public.ambassadors_relationship_due_tick(text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-relationship-objectives.sql

-- BEGIN PORTED local-relationship-planning.sql
create schema if not exists ambassadors_local_relationship_planning;
revoke all on schema ambassadors_local_relationship_planning from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_planning to service_role;
alter table ambassadors_local_relationship_objectives.objectives add column if not exists planner_mode text not null default 'deterministic' check(planner_mode in ('deterministic','model_assisted'));
alter table ambassadors_local_relationship_objectives.objectives add column if not exists planner_epoch integer not null default 0;
create table if not exists ambassadors_local_relationship_planning.config(id boolean primary key default true check(id),enabled boolean not null default false);
insert into ambassadors_local_relationship_planning.config(id) values(true) on conflict do nothing;
create table if not exists ambassadors_local_relationship_planning.attempts(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 org_id text not null,customer_id text not null,epoch integer not null,fingerprint text not null,bundle jsonb not null,brain_fingerprint text not null,
 status text not null check(status in ('reserved','counting','generating','applied','waiting','unknown','failed','invalid','stale')),
 owner uuid,fence bigint not null default 0,lease_until timestamptz,count_started boolean not null default false,generation_started boolean not null default false,
 input_tokens_counted integer,input_tokens_known integer,output_tokens_known integer,provider_response_id text,model text,
 tokens_reserved integer not null default 6600,cost_reserved integer not null default 7200,cost_known integer not null default 0,
 envelope jsonb,error_code text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(objective_id,fingerprint),check(tokens_reserved>=0 and cost_reserved>=0 and cost_known>=0)
);
create unique index if not exists relationship_unique_provider_response on ambassadors_local_relationship_planning.attempts(provider_response_id) where provider_response_id is not null;
create unique index if not exists relationship_one_live_attempt on ambassadors_local_relationship_planning.attempts(objective_id) where status in ('reserved','counting','generating');
create table if not exists ambassadors_local_relationship_planning.plans(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 attempt_id uuid not null unique references ambassadors_local_relationship_planning.attempts(id) on delete cascade,revision integer not null,body jsonb not null,created_at timestamptz not null default clock_timestamp(),unique(objective_id,revision)
);
do $$ declare t text;begin
 foreach t in array array['config','attempts','plans'] loop
  execute format('alter table ambassadors_local_relationship_planning.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_relationship_planning.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_relationship_planning.%I to service_role',t);
  if t<>'plans' then execute format('grant update on ambassadors_local_relationship_planning.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_planning' and tablename=t and policyname='service_only') then execute format('create policy service_only on ambassadors_local_relationship_planning.%I for all to service_role using(true) with check(true)',t);end if;
 end loop;
end $$;
drop trigger if exists relationship_plans_immutable on ambassadors_local_relationship_planning.plans;
create trigger relationship_plans_immutable before update or delete on ambassadors_local_relationship_planning.plans for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_relationship_planning.epoch_guard() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if new.planner_mode<>old.planner_mode or (new.state<>old.state and (new.state in ('paused','stopped','expired','budget_exhausted','consent_withdrawn') or old.state='paused')) then new.planner_epoch:=old.planner_epoch+1;
 elsif new.planner_epoch<>old.planner_epoch then raise exception 'CONFLICT';end if;
 return new;
end $$;
drop trigger if exists relationship_planning_epoch on ambassadors_local_relationship_objectives.objectives;
create trigger relationship_planning_epoch before update on ambassadors_local_relationship_objectives.objectives for each row execute function ambassadors_local_relationship_planning.epoch_guard();
-- Only relevant public context and the highest unseen eligible class enter a model request.
create or replace function ambassadors_local_relationship_planning.bundle(o ambassadors_local_relationship_objectives.objectives,b jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare rows jsonb;candidate jsonb;items jsonb:='[]';evidence jsonb;provenance jsonb;refs jsonb;facts jsonb;source_fact jsonb;i integer:=0;workflow jsonb;result jsonb;
begin
 select coalesce(jsonb_agg(c order by c->'source'->>'id'),'[]') into rows from ambassadors_local_relationship_objectives.candidates(b,o.org_id,o.customer_id) c
 where not exists(select 1 from ambassadors_local_relationship_objectives.proposals p where p.objective_id=o.id and p.kind=c->>'kind' and p.source_kind=c->'source'->>'kind' and p.source_id=c->'source'->>'id' and p.source_revision=c->'source'->>'revision');
 select coalesce(jsonb_agg(c order by c->'source'->>'id'),'[]') into rows from jsonb_array_elements(rows) c where
  case c->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end=(select min(case x->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end) from jsonb_array_elements(rows) x);
 facts:=jsonb_build_object('segment',b->'customer'->'profile'->'segment','preferredStyles',b->'customer'->'profile'->'preferredStyles','preferredColors',b->'customer'->'profile'->'preferredColors','budgetCents',b->'customer'->'profile'->'budgetCents',
  'routineInterests',coalesce(b->'customer'->'profile'->'beauty'->'routineInterests','[]'),'productPreferences',coalesce(b->'customer'->'profile'->'beauty'->'productPreferences','[]'),'messagePreference',b->'customer'->'messagePreference');
 evidence:=jsonb_build_array(jsonb_build_object('ref','profile_1','kind','profile','facts',facts));
 provenance:=jsonb_build_array(jsonb_build_object('ref','profile_1','kind','profile','sourceId',o.customer_id,'revision',b->'customer'->>'profileRevision','observedAt',b->>'asOf'));
 for candidate in select * from jsonb_array_elements(rows) loop
  i:=i+1;refs:=jsonb_build_array('profile_1','source_'||i);
  if candidate->'source'->>'kind'='purchase' then
   select p into source_fact from jsonb_array_elements(b->'purchases') p where p->>'id'=candidate->'source'->>'id';
   source_fact:=source_fact-'id'-'productId';
  else
   select issue_row||jsonb_build_object('productName',p.name,'productCategory',p.category) into source_fact from jsonb_array_elements(b->'issues') issue_row left join public.products p on p.id=issue_row->>'productId' and p.org_id=o.org_id where issue_row->>'id'=candidate->'source'->>'id';
   source_fact:=source_fact-'id'-'purchaseId'-'productId'-'revision';
  end if;
  evidence:=evidence||jsonb_build_array(jsonb_build_object('ref','source_'||i,'kind',candidate->'source'->>'kind','facts',source_fact));
  provenance:=provenance||jsonb_build_array(jsonb_build_object('ref','source_'||i,'kind',candidate->'source'->>'kind','sourceId',candidate->'source'->>'id','revision',candidate->'source'->>'revision','observedAt',b->>'asOf'));
  if candidate->>'kind'='post_purchase_check_in' then
   select w into workflow from jsonb_array_elements(b->'business'->'workflows') w where w->>'id'='personalized_followup';
   refs:=refs||jsonb_build_array('workflow_'||i);
   evidence:=evidence||jsonb_build_array(jsonb_build_object('ref','workflow_'||i,'kind','workflow','facts',jsonb_build_object('name','Post-purchase care','enabled',workflow->'enabled')));
   provenance:=provenance||jsonb_build_array(jsonb_build_object('ref','workflow_'||i,'kind','workflow','sourceId',workflow->>'id','revision',workflow->>'revision','observedAt',b->>'asOf'));
  end if;
  items:=items||jsonb_build_array(candidate||jsonb_build_object('ref','candidate_'||i,'evidenceRefs',refs));
 end loop;
 result:=jsonb_build_object('candidates',items,'evidence',provenance,'input',jsonb_build_object('allowWait',coalesce(rows->0->>'kind'='post_purchase_check_in',false),'evidence',evidence,
  'candidates',coalesce((select jsonb_agg(jsonb_build_object('ref',c->>'ref','kind',c->>'kind','evidenceRefs',c->'evidenceRefs') order by c->>'ref') from jsonb_array_elements(items) c),'[]')));
 if to_regprocedure('ambassadors_local_relationship_knowledge.augment_bundle(ambassadors_local_relationship_objectives.objectives,jsonb,jsonb)') is not null then
  return ambassadors_local_relationship_knowledge.augment_bundle(o,b,result);
 end if;
 return result;
end $$;
create or replace function ambassadors_local_relationship_planning.fingerprint(bundle jsonb) returns text language sql immutable security invoker set search_path=pg_catalog,public as $$
 select encode(public.digest(jsonb_build_array('care-planner-v1',bundle->'input',(select coalesce(jsonb_agg(c->'source' order by c->>'ref'),'[]') from jsonb_array_elements(bundle->'candidates') c),bundle->'retrieval'->>'fingerprint')::text,'sha256'),'hex');
$$;
create or replace function ambassadors_local_relationship_planning.attempt_json(a ambassadors_local_relationship_planning.attempts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',a.id,'objectiveId',a.objective_id,'customerId',a.customer_id,'status',a.status,'createdAt',a.created_at,'updatedAt',a.updated_at,'errorCode',a.error_code,
  'inputTokensCounted',a.input_tokens_counted,'providerResponseId',a.provider_response_id,'model',a.model,'inputTokensKnown',a.input_tokens_known,'outputTokensKnown',a.output_tokens_known);
$$;
create or replace function ambassadors_local_relationship_planning.claim_json(a ambassadors_local_relationship_planning.attempts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',a.id,'owner',a.owner,'fence',a.fence,'objectiveId',a.objective_id,'customerId',a.customer_id,'input',a.bundle->'input','status',a.status,'countStarted',a.count_started,'generationStarted',a.generation_started,'inputTokensCounted',a.input_tokens_counted,'envelope',a.envelope);
$$;
create or replace function ambassadors_local_relationship_planning.applicable(a ambassadors_local_relationship_planning.attempts) returns boolean language plpgsql stable security invoker set search_path=pg_catalog as $$
declare o ambassadors_local_relationship_objectives.objectives;b jsonb;begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=a.objective_id;
 if o.id is null or o.planner_mode<>'model_assisted' or o.planner_epoch<>a.epoch or o.state not in ('waiting','review_required') or o.deadline_at<=clock_timestamp() or o.evaluations>=2880
  or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) then return false;end if;
 b:=ambassadors_local_relationship_objectives.brain(o.org_id,o.customer_id);
 return ambassadors_local_relationship_planning.fingerprint(ambassadors_local_relationship_planning.bundle(o,b))=a.fingerprint
  and not exists(select 1 from ambassadors_local_relationship_objectives.proposals p where p.objective_id=o.id and p.state='pending');
end $$;
create or replace function ambassadors_local_relationship_planning.reserve(p_objective uuid,b jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives;a ambassadors_local_relationship_planning.attempts;bundle jsonb;fp text;turns integer;tokens bigint;cost bigint;
begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective;
 if o.planner_mode<>'model_assisted' or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) then return jsonb_build_object('handled',false);end if;
 select * into a from ambassadors_local_relationship_planning.attempts where objective_id=o.id and status in ('reserved','counting','generating','unknown') order by created_at desc limit 1;
 if a.id is not null then return jsonb_build_object('handled',true,'reason',case when a.status='unknown' then 'The model planning result is uncertain. Further model calls are blocked; a Manager can choose deterministic care rules.' else 'A bounded model planning attempt is pending. No care proposal has been chosen yet.' end);end if;
 bundle:=ambassadors_local_relationship_planning.bundle(o,b);fp:=ambassadors_local_relationship_planning.fingerprint(bundle);
 if jsonb_array_length(bundle->'candidates')=0 then return jsonb_build_object('handled',false);end if;
 select * into a from ambassadors_local_relationship_planning.attempts where objective_id=o.id and fingerprint=fp;
 if a.id is not null then return jsonb_build_object('handled',a.status='waiting','reason','The model chose to wait for materially new evidence. No repeated model call is needed.');end if;
 select count(*),coalesce(sum(coalesce(input_tokens_known,0)+coalesce(output_tokens_known,0)+tokens_reserved),0),coalesce(sum(cost_known+cost_reserved),0) into turns,tokens,cost from ambassadors_local_relationship_planning.attempts where objective_id=o.id;
 if turns>=4 or tokens+6600>26400 or cost+7200>30000 then return jsonb_build_object('handled',false);end if;
 insert into ambassadors_local_relationship_planning.attempts(objective_id,org_id,customer_id,epoch,fingerprint,bundle,brain_fingerprint,status)
  values(o.id,o.org_id,o.customer_id,o.planner_epoch,fp,bundle,b->>'fingerprint','reserved');
 return jsonb_build_object('handled',true,'reason','A bounded model planning attempt is reserved. The model will select an eligible next step before any proposal is saved.');
end $$;
create or replace function public.ambassadors_relationship_planner_configure(p_enabled boolean) returns void language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_enabled is null then raise exception 'INVALID_INPUT';end if;
 update ambassadors_local_relationship_planning.config set enabled=p_enabled where id;
end $$;
create or replace function public.ambassadors_relationship_planner_mode(p_org text,p_actor text,p_customer text,p_objective uuid,p_expected_version integer,p_mode text,p_key text,p_runtime_enabled boolean default true) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives;prior ambassadors_local_relationship_objectives.commands;fp text;result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_mode is null or p_mode not in ('deterministic','model_assisted') or p_objective is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array(p_customer,'planner_mode',p_objective,p_expected_version,p_mode)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_org||':'||p_actor||':'||p_key,0));
 select * into prior from ambassadors_local_relationship_objectives.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org for update;if not found then raise exception 'NOT_FOUND';end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if o.version<>p_expected_version or o.state not in ('waiting','review_required','paused') or o.deadline_at<=clock_timestamp() then raise exception 'CONFLICT';end if;
 if p_mode='model_assisted' and (not coalesce(p_runtime_enabled,false) or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) or not (select consented from public.customers where id=p_customer and org_id=p_org)) then raise exception 'NOT_CONFIGURED';end if;
 update ambassadors_local_relationship_objectives.objectives set planner_mode=p_mode,version=version+1,
  reason=case when p_mode='model_assisted' then 'A Manager enabled bounded model planning. Existing care work and all operational approvals remain in force.' else 'A Manager selected deterministic care rules. Saved model receipts and budgets are preserved.' end,
  next_wake_at=case when state in ('waiting','review_required') then clock_timestamp() else null end where id=o.id returning * into o;
 update ambassadors_local_relationship_planning.attempts set status='stale',tokens_reserved=0,cost_reserved=0,error_code='MODE_CHANGED',updated_at=clock_timestamp()
  where objective_id=o.id and status='reserved';
 result:=jsonb_build_object('id',gen_random_uuid(),'action','planner_mode','mode',p_mode,'objectiveId',o.id,'customerId',p_customer,'actorId',p_actor,'idempotencyKey',p_key,'version',o.version,'createdAt',clock_timestamp());
 insert into ambassadors_local_relationship_objectives.commands(org_id,actor_id,idempotency_key,fingerprint,objective_id,receipt) values(p_org,p_actor,p_key,fp,o.id,result);
 insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,'planner_mode',o.version,o.reason);
 return result;
end $$;
create or replace function ambassadors_local_relationship_planning.lock_attempt(p_id uuid,p_owner uuid,p_fence bigint) returns ambassadors_local_relationship_planning.attempts language plpgsql security invoker set search_path=pg_catalog as $$
declare a ambassadors_local_relationship_planning.attempts;begin
 perform 1 from public.customers c where c.id=(select customer_id from ambassadors_local_relationship_planning.attempts where id=p_id) for update;
 perform 1 from ambassadors_local_relationship_objectives.objectives o where o.id=(select objective_id from ambassadors_local_relationship_planning.attempts where id=p_id) for update;
 select * into a from ambassadors_local_relationship_planning.attempts where id=p_id for update;
 if a.id is null or p_owner is null or a.owner is distinct from p_owner or p_fence is null or a.fence<>p_fence then raise exception 'CONFLICT';end if;
 return a;
end $$;
create or replace function public.ambassadors_relationship_planning_claim(p_owner uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare customer_key text;a ambassadors_local_relationship_planning.attempts;begin
 if p_owner is null then raise exception 'INVALID_INPUT';end if;
 -- A claim schedules work only. Provider phases and application acquire the knowledge fence and recheck.
 select c.id into customer_key from public.customers c where c.org_id='northline' and exists(select 1 from ambassadors_local_relationship_planning.attempts x where x.customer_id=c.id and x.org_id=c.org_id
  and ((x.status='reserved' and (x.owner is null or x.lease_until<=clock_timestamp())) or (x.status in ('counting','generating','unknown') and x.lease_until<=clock_timestamp() and (x.status<>'unknown' or (x.envelope is not null and ((x.input_tokens_known is not null and x.output_tokens_known is not null) or x.envelope->>'errorCode'='PROVIDER_REJECTED')))))) order by c.id for update of c skip locked limit 1;
 if customer_key is null then return null;end if;
 perform 1 from ambassadors_local_relationship_objectives.objectives o where o.customer_id=customer_key and o.id in (select objective_id from ambassadors_local_relationship_planning.attempts where customer_id=customer_key and status in ('reserved','counting','generating','unknown')) for update;
 select * into a from ambassadors_local_relationship_planning.attempts where customer_id=customer_key and ((status='reserved' and (owner is null or lease_until<=clock_timestamp())) or (status in ('counting','generating','unknown') and lease_until<=clock_timestamp() and (status<>'unknown' or (envelope is not null and ((input_tokens_known is not null and output_tokens_known is not null) or envelope->>'errorCode'='PROVIDER_REJECTED'))))) order by created_at,id for update limit 1;
 if a.status in ('counting','generating','unknown') and not (
   (a.status='counting' and a.input_tokens_counted is not null and not a.generation_started)
   or (a.envelope is not null and ((a.input_tokens_known is not null and a.output_tokens_known is not null) or a.envelope->>'errorCode'='PROVIDER_REJECTED'))) then
  update ambassadors_local_relationship_planning.attempts set status='unknown',error_code='LEASE_EXPIRED_PROVIDER_STEP',updated_at=clock_timestamp() where id=a.id;return null;
 end if;
 if a.envelope is null and not ambassadors_local_relationship_planning.applicable(a) then
  update ambassadors_local_relationship_planning.attempts set status='stale',tokens_reserved=0,cost_reserved=0,error_code='CONTEXT_CHANGED',updated_at=clock_timestamp() where id=a.id;return null;
 end if;
 update ambassadors_local_relationship_planning.attempts set owner=p_owner,fence=fence+1,lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=a.id returning * into a;
 return ambassadors_local_relationship_planning.claim_json(a);
end $$;
create or replace function public.ambassadors_relationship_planning_step(p_id uuid,p_owner uuid,p_fence bigint,p_step text,p_count integer default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare a ambassadors_local_relationship_planning.attempts;requests integer;begin
 if p_step is distinct from 'counted' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if to_regprocedure('ambassadors_local_relationship_knowledge.planning_fence(text)') is not null then perform ambassadors_local_relationship_knowledge.planning_fence('northline');end if;
 end if;
 a:=ambassadors_local_relationship_planning.lock_attempt(p_id,p_owner,p_fence);
 if p_step='counted' then
  if a.status<>'counting' then raise exception 'CONFLICT';end if;
  if p_count is null or p_count<=0 then raise exception 'INVALID_INPUT';end if;
  update ambassadors_local_relationship_planning.attempts set input_tokens_counted=p_count,
   status=case when p_count>6000 then 'failed' else status end,tokens_reserved=case when p_count>6000 then 0 else p_count+600 end,
   cost_reserved=case when p_count>6000 then 0 else ceil(p_count*0.75)::integer+2700 end,error_code=case when p_count>6000 then 'INPUT_TOKEN_LIMIT' else null end,updated_at=clock_timestamp() where id=a.id returning * into a;
  if a.status='failed' then return null;end if;
  return ambassadors_local_relationship_planning.claim_json(a);
 end if;
 if p_step is null or p_step not in ('counting','generating') or (p_step='counting' and a.status<>'reserved') or (p_step='generating' and (a.status<>'counting' or a.input_tokens_counted is null or a.input_tokens_counted>6000)) then raise exception 'CONFLICT';end if;
 if a.lease_until<=clock_timestamp() or not ambassadors_local_relationship_planning.applicable(a) then
  update ambassadors_local_relationship_planning.attempts set status='stale',tokens_reserved=0,cost_reserved=0,error_code='CONTEXT_CHANGED',updated_at=clock_timestamp() where id=a.id;return null;
 end if;
 select count(*) into requests from ambassadors_local_relationship_planning.attempts where objective_id=a.objective_id and (case when p_step='counting' then count_started else generation_started end);
 if requests>=4 then raise exception 'CONFLICT';end if;
 update ambassadors_local_relationship_planning.attempts set status=p_step,count_started=count_started or p_step='counting',generation_started=generation_started or p_step='generating',updated_at=clock_timestamp() where id=a.id returning * into a;
 return ambassadors_local_relationship_planning.claim_json(a);
end $$;
-- Historical evidence can settle after lease/mode loss; application is separately fenced.
create or replace function public.ambassadors_relationship_planning_record(p_id uuid,p_owner uuid,p_fence bigint,p_envelope jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare a ambassadors_local_relationship_planning.attempts;input_n integer;output_n integer;known boolean;begin
 a:=ambassadors_local_relationship_planning.lock_attempt(p_id,p_owner,p_fence);
 if not a.generation_started or p_envelope is null or jsonb_typeof(p_envelope)<>'object' then raise exception 'CONFLICT';end if;
 if a.envelope is not null then if a.envelope<>p_envelope then raise exception 'CONFLICT';end if;return ambassadors_local_relationship_planning.attempt_json(a);end if;
 input_n:=(p_envelope->>'inputTokensKnown')::integer;output_n:=(p_envelope->>'outputTokensKnown')::integer;
 known:=input_n is not null and input_n>=0 and output_n is not null and output_n>=0;
 update ambassadors_local_relationship_planning.attempts set envelope=p_envelope,provider_response_id=p_envelope->>'providerResponseId',model=p_envelope->>'model',
  input_tokens_known=case when input_n>=0 then input_n else null end,output_tokens_known=case when output_n>=0 then output_n else null end,
  tokens_reserved=case when known or p_envelope->>'errorCode'='PROVIDER_REJECTED' then 0 else tokens_reserved end,
  cost_reserved=case when known or p_envelope->>'errorCode'='PROVIDER_REJECTED' then 0 else cost_reserved end,
  cost_known=ceil(coalesce(greatest(input_n,0),0)*0.75+coalesce(greatest(output_n,0),0)*4.5)::integer,updated_at=clock_timestamp() where id=a.id returning * into a;
 return ambassadors_local_relationship_planning.attempt_json(a);
end $$;
create or replace function public.ambassadors_relationship_planning_finish(p_id uuid,p_owner uuid,p_fence bigint,p_status text,p_decision jsonb default null,p_error text default null) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare a ambassadors_local_relationship_planning.attempts;o ambassadors_local_relationship_objectives.objectives;b jsonb;c jsonb;refs jsonb;current_ok boolean;proposal_id uuid;plan_id uuid:=gen_random_uuid();prior_plan uuid;revision_n integer;body jsonb;summary text;policy_reason text;next_time timestamptz;raw_choice jsonb;
begin
 if p_status is null or p_status not in ('apply','unknown','failed','invalid') or coalesce(length(p_error),0)>80 then raise exception 'INVALID_INPUT';end if;
 select * into a from ambassadors_local_relationship_planning.attempts where id=p_id and owner=p_owner and fence=p_fence;
 if a.status in ('applied','waiting','failed','invalid','stale') then return ambassadors_local_relationship_planning.attempt_json(a);end if;
 if p_status='apply' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if to_regprocedure('ambassadors_local_relationship_knowledge.planning_fence(text)') is not null then perform ambassadors_local_relationship_knowledge.planning_fence('northline');end if;
 end if;
 a:=ambassadors_local_relationship_planning.lock_attempt(p_id,p_owner,p_fence);
 if a.status in ('applied','waiting','failed','invalid','stale') then return ambassadors_local_relationship_planning.attempt_json(a);end if;
 if p_status<>'apply' then
  update ambassadors_local_relationship_planning.attempts set status=p_status,error_code=p_error,
   tokens_reserved=case when p_status='failed' and not generation_started then 0 else tokens_reserved end,
   cost_reserved=case when p_status='failed' and not generation_started then 0 else cost_reserved end,updated_at=clock_timestamp() where id=a.id returning * into a;
  return ambassadors_local_relationship_planning.attempt_json(a);
 end if;
 if not a.generation_started or a.envelope is null or a.envelope->>'errorCode' is not null or a.model is distinct from 'gpt-5.4-mini-2026-03-17' or a.provider_response_id is null or a.input_tokens_known is null or a.output_tokens_known is null or a.input_tokens_known>6000 or a.output_tokens_known>600 then raise exception 'CONFLICT';end if;
 if p_decision is null or jsonb_typeof(p_decision)<>'object' or jsonb_typeof(p_decision->'evidenceRefs')<>'array' or jsonb_array_length(p_decision->'evidenceRefs')=0
  or exists(select 1 from jsonb_array_elements_text(p_decision->'evidenceRefs') ref where not exists(select 1 from jsonb_array_elements(a.bundle->'evidence') e where e->>'ref'=ref))
  or (select count(*)<>count(distinct value) from jsonb_array_elements_text(p_decision->'evidenceRefs')) then raise exception 'INVALID_INPUT';end if;
 raw_choice:=jsonb_strip_nulls(a.envelope->'rawDecision');
 if raw_choice is null or jsonb_typeof(raw_choice)<>'object' or (select count(*) from jsonb_object_keys(p_decision))<>3
  or raw_choice-'evidenceRefs' is distinct from p_decision-'evidenceRefs' or jsonb_typeof(raw_choice->'evidenceRefs') is distinct from 'array'
  or ((raw_choice->'evidenceRefs') @> (p_decision->'evidenceRefs')) is not true or ((p_decision->'evidenceRefs') @> (raw_choice->'evidenceRefs')) is not true then raise exception 'INVALID_INPUT';end if;
 if p_decision->>'capability'='propose_care' then
  select x into c from jsonb_array_elements(a.bundle->'candidates') x where x->>'ref'=p_decision->>'candidateRef';
  if c is null or ((p_decision->'evidenceRefs') @> (c->'evidenceRefs')) is not true or ((c->'evidenceRefs') @> (p_decision->'evidenceRefs')) is not true then raise exception 'INVALID_INPUT';end if;
 elsif p_decision->>'capability'='wait' then
  if not (a.bundle->'input'->>'allowWait')::boolean or p_decision->>'reasonCode' not in ('await_new_evidence','no_suitable_candidate') then raise exception 'INVALID_INPUT';end if;
 else raise exception 'INVALID_INPUT';end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=a.objective_id;
 b:=ambassadors_local_relationship_objectives.brain(a.org_id,a.customer_id);
 current_ok:=a.lease_until>clock_timestamp() and ambassadors_local_relationship_planning.applicable(a);
 if current_ok and p_decision->>'capability'='propose_care' then
  insert into ambassadors_local_relationship_objectives.proposals(objective_id,org_id,customer_id,kind,title,rationale,source_kind,source_id,source_revision,evidence)
   values(o.id,o.org_id,o.customer_id,c->>'kind',c->>'title',c->>'rationale',c->'source'->>'kind',c->'source'->>'id',c->'source'->>'revision',c->'evidence') returning id into proposal_id;
 end if;
 next_time:=case when current_ok then clock_timestamp()+interval '900 seconds' else null end;
 summary:=case when c is not null then 'The model selected: '||(c->>'title')||'. This is a proposal for staff review.' else 'The model selected a wait for materially new evidence before proposing optional care.' end;
 policy_reason:=case when not current_ok then 'The saved model choice no longer has current application authority. No care proposal was created.' when c is not null then 'Current source evidence, permissions and care eligibility permit this review proposal. Operational approvals remain separate.' else 'Optional post-purchase care may wait. The observer will check again without repeating this unchanged model input.' end;
 select id,revision+1 into prior_plan,revision_n from ambassadors_local_relationship_planning.plans where objective_id=o.id order by revision desc limit 1;
 refs:=coalesce((select jsonb_agg(e order by e->>'ref') from jsonb_array_elements(a.bundle->'evidence') e where p_decision->'evidenceRefs' ? (e->>'ref')),'[]');
 body:=jsonb_build_object('id',plan_id,'attemptId',a.id,'objectiveId',o.id,'customerId',a.customer_id,'revision',coalesce(revision_n,1),'supersedesId',prior_plan,
  'brainFingerprint',a.brain_fingerprint,'summary',summary,
  'decision',case when c is not null then jsonb_build_object('capability','propose_care','kind',c->>'kind','source',c->'source') else jsonb_build_object('capability','wait','reasonCode',p_decision->>'reasonCode') end,
  'evidence',refs,'steps',jsonb_build_array(jsonb_build_object('label',case when c is not null then c->>'title' else 'Wait for new relationship evidence' end,'status',case when c is not null then 'proposed' else 'waiting' end)),
  'policy',jsonb_build_object('status',case when not current_ok then 'blocked' when c is not null then 'allowed' else 'waiting' end,'reason',policy_reason),
  'applicability',case when current_ok then 'current' else 'stale' end,'proposalId',proposal_id,'createdAt',clock_timestamp(),'nextWakeAt',next_time);
 if a.bundle ? 'retrieval' then body:=body||jsonb_build_object('retrieval',a.bundle->'retrieval');end if;
 insert into ambassadors_local_relationship_planning.plans(id,objective_id,attempt_id,revision,body) values(plan_id,o.id,a.id,coalesce(revision_n,1),body);
 update ambassadors_local_relationship_planning.attempts set status=case when not current_ok then 'stale' when c is null then 'waiting' else 'applied' end,
  error_code=case when not current_ok then 'CONTEXT_CHANGED' else null end,updated_at=clock_timestamp() where id=a.id returning * into a;
 if current_ok then
  update ambassadors_local_relationship_objectives.objectives set state=case when c is null then 'waiting' else 'review_required' end,version=version+1,
   reason=policy_reason,next_wake_at=next_time,last_brain_fingerprint=b->>'fingerprint' where id=o.id returning * into o;
  insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,'relationship_planner','model_plan_applied',o.version,policy_reason);
 end if;
 return ambassadors_local_relationship_planning.attempt_json(a);
end $$;
create or replace function public.ambassadors_relationship_planner_get(p_org text,p_actor text,p_customer text,p_objective uuid) returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare o ambassadors_local_relationship_objectives.objectives;a ambassadors_local_relationship_planning.attempts;p ambassadors_local_relationship_planning.plans;b jsonb;active boolean;plan jsonb;turns integer;counts integer;generations integer;inputs bigint;outputs bigint;reserved bigint;cost bigint;held bigint;state text;why text;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into a from ambassadors_local_relationship_planning.attempts where objective_id=o.id order by created_at desc,id desc limit 1;
 select * into p from ambassadors_local_relationship_planning.plans where objective_id=o.id order by revision desc limit 1;
 select count(*),count(*) filter(where count_started),count(*) filter(where generation_started),coalesce(sum(input_tokens_known),0),coalesce(sum(output_tokens_known),0),coalesce(sum(tokens_reserved),0),coalesce(sum(cost_known),0),coalesce(sum(cost_reserved),0)
  into turns,counts,generations,inputs,outputs,reserved,cost,held from ambassadors_local_relationship_planning.attempts where objective_id=o.id;
 if p.id is not null then
  b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
  active:=o.state in ('waiting','review_required') and o.deadline_at>(b->>'asOf')::timestamptz and o.evaluations<2880
   and case when p.body->>'proposalId' is not null then exists(select 1 from ambassadors_local_relationship_objectives.proposals q where q.id=(p.body->>'proposalId')::uuid and q.state='pending' and ambassadors_local_relationship_objectives.proposal_current(q,b))
    else o.planner_mode='model_assisted' and (select epoch=o.planner_epoch from ambassadors_local_relationship_planning.attempts where id=p.attempt_id) and ambassadors_local_relationship_planning.fingerprint(ambassadors_local_relationship_planning.bundle(o,b))=(select fingerprint from ambassadors_local_relationship_planning.attempts where id=p.attempt_id) end;
  if active and p.body ? 'retrieval' and to_regprocedure('ambassadors_local_relationship_knowledge.retrieval(text,text,jsonb,text)') is not null then
   active:=p.body->'retrieval'->>'fingerprint'=ambassadors_local_relationship_knowledge.retrieval(p_org,p_customer,b,p.body->'decision'->>'kind')->>'fingerprint';
  end if;
  plan:=p.body||jsonb_build_object('applicability',case when active then 'current' else 'stale' end);
 end if;
 if o.planner_mode='deterministic' or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) then state:='disabled';why:='Deterministic care rules are active. Historical model attempts and their budgets remain visible.';
 elsif a.status='unknown' then state:='unknown';why:='A provider result is uncertain. Automatic model calls are blocked; a Manager can select deterministic care rules.';
 elsif o.state not in ('waiting','review_required') then state:='blocked';why:='The objective is not active for model planning.';
 elsif a.status in ('reserved','counting','generating') then state:=a.status;why:='A bounded planning attempt is pending; no new care proposal is implied.';
 elsif turns>=4 or inputs+outputs+reserved>=26400 or cost+held>=30000 then state:='budget_exhausted';why:='The model planning budget is exhausted. New eligible work uses deterministic care rules.';
 elsif a.status in ('failed','invalid') then state:='failed';why:='The last model attempt did not produce an applicable choice. Care rules can handle the unchanged source.';
 elsif a.status='waiting' and active then state:='waiting';why:='The model chose to wait for materially new evidence; the observer continues checking.';
 elsif a.status='applied' and active then state:='ready';why:='The model selected a source-grounded proposal; current policy validation is shown separately.';
 else state:='idle';why:='No model request is currently pending. Only materially new eligible context can use another turn.';end if;
 return jsonb_build_object('mode',o.planner_mode,'enabled',(select enabled from ambassadors_local_relationship_planning.config where id),'status',state,'reason',why,'policyVersion','care-planner-v1',
  'latestAttempt',case when a.id is null then null else ambassadors_local_relationship_planning.attempt_json(a) end,'latestPlan',plan,
  'budget',jsonb_build_object('maxTurns',4,'turnsUsed',turns,'countRequestsUsed',counts,'generationRequestsUsed',generations,'maxInputTokensPerTurn',6000,'maxOutputTokensPerTurn',600,'maxTokens',26400,
   'inputTokensKnown',inputs,'outputTokensKnown',outputs,'tokensReserved',reserved,'maxEstimatedCostMicros',30000,'estimatedCostKnownMicros',cost,'estimatedCostReservedMicros',held,'rateCardVersion','gpt-5.4-mini-standard-2026-11-01'));
end $$;
create or replace function ambassadors_local_relationship_objectives.objective_json(o ambassadors_local_relationship_objectives.objectives) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',o.id,'customerId',o.customer_id,'kind','relationship_care','state',o.state,'version',o.version,'reason',o.reason,
  'lastBrainFingerprint',o.last_brain_fingerprint,'createdAt',o.created_at,'deadlineAt',o.deadline_at,'lastEvaluatedAt',o.last_evaluated_at,
  'nextWakeAt',o.next_wake_at,'evaluations',o.evaluations,'maxEvaluations',2880,'cadenceSeconds',900,
  'modelCalls',(select count(*) from ambassadors_local_relationship_planning.attempts where objective_id=o.id and generation_started),'externalActions',0);
$$;
revoke all on all functions in schema ambassadors_local_relationship_planning from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_planning to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and (proname like 'ambassadors_relationship_planning_%' or proname like 'ambassadors_relationship_planner_%') loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-relationship-planning.sql

-- BEGIN PORTED local-relationship-knowledge.sql
create schema if not exists ambassadors_local_relationship_knowledge;
revoke all on schema ambassadors_local_relationship_knowledge from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_knowledge to service_role;
create table if not exists ambassadors_local_relationship_knowledge.fences(org_id text primary key references public.organizations(id) on delete cascade,revision bigint not null default 0);
insert into ambassadors_local_relationship_knowledge.fences(org_id) select id from public.organizations where id='northline' on conflict do nothing;
create or replace function ambassadors_local_relationship_knowledge.initialize_fence() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if new.id='northline' then insert into ambassadors_local_relationship_knowledge.fences(org_id) values(new.id) on conflict do nothing;end if;return new;
end $$;
drop trigger if exists relationship_knowledge_fence_seed on public.organizations;
create trigger relationship_knowledge_fence_seed after insert on public.organizations for each row execute function ambassadors_local_relationship_knowledge.initialize_fence();
create table if not exists ambassadors_local_relationship_knowledge.heads(
 id uuid primary key default gen_random_uuid(),org_id text not null references public.organizations(id) on delete cascade,
 scope text not null check(scope in ('business','customer')),customer_id text references public.customers(id) on delete cascade,
 version integer not null default 0,latest_revision uuid,pending_revision uuid,reviewed_revision uuid,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 check((scope='customer')=(customer_id is not null))
);
create table if not exists ambassadors_local_relationship_knowledge.revisions(
 id uuid primary key default gen_random_uuid(),head_id uuid not null references ambassadors_local_relationship_knowledge.heads(id) on delete cascade,
 revision integer not null check(revision>0),title text not null check(length(title) between 1 and 120),body text not null check(length(body) between 10 and 1200),
 tags text[] not null default '{}',expires_at timestamptz not null,supersedes_revision_id uuid references ambassadors_local_relationship_knowledge.revisions(id),
 author_id text not null check(author_id='operator_demo'),sources jsonb not null,created_at timestamptz not null default clock_timestamp(),unique(head_id,revision)
);
create table if not exists ambassadors_local_relationship_knowledge.reviews(
 revision_id uuid primary key references ambassadors_local_relationship_knowledge.revisions(id) on delete cascade,
 decision text not null check(decision in ('approve','reject')),actor_id text not null check(actor_id='manager_demo'),notes text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_relationship_knowledge.retractions(
 revision_id uuid primary key references ambassadors_local_relationship_knowledge.revisions(id) on delete cascade,
 actor_id text not null check(actor_id='manager_demo'),reason text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_relationship_knowledge.commands(
 org_id text not null,actor_id text not null,key text not null,fingerprint text not null,head_id uuid not null references ambassadors_local_relationship_knowledge.heads(id) on delete cascade,
 receipt jsonb not null,created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,key)
);
do $$ declare t text;begin
 foreach t in array array['fences','heads','revisions','reviews','retractions','commands'] loop
  execute format('alter table ambassadors_local_relationship_knowledge.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_relationship_knowledge.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_relationship_knowledge.%I to service_role',t);
  if t in ('fences','heads') then execute format('grant update on ambassadors_local_relationship_knowledge.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_knowledge' and tablename=t and policyname='service_only') then execute format('create policy service_only on ambassadors_local_relationship_knowledge.%I for all to service_role using(true) with check(true)',t);end if;
  if t not in ('fences','heads') then
   execute format('drop trigger if exists knowledge_immutable on ambassadors_local_relationship_knowledge.%I',t);
   execute format('create trigger knowledge_immutable before update or delete on ambassadors_local_relationship_knowledge.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
  end if;
 end loop;
end $$;
create or replace function ambassadors_local_relationship_knowledge.planning_fence(p_org text) returns void language plpgsql security invoker set search_path=pg_catalog as $$ begin
 perform 1 from ambassadors_local_relationship_knowledge.fences where org_id=p_org for share;
 if not found then raise exception 'NOT_FOUND';end if;
end $$;
create or replace function ambassadors_local_relationship_knowledge.scope_json(h ambassadors_local_relationship_knowledge.heads) returns jsonb language sql immutable security invoker set search_path=pg_catalog as $$
 select case when h.scope='business' then jsonb_build_object('kind','business') else jsonb_build_object('kind','customer','customerId',h.customer_id) end;
$$;
-- No agent_memories or outgoing unaccepted response text is part of this source catalog.
create or replace function ambassadors_local_relationship_knowledge.canonical_sources(p_org text,p_customer text) returns setof jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 with facts as (
  select 'product'::text kind,p.id, to_jsonb(p)-'created_at' content,p.name label,'business'::text scope,null::text customer_id,p.created_at recorded_at,'canonical_record'::text trust
   from public.products p where p.org_id=p_org
  union all
  select 'approved_playbook',p.id::text,to_jsonb(p)-'created_at',p.code,'business',null,p.approved_at,'approved_procedure'
   from public.playbooks p where p.org_id=p_org and p.status='approved' and p.enabled and p.approved_by is not null
  union all
  select 'customer_profile',c.id,jsonb_build_object('profile',to_jsonb(c)-'created_at','notes',x.notes,'revision',coalesce(x.revision,0),'messagePreference',coalesce(x.message_preference,'proactive')),c.name||' profile','customer',c.id,coalesce(x.updated_at,c.created_at),'canonical_record'
   from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.id=p_customer and c.consented
  union all
  select 'recommendation_feedback',v.product_id,jsonb_build_object('value',v.value,'updatedAt',v.updated_at,'productName',p.name),'Feedback: '||p.name,'customer',v.customer_id,v.updated_at,'customer_stated'
   from ambassadors_local_feedback.votes v join public.products p on p.id=v.product_id and p.org_id=v.org_id join public.customers c on c.id=v.customer_id and c.org_id=v.org_id
   where v.org_id=p_org and v.customer_id=p_customer and c.consented
  union all
  select 'incoming_reply',r.id::text,jsonb_build_object('text',r.text,'version',r.version,'status',r.status,'receivedAt',r.received_at),'Incoming customer message','customer',r.customer_id,r.received_at,'customer_message'
   from ambassadors_local_replies.replies r join public.customers c on c.id=r.customer_id and c.org_id=r.org_id where r.org_id=p_org and r.customer_id=p_customer and c.consented
  union all
  select 'order',o.id::text,to_jsonb(o),'Saved order: '||p.name,'customer',o.customer_id,o.created_at,'canonical_record'
   from public.orders o join public.products p on p.id=o.product_id and p.org_id=o.org_id join public.customers c on c.id=o.customer_id and c.org_id=o.org_id where o.org_id=p_org and o.customer_id=p_customer and c.consented
  union all
  select 'fulfillment_case',h.id::text,to_jsonb(h),'Fulfillment review','customer',h.customer_id,h.created_at,'canonical_record'
   from public.human_cases h join public.customers c on c.id=h.customer_id and c.org_id=h.org_id where h.org_id=p_org and h.customer_id=p_customer and c.consented
  union all
  select 'recovery_case',k.id::text,to_jsonb(k),'Delivery recovery','customer',k.customer_id,k.created_at,'canonical_record'
   from ambassadors_local_recovery.cases k join public.customers c on c.id=k.customer_id and c.org_id=k.org_id where k.org_id=p_org and k.customer_id=p_customer and c.consented
 ) select jsonb_build_object('kind',kind,'id',id,'revision',encode(public.digest(content::text,'sha256'),'hex'),'label',label,
   'scope',case when scope='business' then jsonb_build_object('kind','business') else jsonb_build_object('kind','customer','customerId',customer_id) end,'recordedAt',recorded_at,'trust',trust) from facts;
$$;
create or replace function ambassadors_local_relationship_knowledge.source_validity(r ambassadors_local_relationship_knowledge.revisions,h ambassadors_local_relationship_knowledge.heads,p_at timestamptz) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 with invalid as (select jsonb_build_object('kind',s->>'kind','id',s->>'id','reason',case when matched is null then 'unavailable' else 'changed' end) item
  from jsonb_array_elements(r.sources) s left join lateral(select c matched from ambassadors_local_relationship_knowledge.canonical_sources(h.org_id,h.customer_id) c where c->>'kind'=s->>'kind' and c->>'id'=s->>'id' limit 1) found on true
  where matched is null or matched->>'revision' is distinct from s->>'revision')
 select jsonb_build_object('status',case when exists(select 1 from invalid where item->>'reason'='unavailable') then 'unavailable' when exists(select 1 from invalid) then 'changed' else 'current' end,
  'checkedAt',p_at,'invalidRefs',coalesce((select jsonb_agg(item order by item->>'kind',item->>'id') from invalid),'[]'));
$$;
create or replace function ambassadors_local_relationship_knowledge.revision_json(p_id uuid,p_at timestamptz,p_full boolean default true) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_relationship_knowledge.revisions;h ambassadors_local_relationship_knowledge.heads;review ambassadors_local_relationship_knowledge.reviews;retracted ambassadors_local_relationship_knowledge.retractions;validity jsonb;state text;reason text;body jsonb;begin
 select * into r from ambassadors_local_relationship_knowledge.revisions where id=p_id;if not found then return null;end if;
 select * into h from ambassadors_local_relationship_knowledge.heads where id=r.head_id;
 select * into review from ambassadors_local_relationship_knowledge.reviews where revision_id=r.id;
 select * into retracted from ambassadors_local_relationship_knowledge.retractions where revision_id=r.id;
 validity:=ambassadors_local_relationship_knowledge.source_validity(r,h,p_at);
 state:=case when retracted.revision_id is not null then 'retracted' when review.decision='reject' then 'rejected' when review.decision='approve' and h.reviewed_revision<>r.id then 'superseded' when review.decision='approve' and r.expires_at<=p_at then 'expired' when review.decision='approve' then 'active' when h.pending_revision=r.id then 'proposed' else 'superseded' end;
 reason:=case when state='proposed' then 'PENDING_REVIEW' when state='rejected' then 'REJECTED' when state='superseded' then 'SUPERSEDED' when state='expired' then 'EXPIRED' when state='retracted' then 'RETRACTED'
  when h.customer_id is not null and not coalesce((select consented from public.customers where id=h.customer_id and org_id=h.org_id),false) then 'CONSENT_WITHDRAWN'
  when validity->>'status'='unavailable' then 'SOURCE_UNAVAILABLE' when validity->>'status'='changed' then 'SOURCE_CHANGED' else null end;
 body:=jsonb_build_object('id',r.id,'noteId',r.head_id,'revision',r.revision,'title',r.title,'state',state,'createdAt',r.created_at,'expiresAt',r.expires_at,'sourceValidity',validity,'eligibility',jsonb_build_object('eligible',reason is null,'reason',reason));
 if not p_full then return body;end if;
 return body||jsonb_build_object('scope',ambassadors_local_relationship_knowledge.scope_json(h),'body',r.body,'tags',to_jsonb(r.tags),'supersedesRevisionId',r.supersedes_revision_id,
  'author',jsonb_build_object('kind','operator_authored','actorId',r.author_id,'recordedAt',r.created_at),'sources',r.sources,
  'review',case when review.revision_id is null then null else jsonb_build_object('decision',review.decision,'actorId',review.actor_id,'decidedAt',review.created_at,'notes',review.notes) end,
  'retraction',case when retracted.revision_id is null then null else jsonb_build_object('actorId',retracted.actor_id,'retractedAt',retracted.created_at,'reason',retracted.reason) end,
  'trust',case when review.decision='approve' then 'manager_reviewed_context' else 'operator_proposed_context' end,'authority','context_only');
end $$;
create or replace function ambassadors_local_relationship_knowledge.head_json(h ambassadors_local_relationship_knowledge.heads,p_at timestamptz) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',h.id,'scope',ambassadors_local_relationship_knowledge.scope_json(h),'version',h.version,'updatedAt',h.updated_at,
  'latestRevision',ambassadors_local_relationship_knowledge.revision_json(h.latest_revision,p_at,false),'pendingRevision',ambassadors_local_relationship_knowledge.revision_json(h.pending_revision,p_at,false),
  'currentReviewedRevision',ambassadors_local_relationship_knowledge.revision_json(h.reviewed_revision,p_at,false));
$$;
create or replace function public.ambassadors_relationship_knowledge_sources(p_org text,p_actor text,p_scope text,p_customer text default null,p_cursor text default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare offset_n integer:=0;rows jsonb;total integer;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_scope is null or p_scope not in ('business','customer') or (p_scope='business' and p_customer is not null) or (p_scope='customer' and p_customer is null) then raise exception 'INVALID_INPUT';end if;
 if p_customer is not null and not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 if p_cursor is not null then if p_cursor!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;offset_n:=p_cursor::integer;end if;
 select count(*) into total from ambassadors_local_relationship_knowledge.canonical_sources(p_org,p_customer);
 select coalesce(jsonb_agg(s order by s->>'kind',s->>'id'),'[]') into rows from(select s from ambassadors_local_relationship_knowledge.canonical_sources(p_org,p_customer) s order by s->>'kind',s->>'id' offset offset_n limit 20) page;
 return jsonb_build_object('scope',case when p_scope='business' then jsonb_build_object('kind','business') else jsonb_build_object('kind','customer','customerId',p_customer) end,
  'sources',rows,'limit',20,'hasMore',total>offset_n+20,'nextCursor',case when total>offset_n+20 then (offset_n+20)::text else null end);
end $$;
create or replace function public.ambassadors_relationship_knowledge_detail(p_org text,p_actor text,p_note uuid,p_before integer default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare h ambassadors_local_relationship_knowledge.heads;at_time timestamptz:=clock_timestamp();history jsonb;total integer;last_n integer;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_note is null or (p_before is not null and p_before<1) then raise exception 'INVALID_INPUT';end if;
 select * into h from ambassadors_local_relationship_knowledge.heads where id=p_note and org_id=p_org;if not found then raise exception 'NOT_FOUND';end if;
 select count(*) into total from ambassadors_local_relationship_knowledge.revisions r where r.head_id=h.id and r.id is distinct from h.pending_revision and r.id is distinct from h.reviewed_revision and (p_before is null or r.revision<p_before);
 select coalesce(jsonb_agg(item order by n desc),'[]'),min(n) into history,last_n from (select r.revision n,ambassadors_local_relationship_knowledge.revision_json(r.id,at_time) item
  from ambassadors_local_relationship_knowledge.revisions r where r.head_id=h.id and r.id is distinct from h.pending_revision and r.id is distinct from h.reviewed_revision and (p_before is null or r.revision<p_before) order by r.revision desc limit 20) page;
 return jsonb_build_object('asOf',at_time,'head',ambassadors_local_relationship_knowledge.head_json(h,at_time),'pendingRevision',ambassadors_local_relationship_knowledge.revision_json(h.pending_revision,at_time),
  'currentReviewedRevision',ambassadors_local_relationship_knowledge.revision_json(h.reviewed_revision,at_time),'history',history,'historyLimit',20,'hasMoreHistory',total>20,'nextBeforeRevision',case when total>20 then last_n else null end);
end $$;
create or replace function public.ambassadors_relationship_knowledge_list(p_org text,p_actor text,p_scope text default null,p_customer text default null,p_filter text default 'all',p_cursor text default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare at_time timestamptz:=clock_timestamp();offset_n integer:=0;result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if (p_scope is not null and p_scope not in ('business','customer')) or p_filter is null or p_filter not in ('all','needs_review','active') or (p_scope='business' and p_customer is not null) then raise exception 'INVALID_INPUT';end if;
 if p_customer is not null and not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 if p_cursor is not null then if p_cursor!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;offset_n:=p_cursor::integer;end if;
 with scoped as materialized(select h.*,ambassadors_local_relationship_knowledge.head_json(h,at_time) body from ambassadors_local_relationship_knowledge.heads h where h.org_id=p_org
  and (p_scope is null or h.scope=p_scope) and (p_customer is null or h.customer_id=p_customer or (p_scope is null and h.scope='business'))),
 filtered as materialized(select * from scoped where p_filter='all' or (p_filter='needs_review' and pending_revision is not null) or (p_filter='active' and (body->'currentReviewedRevision'->'eligibility'->>'eligible')::boolean)),
 counts as(select count(*) total,count(*)filter(where pending_revision is not null) pending,count(*)filter(where (body->'currentReviewedRevision'->'eligibility'->>'eligible')::boolean) active,
  count(*)filter(where body->'currentReviewedRevision'->>'state'='expired') expired,count(*)filter(where body->'currentReviewedRevision'->>'state'='retracted') retracted,
  count(*)filter(where body->'currentReviewedRevision'->'sourceValidity'->>'status' in ('changed','unavailable')) invalid from filtered),
 page as(select * from filtered order by (pending_revision is not null) desc,updated_at desc,id offset offset_n limit 20)
 select jsonb_build_object('asOf',at_time,'filter',p_filter,'customerId',p_customer,'scope',coalesce(p_scope,'all'),
  'counts',jsonb_build_object('heads',total,'needsReview',pending,'active',active,'expired',expired,'retracted',retracted,'sourceInvalid',invalid),
  'heads',coalesce((select jsonb_agg(body order by (pending_revision is not null) desc,updated_at desc,id) from page),'[]'),'limit',20,'hasMore',total>offset_n+20,'nextCursor',case when total>offset_n+20 then (offset_n+20)::text else null end) into result from counts;
 return result;
end $$;
create or replace function public.ambassadors_relationship_knowledge_command(p_org text,p_actor text,p_action text,p_note uuid,p_revision uuid,p_input jsonb,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare h ambassadors_local_relationship_knowledge.heads;r ambassadors_local_relationship_knowledge.revisions;saved ambassadors_local_relationship_knowledge.commands;
 fp text;at_time timestamptz;scope_kind text;customer_key text;source_input jsonb;canonical jsonb;sources jsonb:='[]';tags_value text[];expires timestamptz;result jsonb;next_n integer;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_action is null or p_action not in ('propose','correct','review','retract') or p_key is null or length(p_key) not between 8 and 160 or jsonb_typeof(p_input) is distinct from 'object'
  or (p_action='propose' and (p_note is not null or p_revision is not null)) or (p_action<>'propose' and p_note is null) or (p_action='correct' and p_revision is not null)
  or (p_action in ('review','retract') and p_revision is null) then raise exception 'INVALID_INPUT';end if;
 if (p_action in ('propose','correct') and p_actor<>'operator_demo') or (p_action in ('review','retract') and p_actor<>'manager_demo') then raise exception 'UNAUTHORIZED';end if;
 fp:=encode(public.digest(jsonb_build_array(p_action,p_note,p_revision,p_input)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('relationship-knowledge:'||p_org||':'||p_actor||':'||p_key,0));
 select * into saved from ambassadors_local_relationship_knowledge.commands where org_id=p_org and actor_id=p_actor and key=p_key;
 if found then if saved.fingerprint<>fp then raise exception 'CONFLICT';end if;return saved.receipt;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_action in ('review','retract') then
  perform 1 from ambassadors_local_relationship_knowledge.fences where org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
 end if;
 if p_action='propose' then
  if exists(select 1 from jsonb_object_keys(p_input) k where k not in ('scope','title','body','tags','expiresAt','sourceRefs')) or jsonb_typeof(p_input->'scope') is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
  scope_kind:=p_input->'scope'->>'kind';customer_key:=p_input->'scope'->>'customerId';
  if scope_kind is null or scope_kind not in ('business','customer') or (scope_kind='business' and customer_key is not null) or (scope_kind='customer' and customer_key is null)
   or exists(select 1 from jsonb_object_keys(p_input->'scope') k where k not in ('kind','customerId')) then raise exception 'INVALID_INPUT';end if;
 else
  select scope,customer_id into scope_kind,customer_key from ambassadors_local_relationship_knowledge.heads where id=p_note and org_id=p_org;if not found then raise exception 'NOT_FOUND';end if;
 end if;
 if customer_key is not null then
  perform 1 from public.customers where id=customer_key and org_id=p_org for update;if not found then raise exception 'NOT_FOUND';end if;
 end if;
 if p_action<>'propose' then
  select * into h from ambassadors_local_relationship_knowledge.heads where id=p_note and org_id=p_org for update;
  if (p_input->>'expectedHeadVersion') is null or (p_input->>'expectedHeadVersion')!~'^[0-9]{1,9}$' or h.version<>(p_input->>'expectedHeadVersion')::integer then raise exception 'CONFLICT';end if;
 end if;
 at_time:=clock_timestamp();
 if p_action in ('propose','correct') then
  if p_action='correct' and (exists(select 1 from jsonb_object_keys(p_input) k where k not in ('expectedHeadVersion','baseRevisionId','title','body','tags','expiresAt','sourceRefs')) or h.pending_revision is not null or p_input->>'baseRevisionId' is distinct from h.latest_revision::text) then raise exception 'CONFLICT';end if;
  if customer_key is not null and not (select consented from public.customers where id=customer_key and org_id=p_org) then raise exception 'CONSENT_REQUIRED';end if;
  if jsonb_typeof(p_input->'title') is distinct from 'string' or length(trim(p_input->>'title')) not between 1 and 120 or jsonb_typeof(p_input->'body') is distinct from 'string' or length(trim(p_input->>'body')) not between 10 and 1200
   or jsonb_typeof(p_input->'tags') is distinct from 'array' or jsonb_array_length(p_input->'tags')>6 or exists(select 1 from jsonb_array_elements(p_input->'tags') t where jsonb_typeof(t)<>'string' or length(trim(t#>>'{}')) not between 1 and 40)
   or jsonb_typeof(p_input->'sourceRefs') is distinct from 'array' or jsonb_array_length(p_input->'sourceRefs') not between 1 and 5 then raise exception 'INVALID_INPUT';end if;
  begin expires:=(p_input->>'expiresAt')::timestamptz;exception when others then raise exception 'INVALID_INPUT';end;
  if expires is null or not isfinite(expires) or expires<=at_time or expires>at_time+interval '7776000 seconds' then raise exception 'INVALID_INPUT';end if;
  for source_input in select * from jsonb_array_elements(p_input->'sourceRefs') loop
   if jsonb_typeof(source_input)<>'object' or exists(select 1 from jsonb_object_keys(source_input) k where k not in ('kind','id','expectedRevision')) then raise exception 'INVALID_INPUT';end if;
   select c into canonical from ambassadors_local_relationship_knowledge.canonical_sources(p_org,customer_key) c where c->>'kind'=source_input->>'kind' and c->>'id'=source_input->>'id';
   if canonical is null or canonical->>'revision' is distinct from source_input->>'expectedRevision' or exists(select 1 from jsonb_array_elements(sources) s where s->>'kind'=canonical->>'kind' and s->>'id'=canonical->>'id') then raise exception 'CONFLICT';end if;
   sources:=sources||jsonb_build_array(canonical);
  end loop;
  select coalesce(array_agg(lower(trim(t)) order by ord),'{}') into tags_value from jsonb_array_elements_text(p_input->'tags') with ordinality tag(t,ord);
  if p_action='propose' then insert into ambassadors_local_relationship_knowledge.heads(org_id,scope,customer_id) values(p_org,scope_kind,customer_key) returning * into h;end if;
  select coalesce(max(revision),0)+1 into next_n from ambassadors_local_relationship_knowledge.revisions where head_id=h.id;
  insert into ambassadors_local_relationship_knowledge.revisions(head_id,revision,title,body,tags,expires_at,supersedes_revision_id,author_id,sources,created_at)
   values(h.id,next_n,trim(p_input->>'title'),trim(p_input->>'body'),tags_value,expires,h.latest_revision,p_actor,sources,at_time) returning * into r;
  update ambassadors_local_relationship_knowledge.heads set latest_revision=r.id,pending_revision=r.id,version=version+1,updated_at=at_time where id=h.id returning * into h;
 elsif p_action='review' then
  if exists(select 1 from jsonb_object_keys(p_input) k where k not in ('expectedHeadVersion','decision','notes')) or p_input->>'decision' not in ('approve','reject') or p_input->>'decision' is null
   or jsonb_typeof(p_input->'notes') is distinct from 'string' or length(trim(p_input->>'notes')) not between 10 and 2000 then raise exception 'INVALID_INPUT';end if;
  if h.pending_revision is distinct from p_revision then raise exception 'CONFLICT';end if;
  select * into r from ambassadors_local_relationship_knowledge.revisions where id=p_revision and head_id=h.id;
  if r.id is null then raise exception 'NOT_FOUND';end if;
  if p_input->>'decision'='approve' then
   if r.expires_at<=at_time or (customer_key is not null and not (select consented from public.customers where id=customer_key and org_id=p_org))
    or ambassadors_local_relationship_knowledge.source_validity(r,h,at_time)->>'status'<>'current' then raise exception 'CONFLICT';end if;
  end if;
  insert into ambassadors_local_relationship_knowledge.reviews(revision_id,decision,actor_id,notes,created_at) values(r.id,p_input->>'decision',p_actor,trim(p_input->>'notes'),at_time);
  update ambassadors_local_relationship_knowledge.heads set pending_revision=null,reviewed_revision=case when p_input->>'decision'='approve' then r.id else reviewed_revision end,version=version+1,updated_at=at_time where id=h.id returning * into h;
 else
  if exists(select 1 from jsonb_object_keys(p_input) k where k not in ('expectedHeadVersion','currentReviewedRevisionId','reason')) or p_input->>'currentReviewedRevisionId' is distinct from p_revision::text or h.reviewed_revision is distinct from p_revision
   or jsonb_typeof(p_input->'reason') is distinct from 'string' or length(trim(p_input->>'reason')) not between 10 and 2000 then raise exception 'CONFLICT';end if;
  select * into r from ambassadors_local_relationship_knowledge.revisions where id=p_revision and head_id=h.id;
  if exists(select 1 from ambassadors_local_relationship_knowledge.retractions where revision_id=r.id) then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_relationship_knowledge.retractions(revision_id,actor_id,reason,created_at) values(r.id,p_actor,trim(p_input->>'reason'),at_time);
  update ambassadors_local_relationship_knowledge.heads set version=version+1,updated_at=at_time where id=h.id returning * into h;
 end if;
 if p_action in ('review','retract') then update ambassadors_local_relationship_knowledge.fences set revision=revision+1 where org_id=p_org;end if;
 result:=jsonb_build_object('id',gen_random_uuid(),'noteId',h.id,'revisionId',r.id,'scope',ambassadors_local_relationship_knowledge.scope_json(h),'headVersion',h.version,'actorId',p_actor,'idempotencyKey',p_key,
  'createdAt',at_time,'action',p_action,'decision',case when p_action='review' then p_input->>'decision' else null end);
 insert into ambassadors_local_relationship_knowledge.commands(org_id,actor_id,key,fingerprint,head_id,receipt) values(p_org,p_actor,p_key,fp,h.id,result);
 return result;
end $$;
create or replace function ambassadors_local_relationship_knowledge.project_item(item jsonb) returns jsonb language sql immutable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('ref',item->>'ref','kind',item->>'kind','facts',jsonb_build_object('title',item->>'title','text',item->>'text','trust',item->>'trust','authority','context_only','recordedAt',item->'source'->>'recordedAt','excerpt',item->'excerpt'));
$$;
create or replace function ambassadors_local_relationship_knowledge.retrieval(p_org text,p_customer text,b jsonb,p_topic text default null) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare at_time timestamptz:=(b->>'asOf')::timestamptz;topic text;terms text[];rows jsonb;entry jsonb;selected jsonb:='[]';projection jsonb:='[]';candidate_projection jsonb;bytes_n integer:=2;total integer:=0;idx integer:=0;capped boolean:=false;fp text;
begin
 topic:=coalesce(p_topic,(select c->>'kind' from ambassadors_local_relationship_objectives.candidates(b,p_org,p_customer)c order by case c->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end limit 1),'relationship_care');
 select coalesce(array_agg(term order by term),'{}') into terms from(select distinct lower(t) term from regexp_split_to_table(
  concat_ws(' ',replace(topic,'_',' '),case when topic='fulfillment_review' then 'order store reserve fulfillment' when topic='delivery_recovery_review' then 'delivery delay shipping shipment missing' else 'routine product care preference feedback' end,
   (select string_agg(p.name||' '||p.category,' ') from public.products p where p.org_id=p_org and (p.id in(select i->>'productId' from jsonb_array_elements(b->'issues')i) or p.id in(select i->>'productId' from jsonb_array_elements(b->'purchases')i))),
   (select string_agg(v,' ') from jsonb_array_elements_text(coalesce(b->'customer'->'profile'->'beauty'->'routineInterests','[]'))v)), '[^[:alnum:]]+')t where length(t) between 2 and 40 order by term limit 32) words;
 if not coalesce((b->'customer'->'profile'->>'consented')::boolean,false) then terms:='{}';end if;
 with catalog as materialized(select s from ambassadors_local_relationship_knowledge.canonical_sources(p_org,p_customer)s),
 note_rows as (
  select jsonb_build_object('kind','knowledge_note','scope',ambassadors_local_relationship_knowledge.scope_json(h),
   'source',jsonb_build_object('kind','knowledge_revision','id',r.id,'revision',r.revision::text,'recordedAt',r.created_at),
   'title',r.title,'text',left(r.body,600),'excerpt',length(r.body)>600,'trust','manager_reviewed_context','authority','context_only',
   'note',jsonb_build_object('noteId',h.id,'revisionId',r.id,'revision',r.revision,'expiresAt',r.expires_at,'author',detail->'author','review',detail->'review','sources',r.sources)) item,
   r.title||' '||r.body||' '||array_to_string(r.tags,' ') searchable,r.created_at sort_at,r.id::text tie_id
  from ambassadors_local_relationship_knowledge.heads h join ambassadors_local_relationship_knowledge.revisions r on r.id=h.reviewed_revision
  cross join lateral(select ambassadors_local_relationship_knowledge.revision_json(r.id,at_time) detail) d
  where h.org_id=p_org and (h.scope='business' or h.customer_id=p_customer) and (detail->'eligibility'->>'eligible')::boolean
 ),feedback_rows as (
  select jsonb_build_object('kind','feedback','scope',jsonb_build_object('kind','customer','customerId',p_customer),
   'source',jsonb_build_object('kind','recommendation_feedback','id',v.product_id,'revision',s->>'revision','recordedAt',v.updated_at),
   'title','Product feedback: '||p.name,'text',v.value,'excerpt',false,'trust','customer_stated','authority','context_only','note',null) item,
   p.name||' '||p.category||' '||array_to_string(p.tags,' ') searchable,v.updated_at sort_at,v.product_id tie_id
  from ambassadors_local_feedback.votes v join public.products p on p.id=v.product_id and p.org_id=v.org_id join catalog on s->>'kind'='recommendation_feedback' and s->>'id'=v.product_id
  where v.org_id=p_org and v.customer_id=p_customer
 ),reply_rows as (
  select jsonb_build_object('kind','incoming_reply','scope',jsonb_build_object('kind','customer','customerId',p_customer),
   'source',jsonb_build_object('kind','incoming_reply','id',r.id,'revision',s->>'revision','recordedAt',r.received_at),
   'title','Incoming customer message','text',left(r.text,600),'excerpt',length(r.text)>600,'trust','customer_message','authority','context_only','note',null) item,
   r.text searchable,r.received_at sort_at,r.id::text tie_id
  from ambassadors_local_replies.replies r join catalog on s->>'kind'='incoming_reply' and s->>'id'=r.id::text where r.org_id=p_org and r.customer_id=p_customer
 ),all_rows as(select * from note_rows union all select * from feedback_rows union all select * from reply_rows),
 ranked as(select *, (select count(*) from unnest(terms)t where to_tsvector('simple',searchable) @@ plainto_tsquery('simple',t)) score from all_rows),
 numbered as(select *,row_number()over(partition by item->>'kind' order by score desc,sort_at desc,tie_id) n from ranked where score>0)
 select coalesce(jsonb_agg(item order by score desc,sort_at desc,tie_id)filter(where n<=case when item->>'kind'='knowledge_note' then 3 else 2 end),'[]'),count(*) into rows,total from numbered;
 for entry in select * from jsonb_array_elements(rows) loop
  idx:=jsonb_array_length(selected)+1;entry:=entry||jsonb_build_object('ref','memory_'||idx);
  candidate_projection:=projection||jsonb_build_array(ambassadors_local_relationship_knowledge.project_item(entry));
  if octet_length(candidate_projection::text)>4096 then capped:=true;continue;end if;
  selected:=selected||jsonb_build_array(entry);projection:=candidate_projection;
  if (entry->>'excerpt')::boolean then capped:=true;end if;
 end loop;
 bytes_n:=octet_length(projection::text);
 fp:=encode(public.digest(jsonb_build_array('care-retrieval-v1',to_jsonb(terms),projection,(select coalesce(jsonb_agg(i->'source' order by i->>'ref'),'[]') from jsonb_array_elements(selected)i))::text,'sha256'),'hex');
 return jsonb_build_object('asOf',at_time,'policyVersion','care-retrieval-v1','fingerprint',fp,'customerId',p_customer,'queryTerms',to_jsonb(terms),'items',selected,
  'limits',jsonb_build_object('maxItems',7,'maxProjectedBytes',4096,'selectedItems',jsonb_array_length(selected),'projectedBytes',bytes_n,'capped',capped or jsonb_array_length(selected)<total));
end $$;
create or replace function ambassadors_local_relationship_knowledge.augment_bundle(o ambassadors_local_relationship_objectives.objectives,b jsonb,bundle jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog as $$
declare retrieved jsonb;item jsonb;provider_items jsonb:='[]';provenance jsonb:='[]';refs jsonb:='[]';candidates jsonb;begin
 retrieved:=ambassadors_local_relationship_knowledge.retrieval(o.org_id,o.customer_id,b,bundle->'candidates'->0->>'kind');
 for item in select * from jsonb_array_elements(retrieved->'items') loop
  provider_items:=provider_items||jsonb_build_array(ambassadors_local_relationship_knowledge.project_item(item));refs:=refs||jsonb_build_array(item->>'ref');
  provenance:=provenance||jsonb_build_array(jsonb_build_object('ref',item->>'ref','kind',item->>'kind','sourceId',item->'source'->>'id','revision',item->'source'->>'revision','observedAt',retrieved->>'asOf'));
 end loop;
 select coalesce(jsonb_agg(c||jsonb_build_object('evidenceRefs',(c->'evidenceRefs')||refs) order by c->>'ref'),'[]') into candidates from jsonb_array_elements(bundle->'candidates')c;
 return bundle||jsonb_build_object('retrieval',retrieved,'candidates',candidates,'evidence',(bundle->'evidence')||provenance,
  'input',(bundle->'input')||jsonb_build_object('evidence',(bundle->'input'->'evidence')||provider_items,'candidates',coalesce((select jsonb_agg(jsonb_build_object('ref',c->>'ref','kind',c->>'kind','evidenceRefs',c->'evidenceRefs') order by c->>'ref') from jsonb_array_elements(candidates)c),'[]')));
end $$;
revoke all on all functions in schema ambassadors_local_relationship_knowledge from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_knowledge to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_relationship_knowledge_%' loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
-- END PORTED local-relationship-knowledge.sql

-- BEGIN PORTED local-relationship-execution.sql
create schema if not exists ambassadors_local_relationship_execution;
revoke all on schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_execution to service_role;
create table if not exists ambassadors_local_relationship_execution.grants(
 id uuid primary key default gen_random_uuid(),org_id text not null references public.organizations(id) on delete cascade,
 objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 proposal_id uuid not null references ambassadors_local_relationship_objectives.proposals(id) on delete cascade,
 customer_id text not null references public.customers(id) on delete cascade,plan_id uuid,
 case_id uuid not null references ambassadors_local_recovery.cases(id) on delete cascade,case_version integer not null,source_revision text not null,
 preview_revision text not null,product_id text not null references public.products(id),catalog_price_cents integer not null,max_price_cents integer not null,
 authorized_by text not null check(authorized_by='manager_demo'),authorized_at timestamptz not null,expires_at timestamptz not null,
 version integer not null default 1,state text not null default 'authorized' check(state in ('authorized','consumed','revoked','expired','blocked')),
 reason text not null,scope jsonb not null,unique(proposal_id)
);
create table if not exists ambassadors_local_relationship_execution.receipts(
 id uuid primary key default gen_random_uuid(),grant_id uuid not null unique references ambassadors_local_relationship_execution.grants(id) on delete cascade,
 offer_id uuid references ambassadors_local_recovery.offers(id),status text not null check(status in ('draft_prepared','blocked')),reason text not null,created_at timestamptz not null default clock_timestamp()
);
create unique index if not exists relationship_execution_one_linked_offer on ambassadors_local_relationship_execution.receipts(offer_id) where offer_id is not null;
create or replace function ambassadors_local_relationship_execution.freeze_scope() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if (to_jsonb(new)-array['version','state','reason']) is distinct from (to_jsonb(old)-array['version','state','reason']) then raise exception 'CONFLICT';end if;
 if old.state<>'authorized' or new.version<>old.version+1 or new.state='authorized' then raise exception 'CONFLICT';end if;
 return new;
end $$;
drop trigger if exists relationship_execution_scope_immutable on ambassadors_local_relationship_execution.grants;
create trigger relationship_execution_scope_immutable before update on ambassadors_local_relationship_execution.grants for each row execute function ambassadors_local_relationship_execution.freeze_scope();
alter table ambassadors_local_relationship_execution.grants enable row level security;
alter table ambassadors_local_relationship_execution.receipts enable row level security;
revoke all on all tables in schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant select,insert,update on ambassadors_local_relationship_execution.grants to service_role;
grant select,insert on ambassadors_local_relationship_execution.receipts to service_role;
do $$ declare t text;begin foreach t in array array['grants','receipts'] loop
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_execution' and tablename=t and policyname='service_only') then
 execute format('create policy service_only on ambassadors_local_relationship_execution.%I for all to service_role using(true) with check(true)',t);end if;end loop;
end $$;
drop trigger if exists execution_receipt_immutable on ambassadors_local_relationship_execution.receipts;
create trigger execution_receipt_immutable before update or delete on ambassadors_local_relationship_execution.receipts for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_relationship_execution.preview(p_org text,p_customer text,p_objective uuid,p_product text) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; q ambassadors_local_relationship_objectives.proposals;k ambassadors_local_recovery.cases;
 c public.customers;p public.products;b jsonb;result jsonb;at_time timestamptz:=clock_timestamp();plan uuid;
begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer;
 if o.id is null or o.state not in ('waiting','review_required') or o.deadline_at<=at_time or o.evaluations>=2880 then return null;end if;
 select * into q from ambassadors_local_relationship_objectives.proposals where objective_id=o.id and state='pending' and kind='delivery_recovery_review';
 if q.id is null then return null;end if;
 b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
 if not ambassadors_local_relationship_objectives.proposal_current(q,b) or b->'customer'->>'messagePreference'='none' then return null;end if;
 select * into k from ambassadors_local_recovery.cases where id::text=q.source_id and org_id=p_org and customer_id=p_customer;
 select * into c from public.customers where id=p_customer and org_id=p_org;
 select * into p from public.products where id=p_product and org_id=p_org;
 if p.id is null or not c.consented or round(p.price_cents::numeric*0.9)::integer>c.budget_cents
  or p.id=k.order_snapshot->>'productId' or lower(p.color)<>lower(k.order_snapshot->>'color')
  or not ambassadors_local_recovery.release_allowed(c,p,clock_timestamp())
  or not exists(select 1 from public.inventory where org_id=p_org and product_id=p.id and location_id='ONLINE' and qty>=1)
  or exists(select 1 from jsonb_array_elements(b->'purchases') purchase where purchase->>'productId'=p.id)
  or exists(select 1 from ambassadors_local_feedback.votes vote where vote.org_id=p_org and vote.customer_id=p_customer and vote.product_id=p.id and vote.value='not_for_me')
  or exists(select 1 from ambassadors_local_recovery.offers f where f.id=k.current_offer_id and (f.status='redeemed' or (f.status in ('proposed','approved') and f.expires_at>clock_timestamp()))) then return null;end if;
 select id into plan from ambassadors_local_relationship_planning.plans where objective_id=o.id and body->>'proposalId'=q.id::text order by created_at desc limit 1;
 result:=jsonb_build_object('objectiveId',o.id,'proposalId',q.id,'planId',plan,'customerId',p_customer,'customerName',c.name,
  'caseId',k.id,'caseVersion',k.version,'sourceRevision',q.source_revision,'originalProductName',k.order_snapshot->>'productName',
  'product',ambassadors_local_recovery.product_json(p),'catalogPriceCents',p.price_cents,'priceCents',round(p.price_cents::numeric*0.9)::integer,
  'discountPercent',10,'quantity',1,'maxEffects',1,'maxDurationSeconds',86400,'objectiveDeadlineAt',o.deadline_at,
  'reason','Prepare one internal fixed 10% recovery draft. A separate Manager decision and fresh customer purchase consent remain required.');
 return result||jsonb_build_object('revision',encode(public.digest((result-'planId'-'customerName'-'reason')::text||jsonb_build_array(c.consented,c.budget_cents,b->'customer'->>'messagePreference',to_jsonb(c)->'beauty'->'vipEarlyAccess')::text,'sha256'),'hex'),'asOf',clock_timestamp());
end $$;
create or replace function ambassadors_local_relationship_execution.execution_json(g ambassadors_local_relationship_execution.grants) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_relationship_execution.receipts;f ambassadors_local_recovery.offers;o ambassadors_local_relationship_objectives.objectives;purchase jsonb;state text;why text;at_time timestamptz:=clock_timestamp();
begin
 select * into r from ambassadors_local_relationship_execution.receipts where grant_id=g.id;
 select * into f from ambassadors_local_recovery.offers where id=r.offer_id and org_id=g.org_id;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=g.objective_id;
 if f.status='redeemed' then
  select jsonb_build_object('orderId',ord.id,'receiptId',a.id,'totalCents',ord.total_cents,'completedAt',a.created_at) into purchase
   from public.orders ord join public.action_receipts a on a.order_id=ord.id and a.org_id=ord.org_id and a.run_id=ord.run_id
   where ord.id=f.redemption_order_id and a.id=f.redemption_receipt_id and ord.org_id=g.org_id and ord.customer_id=g.customer_id
    and ord.product_id=g.product_id and ord.total_cents=f.price_cents and ord.status='simulated_completed';
 end if;
 state:=case when purchase is not null then 'redeemed' when g.state in ('revoked','blocked','expired') then g.state
  when f.status in ('rejected','revoked') then f.status when coalesce(f.expires_at,g.expires_at)<=at_time then 'expired'
  when f.status='proposed' then 'awaiting_manager' when f.status='approved' then 'awaiting_customer'
  when g.state='authorized' and o.state='paused' then 'paused' when g.state='consumed' then 'blocked' else g.state end;
 why:=case state when 'redeemed' then 'The linked recovery offer produced a receipt-backed simulated purchase. The original shipment issue is not marked resolved.'
  when 'awaiting_manager' then 'The brand agent prepared an internal draft. A separate Manager offer decision is required; no notification was sent by this execution.'
  when 'awaiting_customer' then 'The Manager approved the linked offer. Fresh customer purchase consent is still required.'
  when 'blocked' then case when g.state='consumed' then 'The linked outcome could not be verified against its canonical receipt. Review the saved recovery workflow.' else g.reason end
  when 'paused' then 'The objective is paused. This unused grant retains its original expiry.' when 'expired' then 'The grant or linked offer expired. No automatic renewal is permitted.'
  else g.reason end;
 return jsonb_build_object('id',g.id,'grant',jsonb_build_object('id',g.id,'version',g.version,'capability','prepare_recovery_offer','objectiveId',g.objective_id,'proposalId',g.proposal_id,'planId',g.plan_id,
  'customerId',g.customer_id,'previewRevision',g.preview_revision,'caseId',g.case_id,'caseVersion',g.case_version,'sourceRevision',g.source_revision,'productId',g.product_id,
  'catalogPriceCents',g.catalog_price_cents,'maxPriceCents',g.max_price_cents,'discountPercent',10,'quantity',1,'maxEffects',1,'authorizedBy',g.authorized_by,'authorizedAt',g.authorized_at,'expiresAt',g.expires_at,
  'state',g.state,'reason',g.reason,'canRevoke',g.state='authorized'),
  'receipt',case when r.id is null then null else jsonb_build_object('id',r.id,'grantId',g.id,'objectiveId',g.objective_id,'proposalId',g.proposal_id,'customerId',g.customer_id,'capability','prepare_recovery_offer','actor','brand_agent','caseId',g.case_id,'offerId',r.offer_id,'status',r.status,'reason',r.reason,'createdAt',r.created_at) end,
  'status',state,'reason',why,'observedAt',at_time,'offer',case when f.id is null then null else jsonb_build_object('id',f.id,'version',f.version,'status',f.status,'expiresAt',f.expires_at) end,'recoveryPurchase',purchase);
end $$;
create or replace function public.ambassadors_relationship_execution_get(p_org text,p_actor text,p_customer text,p_product text default null) returns jsonb
language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare oid uuid;preview jsonb;history jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 select id into oid from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=p_customer order by created_at desc,id desc limit 1;
 preview:=ambassadors_local_relationship_execution.preview(p_org,p_customer,oid,p_product);
 if exists(select 1 from ambassadors_local_relationship_execution.grants where proposal_id=(preview->>'proposalId')::uuid) then preview:=null;end if;
 select coalesce(jsonb_agg(item order by authorized_at desc,id desc),'[]'::jsonb) into history from (
  select g.id,g.authorized_at,ambassadors_local_relationship_execution.execution_json(g) item from ambassadors_local_relationship_execution.grants g
   where g.org_id=p_org and g.customer_id=p_customer and g.objective_id=oid order by authorized_at desc,id desc limit 20) rows;
 return jsonb_build_object('enabled',false,'preview',preview,'unavailableReason',case when preview is null then 'A current delivery-care proposal and an eligible alternative are required. Each proposal permits only one grant.' else null end,
  'latest',history->0,'history',history,'historyLimit',20);
end $$;
create or replace function public.ambassadors_relationship_execution_command(p_org text,p_actor text,p_customer text,p_objective uuid,p_expected_version integer,p_action text,p_preview_revision text,p_product text,p_grant uuid,p_expected_grant_version integer,p_key text,p_runtime_enabled boolean) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives;prior ambassadors_local_relationship_objectives.commands;g ambassadors_local_relationship_execution.grants;
 q ambassadors_local_relationship_objectives.proposals;k ambassadors_local_recovery.cases;v jsonb;result jsonb;fp text;at_time timestamptz;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_action is null or p_action not in ('authorize_execution','revoke_execution') or p_objective is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160
  or (p_action='authorize_execution' and (p_preview_revision is null or length(p_preview_revision)<>64 or p_grant is not null or p_expected_grant_version is not null))
  or (p_action='revoke_execution' and (p_grant is null or p_expected_grant_version is null or p_expected_grant_version<1 or p_preview_revision is not null)) then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array(p_customer,p_action,p_objective,p_expected_version,p_preview_revision,p_grant,p_expected_grant_version)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_org||':'||p_actor||':'||p_key,0));
 select * into prior from ambassadors_local_relationship_objectives.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_action='authorize_execution' then
  if p_runtime_enabled is distinct from true then raise exception 'NOT_CONFIGURED';end if;
  select * into q from ambassadors_local_relationship_objectives.proposals where objective_id=p_objective and org_id=p_org and customer_id=p_customer and state='pending' and kind='delivery_recovery_review';
  if q.id is null then raise exception 'CONFLICT';end if;
  perform pg_advisory_xact_lock(hashtextextended('recovery-case:'||q.source_id,0));
  select * into k from ambassadors_local_recovery.cases where id::text=q.source_id and org_id=p_org and customer_id=p_customer for update;
  perform 1 from ambassadors_local_recovery.offers where id=k.current_offer_id for update;
  perform 1 from public.customers where id=p_customer and org_id=p_org for share;
  perform 1 from public.products where id=p_product and org_id=p_org for share;
  perform 1 from public.inventory where org_id=p_org and product_id=p_product and location_id='ONLINE' for share;
 end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer for update;
 if o.id is null then raise exception 'NOT_FOUND';end if;
 if o.version<>p_expected_version then raise exception 'CONFLICT';end if;
 at_time:=clock_timestamp();
 if p_action='authorize_execution' then
  v:=ambassadors_local_relationship_execution.preview(p_org,p_customer,o.id,p_product);
  if v is null or v->>'revision'<>p_preview_revision or exists(select 1 from ambassadors_local_relationship_execution.grants where proposal_id=(v->>'proposalId')::uuid) then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_relationship_execution.grants(org_id,objective_id,proposal_id,customer_id,plan_id,case_id,case_version,source_revision,preview_revision,product_id,catalog_price_cents,max_price_cents,authorized_by,authorized_at,expires_at,scope,reason)
   values(p_org,o.id,(v->>'proposalId')::uuid,p_customer,(v->>'planId')::uuid,(v->>'caseId')::uuid,(v->>'caseVersion')::integer,v->>'sourceRevision',v->>'revision',p_product,(v->>'catalogPriceCents')::integer,(v->>'priceCents')::integer,p_actor,at_time,least(at_time+interval '86400 seconds',o.deadline_at),v,'Manager authorized one internal recovery draft; offer approval and customer consent remain separate.') returning * into g;
 else
  select * into g from ambassadors_local_relationship_execution.grants where id=p_grant and objective_id=o.id and org_id=p_org and customer_id=p_customer for update;
  if g.id is null then raise exception 'NOT_FOUND';end if;
  if g.version<>p_expected_grant_version or g.state<>'authorized' then raise exception 'CONFLICT';end if;
  update ambassadors_local_relationship_execution.grants set state='revoked',version=version+1,reason='The Manager cancelled this unused grant. No draft was prepared.' where id=g.id returning * into g;
 end if;
 update ambassadors_local_relationship_objectives.objectives set version=version+1 where id=o.id returning * into o;
 result:=jsonb_build_object('id',gen_random_uuid(),'action',p_action,'objectiveId',o.id,'customerId',p_customer,'actorId',p_actor,'idempotencyKey',p_key,'version',o.version,'createdAt',at_time,'grantId',g.id,'grantVersion',g.version,'previewRevision',g.preview_revision);
 insert into ambassadors_local_relationship_objectives.commands(org_id,actor_id,idempotency_key,fingerprint,objective_id,receipt) values(p_org,p_actor,p_key,fp,o.id,result);
 insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,p_action,o.version,g.reason);
 return result;
end $$;
create or replace function public.ambassadors_relationship_execution_tick(p_org text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare candidate ambassadors_local_relationship_execution.grants;g ambassadors_local_relationship_execution.grants;o ambassadors_local_relationship_objectives.objectives;
 k ambassadors_local_recovery.cases;q ambassadors_local_relationship_objectives.proposals;c public.customers;p public.products;r ambassadors_local_relationship_execution.receipts;
 v jsonb;why text;terminal text;offer uuid;at_time timestamptz;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 -- Discover without locking grants. Paused, unexpired work does not block another customer.
 for candidate in select x.* from ambassadors_local_relationship_execution.grants x join ambassadors_local_relationship_objectives.objectives obj on obj.id=x.objective_id
  where x.org_id=p_org and x.state='authorized' and (obj.state<>'paused' or x.expires_at<=clock_timestamp() or obj.deadline_at<=clock_timestamp()) order by x.authorized_at,x.id limit 20 loop
  if not pg_try_advisory_xact_lock(hashtextextended('recovery-case:'||candidate.case_id::text,0)) then continue;end if;
  select * into k from ambassadors_local_recovery.cases where id=candidate.case_id and org_id=p_org for update;
  perform 1 from ambassadors_local_recovery.offers where id=k.current_offer_id for update;
  select * into c from public.customers where id=candidate.customer_id and org_id=p_org for share;
  select * into p from public.products where id=candidate.product_id and org_id=p_org for share;
  perform 1 from public.inventory where org_id=p_org and product_id=candidate.product_id and location_id='ONLINE' for share;
  select * into o from ambassadors_local_relationship_objectives.objectives where id=candidate.objective_id for update;
  select * into g from ambassadors_local_relationship_execution.grants where id=candidate.id for update;
  if g.state<>'authorized' then return jsonb_build_object('processed',false);end if;
  select * into r from ambassadors_local_relationship_execution.receipts where grant_id=g.id;
  if r.id is not null then return jsonb_build_object('processed',false);end if;
  at_time:=clock_timestamp();why:=null;terminal:='blocked';
  if g.expires_at<=at_time or o.deadline_at<=at_time then terminal:='expired';why:='The original grant or objective deadline expired. No draft was prepared.';
  elsif o.state='paused' then return jsonb_build_object('processed',false);
  elsif o.state not in ('waiting','review_required') then why:='The objective no longer permits this action. No draft was prepared.';
  elsif not c.consented or coalesce((select message_preference from ambassadors_local_context.profiles where customer_id=c.id and org_id=p_org),'proactive')='none' then why:='Customer permission no longer permits this action. No draft was prepared.';
  else
   v:=ambassadors_local_relationship_execution.preview(p_org,g.customer_id,o.id,g.product_id);
   if v is null or v->>'revision'<>g.preview_revision then why:='The approved case, product, quote or permission changed. Review the current canonical workflow; this grant cannot renew itself.';end if;
  end if;
  if why is null then
   begin
    offer:=ambassadors_local_recovery.prepare_offer(p_org,'brand_agent',g.case_id,g.product_id,g.case_version,least(g.expires_at,o.deadline_at));
   exception when raise_exception then
    if sqlerrm not in ('CONFLICT','UNAUTHORIZED','CONSENT_REQUIRED','INSUFFICIENT_STOCK','INVALID_INPUT','NOT_FOUND') then raise;end if;
    terminal:=case when least(g.expires_at,o.deadline_at)<=clock_timestamp() then 'expired' else 'blocked' end;
    why:='The canonical recovery policy no longer permits this draft. The unused action was closed without an offer.';
   end;
  end if;
  if offer is not null then
   why:='The brand agent prepared exactly one internal recovery draft. Manager offer approval and fresh customer purchase consent remain required.';
   update ambassadors_local_relationship_execution.grants set state='consumed',version=version+1,reason=why where id=g.id;
   insert into ambassadors_local_relationship_execution.receipts(grant_id,offer_id,status,reason) values(g.id,offer,'draft_prepared',why);
  else
   update ambassadors_local_relationship_execution.grants set state=terminal,version=version+1,reason=why where id=g.id;
   insert into ambassadors_local_relationship_execution.receipts(grant_id,status,reason) values(g.id,'blocked',why);
  end if;
  update ambassadors_local_relationship_objectives.objectives set next_wake_at=case when state in ('waiting','review_required') then at_time else next_wake_at end where id=o.id;
  insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,'brand_agent','execution_'||case when offer is null then terminal else 'draft_prepared' end,o.version,why);
  return jsonb_build_object('processed',true,'objectiveId',o.id,'state',case when offer is null then terminal else 'awaiting_manager' end);
 end loop;
 return jsonb_build_object('processed',false);
end $$;
-- Suppression is restricted to the successful execution's exact still-current offer.
create or replace function ambassadors_local_relationship_execution.awaiting_offer(p_org text,p_customer text,p_case text) returns boolean
language sql volatile security invoker set search_path=pg_catalog as $$
 select exists(select 1 from ambassadors_local_relationship_execution.grants g join ambassadors_local_relationship_execution.receipts r on r.grant_id=g.id and r.status='draft_prepared'
  join ambassadors_local_recovery.cases k on k.id=g.case_id and k.org_id=g.org_id join ambassadors_local_recovery.offers f on f.id=r.offer_id and f.case_id=k.id and f.customer_id=g.customer_id
  where g.org_id=p_org and g.customer_id=p_customer and g.case_id::text=p_case and g.state='consumed' and k.current_offer_id=f.id and f.status in ('proposed','approved') and f.expires_at>clock_timestamp());
$$;
revoke all on all functions in schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_execution to service_role;
revoke all on function public.ambassadors_relationship_execution_get(text,text,text,text),public.ambassadors_relationship_execution_command(text,text,text,uuid,integer,text,text,text,uuid,integer,text,boolean),public.ambassadors_relationship_execution_tick(text) from public,anon,authenticated;
grant execute on function public.ambassadors_relationship_execution_get(text,text,text,text),public.ambassadors_relationship_execution_command(text,text,text,uuid,integer,text,text,text,uuid,integer,text,boolean),public.ambassadors_relationship_execution_tick(text) to service_role;
notify pgrst,'reload schema';
-- END PORTED local-relationship-execution.sql

-- BEGIN PORTED local-skincare.sql
alter table public.customers add column if not exists beauty jsonb;
alter table public.products add column if not exists beauty jsonb;
create schema if not exists ambassadors_skincare;
revoke all on schema ambassadors_skincare from public,anon,authenticated;
grant usage on schema ambassadors_skincare to service_role;
create table if not exists ambassadors_skincare.scenario(
  org_id text primary key references public.organizations(id) on delete cascade,
  campaign_id text not null references public.campaigns(id) on delete cascade,
  started_at timestamptz not null
);
alter table ambassadors_skincare.scenario enable row level security;
revoke all on ambassadors_skincare.scenario from public,anon,authenticated;
grant select on ambassadors_skincare.scenario to service_role;
do $$ begin
 if not exists(select 1 from pg_policies where schemaname='ambassadors_skincare' and tablename='scenario' and policyname='service_only') then
  create policy service_only on ambassadors_skincare.scenario for select to service_role using(true);
 end if;
end $$;
create or replace function ambassadors_skincare.string_array(v jsonb) returns boolean language sql immutable security invoker set search_path=pg_catalog as $$
 select case when jsonb_typeof(v)='array' then jsonb_array_length(v)<=12 and not exists(select 1 from jsonb_array_elements(v) e where jsonb_typeof(e)<>'string' or length(trim(e#>>'{}')) not between 1 and 40) else false end;
$$;
create or replace function ambassadors_skincare.valid_preferences(v jsonb) returns boolean language sql immutable security invoker set search_path=pg_catalog as $$
 select case when jsonb_typeof(v)='object' then coalesce(v ?& array['routineInterests','productPreferences']
  and not exists(select 1 from jsonb_object_keys(v) k where k not in ('routineInterests','productPreferences'))
  and ambassadors_skincare.string_array(v->'routineInterests') and ambassadors_skincare.string_array(v->'productPreferences'),false) else false end;
$$;
create or replace function ambassadors_skincare.valid_product(v jsonb) returns boolean language sql immutable security invoker set search_path=pg_catalog as $$
 select case when jsonb_typeof(v)='object' then coalesce(v ?& array['routineStep','benefits','features']
  and not exists(select 1 from jsonb_object_keys(v) k where k not in ('routineStep','benefits','features'))
  and v->>'routineStep' in ('cleanse','essence','moisturize','lip','travel')
  and ambassadors_skincare.string_array(v->'benefits') and ambassadors_skincare.string_array(v->'features'),false) else false end;
$$;
-- This trigger runs inside consent issuance and every canonical order mutation,
-- including human completion and external-agent transports. Customer/product
-- locks serialize entitlement changes with execution; no caller can supply a grant.
create or replace function ambassadors_skincare.guard_purchase() returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c public.customers%rowtype;p public.products%rowtype;opens timestamptz;releases timestamptz;
begin
 if tg_table_name='orders' and tg_op='UPDATE' then
  if new.status not in ('pending','needs_human','simulated_completed') then return new;end if;
 end if;
 select * into c from public.customers where id=new.customer_id and org_id=new.org_id for share;
 select * into p from public.products where id=new.product_id and org_id=new.org_id for share;
 if p.beauty->'launch' is null then return new;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception using message='CONFLICT',detail='READ_COMMITTED_REQUIRED';end if;
 opens:=(p.beauty->'launch'->>'earlyAccessAt')::timestamptz;
 releases:=(p.beauty->'launch'->>'publicReleaseAt')::timestamptz;
 if opens is null or releases is null or releases<=opens or clock_timestamp()<opens or
   (clock_timestamp()<releases and not coalesce((c.beauty->>'vipEarlyAccess')::boolean,false)) then
  raise exception using message='UNAUTHORIZED',detail='This product is not released for this customer. VIP early access is required until public release.';
 end if;
 return new;
end $$;
drop trigger if exists skincare_consent_access on public.demo_consents;
create trigger skincare_consent_access before insert on public.demo_consents for each row execute function ambassadors_skincare.guard_purchase();
drop trigger if exists skincare_order_access on public.orders;
create trigger skincare_order_access before insert or update on public.orders for each row execute function ambassadors_skincare.guard_purchase();
create or replace function public.ambassadors_skincare_state(p_org text,p_actor text) returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare started timestamptz;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select started_at into started from ambassadors_skincare.scenario where org_id=p_org;
 if started is null then raise exception 'NOT_CONFIGURED';end if;
 return jsonb_build_object('scenarioStartedAt',started,'outcomes',jsonb_build_object(
  'seedHistoryOrders',(select count(*) from public.action_receipts where org_id=p_org and created_at<started),
  'completedOrders',(select count(*) from public.action_receipts where org_id=p_org and created_at>=started),
  'revenueCents',coalesce((select sum((dto->>'totalCents')::bigint) from public.action_receipts where org_id=p_org and created_at>=started),0),
  'resolvedCases',(select count(*) from public.human_cases where org_id=p_org and state='resolved' and resolved_at>=started),
  'playbookReuses',(select count(*) from public.agent_events where org_id=p_org and event_type='playbook_reused' and created_at>=started),
  'receipts',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'runId',r.run_id,'productId',r.dto->>'productId','totalCents',(r.dto->>'totalCents')::integer,'completedAt',r.created_at)||case when offer.body is null then '{}'::jsonb else jsonb_build_object('offer',offer.body) end order by r.created_at desc) from public.action_receipts r join public.orders o on o.id=r.order_id and o.org_id=r.org_id left join lateral(select jsonb_build_object('campaignId',rs.campaign_id,'generatedAt',rs.generated_at) body from public.recommendation_sets rs join public.campaigns c on c.id=rs.campaign_id and c.org_id=rs.org_id where rs.org_id=p_org and rs.customer_id=o.customer_id and rs.generated_at<=o.created_at and c.status='sent' and c.launched_at<=o.created_at and exists(select 1 from jsonb_array_elements(rs.ranked_products) e where e->>'productId'=o.product_id) order by rs.generated_at desc limit 1) offer on true where r.org_id=p_org and r.created_at>=started),'[]'::jsonb)));
end $$;
revoke all on function public.ambassadors_skincare_state(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_skincare_state(text,text) to service_role;
create or replace function public.ambassadors_local_zapier_customer_update(p_org text,p_event_id text,p_customer text,p_occurred_at timestamptz,p_expected_revision integer,p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_customer public.customers%rowtype;v_profile ambassadors_local_context.profiles%rowtype;v_receipt ambassadors_local_zapier.receipts%rowtype;
  v_patch jsonb:='{}';v_key text;v_array jsonb;v_fingerprint text;v_revision integer;v_watermark timestamptz;v_reason text;v_status text;
  v_occurred timestamptz;v_received timestamptz:=clock_timestamp();v_fields text[]:='{}';v_applied timestamptz;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_event_id is null or length(p_event_id) not between 8 and 160 or length(trim(p_event_id))=0 or p_customer is null
    or p_expected_revision is null or p_expected_revision<0 or p_occurred_at is null or not isfinite(p_occurred_at)
    or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
  if p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('preferredStyles','preferredColors','size','budgetCents','beauty')) then raise exception 'INVALID_INPUT';end if;
  foreach v_key in array array['preferredStyles','preferredColors'] loop
    if p_patch ? v_key then
      if jsonb_typeof(p_patch->v_key) is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
      if jsonb_array_length(p_patch->v_key)>12 or exists(select 1 from jsonb_array_elements(p_patch->v_key) e where jsonb_typeof(e) is distinct from 'string' or length(trim(e#>>'{}')) not between 1 and 40) then raise exception 'INVALID_INPUT';end if;
      select coalesce(jsonb_agg(lower(trim(e.value)) order by e.ordinality),'[]'::jsonb) into v_array from jsonb_array_elements_text(p_patch->v_key) with ordinality e(value,ordinality);
      v_patch:=v_patch||jsonb_build_object(v_key,v_array);
    end if;
  end loop;
  if p_patch ? 'size' then
    if jsonb_typeof(p_patch->'size') is distinct from 'string' or length(trim(p_patch->>'size')) not between 1 and 12 then raise exception 'INVALID_INPUT';end if;
    v_patch:=v_patch||jsonb_build_object('size',trim(p_patch->>'size'));
  end if;
  if p_patch ? 'budgetCents' then
    if jsonb_typeof(p_patch->'budgetCents') is distinct from 'number' or (p_patch->>'budgetCents')!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;
    if (p_patch->>'budgetCents')::integer>1000000 then raise exception 'INVALID_INPUT';end if;
    v_patch:=v_patch||jsonb_build_object('budgetCents',(p_patch->>'budgetCents')::integer);
  end if;
  if p_patch ? 'beauty' then
    if not coalesce(ambassadors_skincare.valid_preferences(p_patch->'beauty'),false) then raise exception 'INVALID_INPUT';end if;
    v_patch:=v_patch||jsonb_build_object('beauty',p_patch->'beauty');
  end if;
  v_occurred:=date_trunc('milliseconds',p_occurred_at);
  v_fingerprint:=encode(public.digest(jsonb_build_object('org',p_org,'connection','zapier_customer_updates','eventId',p_event_id,'customerId',p_customer,
    'occurredAt',to_char(v_occurred at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expectedRevision',p_expected_revision,'patch',v_patch)::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('zapier-event:'||p_org||':'||p_event_id,0));
  select * into v_receipt from ambassadors_local_zapier.receipts where org_id=p_org and connection='zapier_customer_updates' and event_id=p_event_id;
  if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_zapier.dto(v_receipt);end if;
  -- The canonical preference writer takes this same lock before first-profile insertion.
  select * into v_customer from public.customers where id=p_customer and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into v_profile from ambassadors_local_context.profiles where customer_id=p_customer and org_id=p_org for update;
  v_revision:=coalesce(v_profile.revision,0);
  select occurred_at into v_watermark from ambassadors_local_zapier.watermarks where org_id=p_org and customer_id=p_customer;
  v_reason:=case when v_watermark is not null and v_occurred<=v_watermark then 'SOURCE_EVENT_NOT_NEWER'
    when p_expected_revision<>v_revision then 'REVISION_MISMATCH'
    when v_profile.customer_id is not null and v_profile.source<>'zapier_customer_updates' and v_occurred<=date_trunc('milliseconds',v_profile.updated_at) then 'CONTEXT_CHANGED_AFTER_EVENT'
    when v_occurred>v_received then 'EVENT_TIME_IN_FUTURE' else null end;
  v_status:=case when v_reason is null then 'applied' when v_reason='SOURCE_EVENT_NOT_NEWER' then 'ignored_stale' else 'conflict' end;
  if v_reason is null then
    update public.customers set
      preferred_styles=case when v_patch ? 'preferredStyles' then array(select jsonb_array_elements_text(v_patch->'preferredStyles')) else preferred_styles end,
      preferred_colors=case when v_patch ? 'preferredColors' then array(select jsonb_array_elements_text(v_patch->'preferredColors')) else preferred_colors end,
      size=case when v_patch ? 'size' then v_patch->>'size' else size end,
      beauty=case when v_patch ? 'beauty' then coalesce(beauty,'{}'::jsonb)||v_patch->'beauty'||jsonb_build_object('source','zapier_customer_updates','updatedAt',v_occurred,'vipEarlyAccess',coalesce((beauty->>'vipEarlyAccess')::boolean,false)) else beauty end,
      budget_cents=case when v_patch ? 'budgetCents' then (v_patch->>'budgetCents')::integer else budget_cents end
      where id=p_customer and org_id=p_org;
    insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
      values(p_customer,p_org,'',1,'zapier_customer_updates','proactive')
      on conflict(customer_id) do update set revision=profiles.revision+1,source='zapier_customer_updates',updated_at=clock_timestamp();
    update public.customer_agents set brain_revision=brain_revision+1 where customer_id=p_customer and org_id=p_org;
    v_revision:=v_revision+1;v_applied:=clock_timestamp();
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_patch) k;
  end if;
  insert into ambassadors_local_zapier.receipts(org_id,event_id,customer_id,fingerprint,status,reason,expected_revision,revision,applied_fields,occurred_at,received_at,applied_at)
    values(p_org,p_event_id,p_customer,v_fingerprint,v_status,v_reason,p_expected_revision,v_revision,v_fields,v_occurred,v_received,v_applied) returning * into v_receipt;
  if v_reason is null then
    insert into ambassadors_local_zapier.watermarks(org_id,customer_id,occurred_at,receipt_id) values(p_org,p_customer,v_occurred,v_receipt.id)
      on conflict(org_id,customer_id) do update set occurred_at=excluded.occurred_at,receipt_id=excluded.receipt_id;
  end if;
  perform public.ambassadors_emit_event(p_org,null,'zapier_customer_update_'||v_status,'integration',case when v_status='applied' then 'ok' else 'blocked' end,'zapier.customer_update',null,null,
    'A customer preference integration event was recorded.',jsonb_build_object('receiptId',v_receipt.id,'customerId',p_customer,'status',v_status,'reason',v_reason,'revision',v_revision,'appliedFields',to_jsonb(v_fields)));
  return ambassadors_local_zapier.dto(v_receipt);
end $$;
create or replace function public.ambassadors_local_zapier_catalog_update(p_org text,p_event_id text,p_product text,p_occurred_at timestamptz,p_expected_revision integer,p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_product public.products%rowtype;v_state ambassadors_local_catalog.products%rowtype;v_receipt ambassadors_local_catalog.receipts%rowtype;
 v_patch jsonb:='{}';v_tags text[];v_existing_tags text[];v_fingerprint text;v_occurred timestamptz;v_received timestamptz:=clock_timestamp();v_applied timestamptz;
 v_revision integer;v_reason text;v_status text;v_fields text[]:='{}';
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id) or p_product is null or length(p_product) not between 1 and 120
  or p_expected_revision is null or p_expected_revision<0 or p_occurred_at is null or not isfinite(p_occurred_at) or jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'INVALID_INPUT';end if;
 if p_patch='{}'::jsonb or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('priceCents','isSale','tags','beauty')) then raise exception 'INVALID_INPUT';end if;
 if p_patch ? 'priceCents' then
  if jsonb_typeof(p_patch->'priceCents') is distinct from 'number' or (p_patch->>'priceCents')!~'^[0-9]{1,7}$' then raise exception 'INVALID_INPUT';end if;
  if (p_patch->>'priceCents')::integer not between 1 and 1000000 then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('priceCents',(p_patch->>'priceCents')::integer);
 end if;
 if p_patch ? 'isSale' then
  if jsonb_typeof(p_patch->'isSale') is distinct from 'boolean' then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('isSale',(p_patch->>'isSale')::boolean);
 end if;
 if p_patch ? 'tags' then
  if jsonb_typeof(p_patch->'tags') is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
  if jsonb_array_length(p_patch->'tags')>12 or exists(select 1 from jsonb_array_elements(p_patch->'tags') e where jsonb_typeof(e) is distinct from 'string' or length(trim(e#>>'{}')) not between 1 and 40) then raise exception 'INVALID_INPUT';end if;
  select coalesce(array_agg(t order by t collate "C"),'{}') into v_tags from (select distinct lower(trim(value)) t from jsonb_array_elements_text(p_patch->'tags')) normalized;
  v_patch:=v_patch||jsonb_build_object('tags',to_jsonb(v_tags));
 end if;
 if p_patch ? 'beauty' then
  if not coalesce(ambassadors_skincare.valid_product(p_patch->'beauty'),false) then raise exception 'INVALID_INPUT';end if;
  v_patch:=v_patch||jsonb_build_object('beauty',p_patch->'beauty');
 end if;
 v_occurred:=date_trunc('milliseconds',p_occurred_at);
 v_fingerprint:=encode(public.digest(jsonb_build_object('org',p_org,'connection','zapier_catalog_updates','eventId',p_event_id,'productId',p_product,
  'occurredAt',to_char(v_occurred at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expectedRevision',p_expected_revision,'patch',v_patch)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('zapier-catalog-event:'||p_org||':'||p_event_id,0));
 select * into v_receipt from ambassadors_local_catalog.receipts where org_id=p_org and event_id=p_event_id;
 if found then if v_receipt.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return ambassadors_local_catalog.dto(v_receipt);end if;
 -- Local-only broad invalidation. Acquire no product/agent lock before these locks.
 -- EXCLUSIVE also prevents a row owner from waiting to upgrade its table lock.
 -- The table lock closes the concurrent-new-customer gap; row locks preserve the
 -- canonical customer -> product/agent ordering, including checkout and dispatch.
 lock table public.customers in exclusive mode;
 perform 1 from public.customers where org_id=p_org order by id for update;
 select * into v_product from public.products where org_id=p_org and id=p_product for update;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into v_state from ambassadors_local_catalog.products where org_id=p_org and product_id=p_product for update;
 v_revision:=coalesce(v_state.revision,0);
 v_reason:=case when v_state.last_source_at is not null and v_occurred<=v_state.last_source_at then 'SOURCE_EVENT_NOT_NEWER'
  when p_expected_revision<>v_revision then 'REVISION_MISMATCH'
  when v_occurred>v_received then 'EVENT_TIME_IN_FUTURE'
  when v_state.product_id is null or v_state.fingerprint is distinct from ambassadors_local_catalog.product_fingerprint(v_product) then 'CATALOG_DRIFT' else null end;
 v_status:=case when v_reason is null then 'applied' when v_reason='SOURCE_EVENT_NOT_NEWER' then 'ignored_stale' else 'conflict' end;
 if v_reason is null then
  if v_patch ? 'priceCents' and (v_patch->>'priceCents')::integer<>v_product.price_cents then v_fields:=array_append(v_fields,'priceCents');end if;
  if v_patch ? 'isSale' and (v_patch->>'isSale')::boolean<>v_product.is_sale then v_fields:=array_append(v_fields,'isSale');end if;
  select coalesce(array_agg(t order by t collate "C"),'{}') into v_existing_tags from (select distinct tag t from unnest(v_product.tags) tag) normalized;
  if v_patch ? 'tags' and v_tags is distinct from v_existing_tags then v_fields:=array_append(v_fields,'tags');end if;
  if v_patch ? 'beauty' and v_patch->'beauty' is distinct from (v_product.beauty-'launch') then v_fields:=array_append(v_fields,'beauty');end if;
  if cardinality(v_fields)>0 then
   update public.products set beauty=case when 'beauty'=any(v_fields) then v_patch->'beauty'||case when v_product.beauty ? 'launch' then jsonb_build_object('launch',v_product.beauty->'launch') else '{}'::jsonb end else beauty end,price_cents=case when 'priceCents'=any(v_fields) then (v_patch->>'priceCents')::integer else price_cents end,
    is_sale=case when 'isSale'=any(v_fields) then (v_patch->>'isSale')::boolean else is_sale end,
    tags=case when 'tags'=any(v_fields) then v_tags else tags end where id=p_product and org_id=p_org returning * into v_product;
   perform 1 from public.customer_agents where org_id=p_org order by customer_id,id for update;
   update public.customer_agents set brain_revision=brain_revision+1 where org_id=p_org;
  end if;
  v_revision:=v_revision+1;v_applied:=clock_timestamp();
  update ambassadors_local_catalog.products set revision=v_revision,fingerprint=ambassadors_local_catalog.product_fingerprint(v_product),last_source_at=v_occurred,updated_at=v_applied where product_id=p_product and org_id=p_org;
 end if;
 insert into ambassadors_local_catalog.receipts(org_id,event_id,product_id,fingerprint,status,reason,expected_revision,revision,applied_fields,occurred_at,received_at,applied_at)
  values(p_org,p_event_id,p_product,v_fingerprint,v_status,v_reason,p_expected_revision,v_revision,v_fields,v_occurred,v_received,v_applied) returning * into v_receipt;
 perform public.ambassadors_emit_event(p_org,null,'zapier_catalog_update_'||v_status,'integration',case when v_status='applied' then 'ok' else 'blocked' end,'zapier.catalog_update',null,null,
  'A merchant catalog integration event was recorded.',jsonb_build_object('receiptId',v_receipt.id,'productId',p_product,'status',v_status,'reason',v_reason,'revision',v_revision,'appliedFields',to_jsonb(v_fields)));
 return ambassadors_local_catalog.dto(v_receipt);
end $$;
do $$ declare constraint_name text;begin
 for constraint_name in select conname from pg_constraint where conrelid='ambassadors_local_catalog.receipts'::regclass and pg_get_constraintdef(oid) like '%applied_fields <@%' loop
  execute format('alter table ambassadors_local_catalog.receipts drop constraint %I',constraint_name);
 end loop;
 alter table ambassadors_local_catalog.receipts add constraint skincare_catalog_fields check(applied_fields <@ array['priceCents','isSale','tags','beauty']::text[]);
end $$;
create or replace function ambassadors_local_catalog.product_fingerprint(p public.products)
returns text language sql immutable security invoker set search_path=pg_catalog,public as $$
 select encode(public.digest(jsonb_build_object('id',p.id,'orgId',p.org_id,'name',p.name,'category',p.category,'color',p.color,
  'tags',to_jsonb(p.tags),'priceCents',p.price_cents,'isSale',p.is_sale,'beauty',p.beauty)::text,'sha256'),'hex');
$$;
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
  if p_input ? 'beauty' and not coalesce(ambassadors_skincare.valid_preferences(p_input->'beauty'),false) then raise exception 'INVALID_INPUT';end if;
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
  if p_input ? 'beauty' then
    update public.customers set beauty=coalesce(beauty,'{}'::jsonb)||p_input->'beauty'||jsonb_build_object('vipEarlyAccess',coalesce((beauty->>'vipEarlyAccess')::boolean,false),'source',p_actor,'updatedAt',clock_timestamp()) where id=target and org_id=p_org;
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
create or replace function public.ambassadors_local_zapier_catalog_source(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 with scoped as materialized(select p.*,coalesce(s.revision,0) revision,s.last_source_at from public.products p
  left join ambassadors_local_catalog.products s on s.product_id=p.id and s.org_id=p.org_id where p.org_id=p_org),
 limited as(select * from scoped order by name,id limit 200),
 recent as(select r.* from ambassadors_local_catalog.receipts r where r.org_id=p_org order by r.received_at desc,r.id limit 20)
 select jsonb_build_object('products',coalesce((select jsonb_agg(jsonb_build_object('product',jsonb_build_object('id',p.id,'name',p.name,'category',p.category,'color',p.color,
  'tags',to_jsonb(p.tags),'priceCents',p.price_cents,'isSale',p.is_sale,'imageHint',p.color||' '||p.category)||case when p.beauty is null then '{}'::jsonb else jsonb_build_object('beauty',p.beauty) end,'revision',p.revision,'lastSourceAt',p.last_source_at) order by p.name,p.id) from limited p),'[]'::jsonb),
  'total',(select count(*) from scoped),'limit',200,'receipts',coalesce((select jsonb_agg(ambassadors_local_catalog.dto(r) order by r.received_at desc,r.id) from recent r),'[]'::jsonb)) into v_result;
 return v_result;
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
    'budgetCents',c.budget_cents,'consented',c.consented)||case when c.beauty is null then '{}'::jsonb else jsonb_build_object('beauty',c.beauty) end||case when c.last_purchased is null then '{}'::jsonb else jsonb_build_object('lastPurchased',c.last_purchased) end,
    'notes',coalesce(x.notes,''),'revision',coalesce(x.revision,0),'updatedAt',coalesce(x.updated_at,c.created_at),'source',coalesce(x.source,'Imported profile'),
    'messagePreference',coalesce(x.message_preference,'proactive'),
    'purchaseHistory',coalesce((select jsonb_agg(jsonb_build_object('orderId',h.id,'productId',h.product_id,'productName',h.product_name,'totalCents',h.total_cents,'purchasedAt',h.created_at) order by h.created_at desc)
      from (select o.id,o.product_id,p.name as product_name,o.total_cents,o.created_at from public.orders o join public.products p on p.id=o.product_id
        where o.org_id=p_org and o.customer_id=p_customer and o.status='simulated_completed' order by o.created_at desc limit 5) h),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_recommendation_preview_get(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare snapshot record;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED'; end if;
  -- One statement observes the profile and applicable confirmed preferences together.
  select c.id,c.consented,a.status as agent_status,
    jsonb_build_object('id',c.id,'name',c.name,'segment',c.segment,
      'preferredStyles',to_jsonb(c.preferred_styles),'preferredColors',to_jsonb(c.preferred_colors),
      'size',c.size,'budgetCents',c.budget_cents,'consented',c.consented)
      ||case when c.beauty is null then '{}'::jsonb else jsonb_build_object('beauty',c.beauty) end||case when c.last_purchased is null then '{}'::jsonb else jsonb_build_object('lastPurchased',c.last_purchased) end as customer,
    coalesce(x.revision,0) as profile_revision,a.brain_revision,
    coalesce((select jsonb_agg(jsonb_build_object('key',m.memory_key,'value',m.value_json) order by m.memory_key)
      from public.agent_memories m where m.org_id=p_org and m.customer_agent_id=a.id and m.customer_id=c.id
        and m.memory_consent_id=consent.id and m.status='active'
        and m.memory_key in ('preferred_styles','preferred_colors')),'[]'::jsonb) as memories,
    coalesce((select jsonb_agg(jsonb_build_object('orderId',h.id,'productId',h.product_id,'productName',h.product_name,
      'totalCents',h.total_cents,'purchasedAt',h.created_at) order by h.created_at desc)
      from (select o.id,o.product_id,p.name as product_name,o.total_cents,o.created_at
        from public.orders o join public.products p on p.id=o.product_id
        where o.org_id=p_org and o.customer_id=c.id and o.status='simulated_completed'
        order by o.created_at desc limit 5) h),'[]'::jsonb) as history
    into snapshot
    from public.customers c
    left join ambassadors_local_context.profiles x on x.org_id=p_org and x.customer_id=c.id
    left join public.customer_agents a on a.org_id=p_org and a.customer_id=c.id
    left join lateral (select mc.id from public.agent_memory_consents mc
      where mc.org_id=p_org and mc.customer_agent_id=a.id and mc.customer_id=c.id
        and mc.purpose='recommendations' and mc.revoked_at is null and mc.expires_at>statement_timestamp()
      order by mc.created_at desc,mc.id desc limit 1) consent on true
    where c.org_id=p_org and c.id=p_customer;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not snapshot.consented or snapshot.agent_status is not null and snapshot.agent_status<>'active' then raise exception 'UNAUTHORIZED'; end if;
  return jsonb_build_object('customer',snapshot.customer,'profileRevision',snapshot.profile_revision,
    'brainRevision',snapshot.brain_revision,'memories',snapshot.memories,'purchaseHistory',snapshot.history);
end $$;
revoke all on all functions in schema ambassadors_skincare from public,anon,authenticated;
grant execute on all functions in schema ambassadors_skincare to service_role;
notify pgrst,'reload schema';
-- END PORTED local-skincare.sql

-- Server-owned single-tenant identity membership; no browser/user_metadata role authority.
alter table public.auth_bindings drop constraint if exists auth_bindings_northline_actor_ck;
alter table public.auth_bindings add constraint auth_bindings_northline_actor_ck check (
 org_id='northline' and ((role='customer' and customer_id is not null and customer_id=actor_id and length(actor_id) between 1 and 120)
  or (role='operator' and actor_id='operator_demo' and customer_id is null)
  or (role='manager' and actor_id='manager_demo' and customer_id is null)));
-- Read only the explicit durable expiry column when Supabase provides it.
do $$ begin if exists(select 1 from pg_attribute where attrelid='auth.sessions'::regclass and attname='not_after' and not attisdropped) then
 grant select(not_after) on auth.sessions to service_role;end if;end $$;
create or replace function ambassadors_hosted.session_not_expired(p_session uuid,p_user uuid) returns boolean language plpgsql volatile security invoker set search_path=pg_catalog as $$
declare valid boolean;begin
 if exists(select 1 from pg_attribute where attrelid='auth.sessions'::regclass and attname='not_after' and not attisdropped) then
  execute 'select coalesce(s.not_after,''infinity''::timestamptz)>clock_timestamp() from auth.sessions s where s.id=$1 and s.user_id=$2' into valid using p_session,p_user;
 else select exists(select 1 from auth.sessions where id=p_session and user_id=p_user) into valid;end if;
 return coalesce(valid,false);
end $$;
revoke all on function ambassadors_hosted.session_not_expired(uuid,uuid) from public,anon,authenticated;
grant execute on function ambassadors_hosted.session_not_expired(uuid,uuid) to service_role;
create or replace function public.ambassadors_resolve_auth_session(p_auth_user_id uuid,p_session_id uuid)
returns table(actor_id text,role text,customer_id text,org_id text) language sql stable security invoker set search_path='' as $$
 select b.actor_id,b.role,b.customer_id,b.org_id from public.auth_bindings b join auth.sessions s on s.id=p_session_id and s.user_id=p_auth_user_id
 where b.auth_user_id=p_auth_user_id and b.enabled and b.org_id='northline'
 and ambassadors_hosted.session_not_expired(s.id,s.user_id) and (
  (b.role='customer' and b.actor_id=b.customer_id and exists(select 1 from public.customers c where c.id=b.customer_id and c.org_id=b.org_id))
  or (b.role='operator' and b.actor_id='operator_demo' and b.customer_id is null)
  or (b.role='manager' and b.actor_id='manager_demo' and b.customer_id is null));
$$;
revoke all on function public.ambassadors_resolve_auth_session(uuid,uuid) from public,anon,authenticated;
grant execute on function public.ambassadors_resolve_auth_session(uuid,uuid) to service_role;

create schema if not exists ambassadors_hosted;
revoke all on schema ambassadors_hosted from public,anon,authenticated;
grant usage on schema ambassadors_hosted to service_role;
create table if not exists ambassadors_hosted.schema_versions(version text primary key,installed_at timestamptz not null default clock_timestamp());
alter table ambassadors_hosted.schema_versions enable row level security;
revoke all on ambassadors_hosted.schema_versions from public,anon,authenticated;
grant select on ambassadors_hosted.schema_versions to service_role;
do $$ begin if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename='schema_versions' and policyname='service_only') then
 create policy service_only on ambassadors_hosted.schema_versions for select to service_role using(true);end if;end $$;
insert into ambassadors_hosted.schema_versions(version) values('invited-mvp-v1') on conflict do nothing;
create or replace function public.ambassadors_hosted_readiness() returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare signature text;missing text[]:='{}';f regprocedure;t record;
begin
 if not exists(select 1 from ambassadors_hosted.schema_versions where version='invited-mvp-v1') then missing:=array_append(missing,'schema_version');end if;
 foreach signature in array array[
 'public.ambassadors_resolve_auth_session(uuid,uuid)',
 'public.ambassadors_bootstrap_customer_agent(text,text,text)',
 'public.ambassadors_hosted_rate_limit(text,text)',
 'public.ambassadors_local_context_get(text,text,text)',
 'public.ambassadors_consent(text,text,jsonb)',
 'public.ambassadors_order(text,text,jsonb,boolean)',
 'public.ambassadors_local_portal_order_history(text,text)',
 'public.ambassadors_local_recovery_case_get(text,text,uuid)',
 'public.ambassadors_local_recovery_offer_propose(text,text,uuid,text,integer,text)',
 'public.ambassadors_relationship_workspace(text,text,text)',
 'public.ambassadors_relationship_command(text,text,text,text,uuid,integer,uuid,text)',
 'public.ambassadors_relationship_due_tick(text)',
 'public.ambassadors_relationship_planning_claim(uuid)',
 'public.ambassadors_relationship_knowledge_detail(text,text,uuid,integer)',
 'public.ambassadors_relationship_execution_tick(text)'
 ] loop
  f:=to_regprocedure(signature);
  if f is null then missing:=array_append(missing,signature);
  elsif not has_function_privilege('service_role',f,'EXECUTE') or has_function_privilege('anon',f,'EXECUTE') or has_function_privilege('authenticated',f,'EXECUTE') then missing:=array_append(missing,'acl:'||signature);end if;
 end loop;
 for t in select n.nspname,c.relname,c.oid,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where c.relkind='r' and (n.nspname like 'ambassadors_local_%' or n.nspname in ('ambassadors_skincare','ambassadors_hosted') or (n.nspname='public' and c.relname in ('auth_bindings','agent_delegations','customer_agents','agent_memory_consents','customer_agent_receipts','agent_memories','agent_tasks'))) loop
  if not t.relrowsecurity or has_table_privilege('anon',t.oid,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',t.oid,'SELECT,INSERT,UPDATE,DELETE') then missing:=array_append(missing,'acl:'||t.nspname||'.'||t.relname);end if;
 end loop;
 return jsonb_build_object('version','invited-mvp-v1','ready',cardinality(missing)=0,'missing',to_jsonb(missing));
end $$;
revoke all on function public.ambassadors_hosted_readiness() from public,anon,authenticated;
grant execute on function public.ambassadors_hosted_readiness() to service_role;
notify pgrst,'reload schema';

-- Bounded invited-pilot request throttles, shared by all serverless replicas.
create table if not exists ambassadors_hosted.request_limits(bucket text primary key,window_start bigint not null,hits integer not null check(hits>=0));
alter table ambassadors_hosted.request_limits enable row level security;
revoke all on ambassadors_hosted.request_limits from public,anon,authenticated;
grant select,insert,update on ambassadors_hosted.request_limits to service_role;
do $$ begin if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename='request_limits' and policyname='service_only') then
 create policy service_only on ambassadors_hosted.request_limits for all to service_role using(true) with check(true);end if;end $$;
create or replace function public.ambassadors_hosted_rate_limit(p_policy text,p_subject text default null) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare max_hits integer;window_key bigint;current_seconds bigint;hits_count integer;bucket_key text;prior ambassadors_hosted.request_limits;
begin
 max_hits:=case p_policy when 'auth_login' then 20 when 'auth_refresh' then 60 when 'agent' then 60 when 'model' then 10 when 'delegation' then 10 when 'integration' then 30 end;
 if max_hits is null or length(coalesce(p_subject,''))>120 then raise exception 'INVALID_INPUT';end if;
 bucket_key:=p_policy||':'||coalesce(nullif(p_subject,''),'global');
 insert into ambassadors_hosted.request_limits(bucket,window_start,hits) values(bucket_key,0,0) on conflict(bucket) do nothing;
 select * into prior from ambassadors_hosted.request_limits where bucket=bucket_key for update;
 -- Capture the window after contention; a waiting request must never restore an older window.
 current_seconds:=floor(extract(epoch from clock_timestamp()))::bigint;window_key:=current_seconds/60;
 hits_count:=case when prior.window_start=window_key then least(prior.hits+1,max_hits+1) else 1 end;
 update ambassadors_hosted.request_limits set window_start=window_key,hits=hits_count where bucket=bucket_key;
 return jsonb_build_object('allowed',hits_count<=max_hits,'retryAfterSeconds',case when hits_count>max_hits then 60-(current_seconds%60) else 0 end);
end $$;
revoke all on function public.ambassadors_hosted_rate_limit(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_hosted_rate_limit(text,text) to service_role;
notify pgrst,'reload schema';

create table if not exists ambassadors_hosted.provision_commands(idempotency_key text primary key,fingerprint text not null,receipt jsonb not null,created_at timestamptz not null default clock_timestamp());
alter table ambassadors_hosted.provision_commands enable row level security;
revoke all on ambassadors_hosted.provision_commands from public,anon,authenticated;
grant select,insert on ambassadors_hosted.provision_commands to service_role;
do $$ begin if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted' and tablename='provision_commands' and policyname='service_only') then
 create policy service_only on ambassadors_hosted.provision_commands for all to service_role using(true) with check(true);end if;end $$;
drop trigger if exists hosted_provision_receipt_immutable on ambassadors_hosted.provision_commands;
create trigger hosted_provision_receipt_immutable before update or delete on ambassadors_hosted.provision_commands for each row execute function public.ambassadors_reject_event_mutation();

-- Administrative pilot provisioning only: replace selected bindings, preserve Auth users.
grant select(id,email) on auth.users to service_role;
create or replace function public.ambassadors_hosted_bind_pilot_logins(p_bindings jsonb,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog as $$
declare prior ambassadors_hosted.provision_commands;fp text;receipt jsonb;item jsonb;actor text;role_name text;user_key uuid;allowed_actors text[]:=array['maya','jordan','priya','operator_demo','manager_demo'];
begin
 if p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(p_bindings::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('hosted-pilot-bindings:'||p_key,0));
 select * into prior from ambassadors_hosted.provision_commands where idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 allowed_actors:=allowed_actors||array(select 'customer-00000000-0000-4000-8000-'||lpad(n::text,12,'0') from generate_series(4,12) n);
 if jsonb_typeof(p_bindings) is distinct from 'array' or jsonb_array_length(p_bindings)<>14 then raise exception 'INVALID_INPUT';end if;
 if (select count(distinct e->>'actorId') from jsonb_array_elements(p_bindings) e)<>14 or (select count(distinct e->>'userId') from jsonb_array_elements(p_bindings) e)<>14 then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('hosted-pilot-logins:northline',0));
 for item in select value from jsonb_array_elements(p_bindings) loop
  if jsonb_typeof(item) is distinct from 'object' or (select count(*) from jsonb_object_keys(item))<>3 or not item ?& array['userId','actorId','role'] then raise exception 'INVALID_INPUT';end if;
  actor:=item->>'actorId';role_name:=item->>'role';user_key:=(item->>'userId')::uuid;
  if not actor=any(allowed_actors) or role_name is distinct from (case actor when 'operator_demo' then 'operator' when 'manager_demo' then 'manager' else 'customer' end) then raise exception 'UNAUTHORIZED';end if;
  if not exists(select 1 from auth.users u where u.id=user_key and u.email like actor||'.%@ambassadors-pilot.example') then raise exception 'UNAUTHORIZED';end if;
  if role_name='customer' and not exists(select 1 from public.customers where id=actor and org_id='northline' and consented) then raise exception 'UNAUTHORIZED';end if;
  if exists(select 1 from public.auth_bindings b where b.auth_user_id=user_key and (b.org_id<>'northline' or b.actor_id<>actor)) then raise exception 'CONFLICT';end if;
 end loop;
 delete from public.auth_bindings where org_id='northline' and actor_id=any(allowed_actors);
 for item in select value from jsonb_array_elements(p_bindings) loop
  actor:=item->>'actorId';role_name:=item->>'role';user_key:=(item->>'userId')::uuid;
  insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id,enabled) values(user_key,'northline',actor,role_name,case when role_name='customer' then actor else null end,true);
 end loop;
 receipt:=jsonb_build_object('bound',14,'idempotencyKey',p_key);
 insert into ambassadors_hosted.provision_commands(idempotency_key,fingerprint,receipt) values(p_key,fp,receipt);
 return receipt;
end $$;
revoke all on function public.ambassadors_hosted_bind_pilot_logins(jsonb,text) from public,anon,authenticated;
grant execute on function public.ambassadors_hosted_bind_pilot_logins(jsonb,text) to service_role;
notify pgrst,'reload schema';

-- Hosted account history remains readable after relationship/recommendation consent is withdrawn.
-- These read-only projections retain all customer/order/receipt ownership checks. Local session
-- installers keep their existing gates; commerce, recommendations and observer authority are unchanged.
create or replace function public.ambassadors_local_portal_order_outcome(p_org text,p_customer text,p_product text,p_key text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare s jsonb;m jsonb;o jsonb;r jsonb;a jsonb;d jsonb;original jsonb;recorded text;v_receipt jsonb:=null;v_closure ambassadors_local_portal_orders.closures%rowtype;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or length(p_customer) not between 1 and 120 or p_product is null or length(p_product) not between 1 and 120
  or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 -- Own closure takes precedence over a later foreign order sharing the global key.
 select * into v_closure from ambassadors_local_portal_orders.closures where org_id=p_org and customer_id=p_customer and order_key=p_key;
 if found then
  if v_closure.product_id is distinct from p_product then raise exception 'CONFLICT';end if;
  if not exists(select 1 from public.customers where org_id=p_org and id=p_customer) then raise exception 'UNAUTHORIZED';end if;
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
 if s->'customer'='null'::jsonb then raise exception 'UNAUTHORIZED';end if;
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
   or (d->>'completedAt')::timestamptz is distinct from (a->>'created_at')::timestamptz then raise exception 'INTERNAL_ERROR';end if;
  v_receipt:=jsonb_build_object('id',d->'id','runId',d->'runId','kind',d->'kind','completedAt',d->'completedAt',
   'simulated',true,'totalCents',d->'totalCents','status',d->'status','productId',d->'productId');
 elsif jsonb_array_length(s->'receipts')<>0 or r->>'receipt_id' is not null then raise exception 'INTERNAL_ERROR';end if;
 if recorded='completed' then
  if v_receipt is null or original->'receipt' is distinct from d or original#>>'{run,receiptId}' is distinct from r->>'receipt_id' then raise exception 'INTERNAL_ERROR';end if;
 elsif nullif(original->'receipt','null'::jsonb) is not null or original#>>'{run,receiptId}' is not null then raise exception 'INTERNAL_ERROR';end if;
 return jsonb_build_object('customerId',p_customer,'productId',p_product,'orderKey',p_key,'checkedAt',statement_timestamp(),'recordedState',recorded,'closure',null,
  'current',jsonb_build_object('orderId',o->'id','runId',r->'id','state',r->'state','totalCents',o->'total_cents','receipt',v_receipt));
end $$;
create or replace function public.ambassadors_local_portal_order_history(p_org text,p_customer text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare v_order record;v_proof jsonb;v_orders jsonb:='[]'::jsonb;v_total bigint;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or length(p_customer) not between 1 and 120 then raise exception 'INVALID_INPUT';end if;
 if not exists(select 1 from public.customers where org_id=p_org and id=p_customer) then raise exception 'UNAUTHORIZED';end if;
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

notify pgrst,'reload schema';
