-- Authenticated operational catalog updates for the isolated local demo only.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Catalog integration requires the isolated loopback database on port 54329';end if;
end $$;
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
commit;
