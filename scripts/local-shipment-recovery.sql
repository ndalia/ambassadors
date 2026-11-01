-- Local-only, simulated shipment-delay goodwill offers. Installed before workflow jobs.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Recovery storage requires the isolated loopback database'; end if;
end $$;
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
commit;
