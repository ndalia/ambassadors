-- Authenticated local integration: explicit preferences only, with durable event outcomes.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) then raise exception 'Zapier storage requires the isolated loopback database';end if;
end $$;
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
commit;
