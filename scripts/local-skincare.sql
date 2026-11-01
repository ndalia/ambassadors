-- Additive Dew Edit scenario, installed only in its dedicated loopback database.
begin;
do $$ begin
  if current_database()<>'ambassadors_skincare_demo' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then raise exception 'Skincare requires the dedicated loopback database'; end if;
end $$;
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
commit;
