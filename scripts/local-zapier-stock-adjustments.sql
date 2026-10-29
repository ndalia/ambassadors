-- Local stock movements preserve canonical purchase consumption.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Stock integration requires the isolated loopback database on port 54329';end if;
end $$;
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
commit;
