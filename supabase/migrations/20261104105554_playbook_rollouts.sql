-- Phase 4: versioned playbook evaluation and explicit organization rollout.
-- public.playbooks.revision remains the version identity; this migration does
-- not introduce a duplicate playbook-version table.

create table if not exists public.playbook_evaluations (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  playbook_id uuid not null references public.playbooks(id),
  playbook_revision integer not null check (playbook_revision > 0),
  policy_digest text not null check (policy_digest ~ '^[0-9a-f]{64}$'),
  vector_set text not null check (vector_set = 'store-transfer-v1'),
  status text not null check (status in ('passed', 'failed')),
  vectors jsonb not null check (jsonb_typeof(vectors) = 'array' and jsonb_array_length(vectors)=6),
  evaluated_by text not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (playbook_id, policy_digest, vector_set)
);

create table if not exists public.playbook_rollouts (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  playbook_id uuid not null references public.playbooks(id),
  playbook_code text not null,
  playbook_revision integer not null check (playbook_revision > 0),
  scope_kind text not null default 'organization' check (scope_kind = 'organization'),
  version integer not null default 1 check (version > 0),
  state text not null check (state in ('staged', 'active', 'paused', 'rolled_back')),
  evaluation_id uuid not null references public.playbook_evaluations(id),
  policy_digest text not null check (policy_digest ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by text not null,
  staged_at timestamptz not null default clock_timestamp(),
  activated_at timestamptz,
  paused_at timestamptz,
  rolled_back_at timestamptz,
  unique (org_id, playbook_id),
  unique (org_id, playbook_code, playbook_revision)
);

create table if not exists public.playbook_rollout_audit (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  rollout_id uuid not null references public.playbook_rollouts(id),
  playbook_id uuid not null references public.playbooks(id),
  playbook_revision integer not null check (playbook_revision > 0),
  evaluation_id uuid references public.playbook_evaluations(id),
  policy_digest text check (policy_digest is null or policy_digest ~ '^[0-9a-f]{64}$'),
  action text not null check (action in ('stage', 'activate', 'pause', 'rollback')),
  actor_id text not null,
  rollout_version integer not null check (rollout_version > 0),
  from_state text check (from_state is null or from_state in ('staged', 'active', 'paused', 'rolled_back')),
  to_state text not null check (to_state in ('staged', 'active', 'paused', 'rolled_back')),
  target_playbook_id uuid references public.playbooks(id),
  idempotency_key text,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists idx_playbook_evaluations_scope
  on public.playbook_evaluations(org_id, playbook_id, created_at desc, id desc);
create index if not exists idx_playbook_rollouts_scope
  on public.playbook_rollouts(org_id, playbook_code, playbook_revision, state, id);
create unique index if not exists idx_playbook_rollouts_one_active_code
  on public.playbook_rollouts(org_id, playbook_code) where state = 'active';
create index if not exists idx_playbook_rollout_audit_rollout
  on public.playbook_rollout_audit(org_id, rollout_id, created_at desc, id desc);

alter table public.playbook_evaluations enable row level security;
alter table public.playbook_rollouts enable row level security;
alter table public.playbook_rollout_audit enable row level security;
revoke all on table public.playbook_evaluations, public.playbook_rollouts, public.playbook_rollout_audit from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.playbook_evaluations, public.playbook_rollouts, public.playbook_rollout_audit from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.playbook_evaluations, public.playbook_rollouts, public.playbook_rollout_audit from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke all on table public.playbook_evaluations, public.playbook_rollouts, public.playbook_rollout_audit from service_role;
    grant select,insert on table public.playbook_evaluations, public.playbook_rollout_audit to service_role;
    grant select,insert,update on table public.playbook_rollouts to service_role;
  end if;
end
$$;


create or replace function public.ambassadors_playbook_append_only()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  raise exception using message = 'CONFLICT', detail = 'Playbook evaluation and rollout audit records are append-only.';
end;
$$;
drop trigger if exists ambassadors_playbook_evaluation_append_only on public.playbook_evaluations;
create trigger ambassadors_playbook_evaluation_append_only before update or delete on public.playbook_evaluations
for each row execute function public.ambassadors_playbook_append_only();
drop trigger if exists ambassadors_playbook_rollout_audit_append_only on public.playbook_rollout_audit;
create trigger ambassadors_playbook_rollout_audit_append_only before update or delete on public.playbook_rollout_audit
for each row execute function public.ambassadors_playbook_append_only();

create or replace function public.ambassadors_playbook_immutable_after_approval()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if old.status = 'approved' and (
    new.status is distinct from old.status or new.code is distinct from old.code
    or new.revision is distinct from old.revision or new.source_case_id is distinct from old.source_case_id
    or new.conditions is distinct from old.conditions or new.action_spec is distinct from old.action_spec
    or new.requires_customer_consent is distinct from old.requires_customer_consent
    or new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
  ) then
    raise exception using message = 'CONFLICT', detail = 'Approved playbook policy contents and approval metadata are immutable; create a new revision.';
  end if;
  return new;
end;
$$;
drop trigger if exists ambassadors_playbook_immutable_after_approval on public.playbooks;
create trigger ambassadors_playbook_immutable_after_approval before update on public.playbooks
for each row execute function public.ambassadors_playbook_immutable_after_approval();

create or replace function public.ambassadors_playbook_policy_digest(
  p_code text, p_conditions jsonb, p_action_spec jsonb,
  p_requires_customer_consent boolean, p_revision integer
) returns text
language sql immutable
set search_path = pg_catalog, public, pg_temp
as $$
  select encode(public.digest(jsonb_build_object(
    'code', p_code, 'conditions', p_conditions, 'action_spec', p_action_spec,
    'requires_customer_consent', p_requires_customer_consent, 'revision', p_revision
  )::text, 'sha256'), 'hex');
$$;

create or replace function public.ambassadors_playbook_evaluation_vectors(p_conditions jsonb, p_org text)
returns jsonb language plpgsql immutable set search_path=pg_catalog,public,pg_temp as $$
declare v record; v_actual boolean; v_result jsonb:='[]'::jsonb;
begin
  for v in select * from (values
    ('northline/SF-STORE/10000/stock=1/consent=true',p_org,'SF-STORE',10000,1,true,true),
    ('amount=10001',p_org,'SF-STORE',10001,1,true,false),
    ('store-stock=0',p_org,'SF-STORE',10000,0,true,false),
    ('customer-consent=false',p_org,'SF-STORE',10000,1,false,false),
    ('store=OTHER-STORE',p_org,'OTHER-STORE',10000,1,true,false),
    ('organization=other-org','other-org','SF-STORE',10000,1,true,false)
  ) cases(name,org_id,store_id,total_cents,stock,consent,expected_allowed) loop
    begin
      v_actual:=coalesce(public.ambassadors_playbook_policy_allows(p_conditions,v.org_id,v.store_id,v.total_cents,v.stock,v.consent),false);
    exception when data_exception then
      -- Malformed legacy JSON is a failed policy, not a failed deployment.
      v_actual:=false;
    end;
    v_result:=v_result||jsonb_build_array(jsonb_build_object('name',v.name,
      'expectedAllowed',v.expected_allowed,'actualAllowed',v_actual,'passed',v_actual=v.expected_allowed));
  end loop;
  return v_result;
end;
$$;

-- Existing approved/enabled rows are retained only after the exact six-vector
-- check. Other legacy candidates are paused with a labelled migration record;
-- invalid policies cannot retain authority or become rollback targets.
do $$
declare
  p record; v_vectors jsonb; v_digest text; v_passed boolean; v_exact boolean; v_active boolean;
  v_eval_id uuid; v_rollout_id uuid;
begin
  for p in select pb.* from public.playbooks pb where pb.org_id='northline' and pb.status='approved' and pb.enabled and not exists(select 1 from public.playbook_rollouts r where r.org_id=pb.org_id and r.playbook_id=pb.id) order by pb.code,pb.approved_at desc nulls last,pb.created_at desc,pb.revision desc,pb.id loop
    v_vectors := public.ambassadors_playbook_evaluation_vectors(p.conditions,p.org_id);
    select coalesce(bool_and(coalesce((value->>'passed')::boolean,false)),false) into v_passed from jsonb_array_elements(v_vectors) as vector(value);
    v_exact := p.code='TRANSFER_FROM_STORE_UNDER_LIMIT' and p.requires_customer_consent
      and p.conditions=jsonb_build_object('max_order_value_cents',10000,'store_stock_gte',1,'allowed_stores',jsonb_build_array('SF-STORE'),'org_id','northline','customer_consent_required',true)
      and p.action_spec=jsonb_build_object('type','fulfill_from_store_simulated','fulfillment_location','SF-STORE');
    v_digest := public.ambassadors_playbook_policy_digest(p.code,p.conditions,p.action_spec,p.requires_customer_consent,p.revision);
    insert into public.playbook_evaluations(org_id,playbook_id,playbook_revision,policy_digest,vector_set,status,vectors,evaluated_by)
      values(p.org_id,p.id,p.revision,v_digest,'store-transfer-v1',case when v_passed and v_exact then 'passed' else 'failed' end,v_vectors,'migration:20261104105554') returning id into v_eval_id;
    select exists(select 1 from public.playbook_rollouts r where r.org_id=p.org_id and r.playbook_code=p.code and r.state='active') into v_active;
    insert into public.playbook_rollouts(org_id,playbook_id,playbook_code,playbook_revision,state,evaluation_id,policy_digest,updated_by,activated_at,paused_at)
      values(p.org_id,p.id,p.code,p.revision,case when v_passed and v_exact and not v_active then 'active' else 'paused' end,v_eval_id,v_digest,'migration:20261104105554',case when v_passed and v_exact and not v_active then clock_timestamp() else null end,case when v_passed and v_exact and not v_active then null else clock_timestamp() end) returning id into v_rollout_id;
    if not (v_passed and v_exact and not v_active) then update public.playbooks set enabled=false where id=p.id and org_id=p.org_id; end if;
    insert into public.playbook_rollout_audit(org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,action,actor_id,rollout_version,from_state,to_state,idempotency_key)
      values(p.org_id,v_rollout_id,p.id,p.revision,v_eval_id,v_digest,case when v_passed and v_exact and not v_active then 'activate' else 'pause' end,'migration:20261104105554',1,null,case when v_passed and v_exact and not v_active then 'active' else 'paused' end,'migration:20261104105554:'||p.id::text);
  end loop;
end
$$;

-- The existing approval RPC remains the wire-compatible entry point. This
-- trigger runs only after its manager/proposer/negative-vector checks succeed,
-- stages the revision, and changes the compatibility bit back to false before
-- the RPC returns its frozen Playbook DTO.
create or replace function public.ambassadors_stage_approved_playbook()
returns trigger
language plpgsql security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare v_vectors jsonb; v_digest text; v_eval_id uuid; v_rollout_id uuid; v_passed boolean; v_exact boolean;
begin
  if old.status <> 'approved' and new.status='approved' then
    v_vectors := public.ambassadors_playbook_evaluation_vectors(new.conditions,new.org_id);
    select coalesce(bool_and(coalesce((value->>'passed')::boolean,false)),false)
      into v_passed from jsonb_array_elements(v_vectors) as vector(value);
    v_exact := new.code='TRANSFER_FROM_STORE_UNDER_LIMIT' and new.requires_customer_consent
      and new.conditions=jsonb_build_object('max_order_value_cents',10000,'store_stock_gte',1,'allowed_stores',jsonb_build_array('SF-STORE'),'org_id',new.org_id,'customer_consent_required',true)
      and new.action_spec=jsonb_build_object('type','fulfill_from_store_simulated','fulfillment_location','SF-STORE');
    if not (v_passed and v_exact) then
      raise exception using message='APPROVAL_REQUIRED', detail='The approved playbook failed its durable policy evaluation.';
    end if;
    v_digest := public.ambassadors_playbook_policy_digest(new.code,new.conditions,new.action_spec,new.requires_customer_consent,new.revision);
    insert into public.playbook_evaluations(org_id,playbook_id,playbook_revision,policy_digest,vector_set,status,vectors,evaluated_by)
      values(new.org_id,new.id,new.revision,v_digest,'store-transfer-v1','passed',v_vectors,coalesce(new.approved_by,'manager_demo')) returning id into v_eval_id;
    insert into public.playbook_rollouts(org_id,playbook_id,playbook_code,playbook_revision,state,evaluation_id,policy_digest,updated_by)
      values(new.org_id,new.id,new.code,new.revision,'staged',v_eval_id,v_digest,coalesce(new.approved_by,'manager_demo')) returning id into v_rollout_id;
    update public.playbooks set enabled=false where id=new.id and org_id=new.org_id;
    insert into public.playbook_rollout_audit(org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,action,actor_id,rollout_version,from_state,to_state)
      values(new.org_id,v_rollout_id,new.id,new.revision,v_eval_id,v_digest,'stage',coalesce(new.approved_by,'manager_demo'),1,null,'staged');
  end if;
  return new;
end
$$;
drop trigger if exists ambassadors_stage_approved_playbook on public.playbooks;
create trigger ambassadors_stage_approved_playbook after update on public.playbooks
for each row execute function public.ambassadors_stage_approved_playbook();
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
     join public.playbook_rollouts r on r.org_id=p.org_id and r.playbook_id=p.id
       and r.playbook_revision=p.revision and r.playbook_code=p.code and r.state='active'
     join public.playbook_evaluations e on e.id=r.evaluation_id and e.org_id=p.org_id
       and e.playbook_id=p.id and e.playbook_revision=p.revision and e.status='passed'
       and e.policy_digest=r.policy_digest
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
       and public.ambassadors_playbook_policy_digest(p.code,p.conditions,p.action_spec,p.requires_customer_consent,p.revision)=r.policy_digest
       and public.ambassadors_playbook_policy_digest(p.code,p.conditions,p.action_spec,p.requires_customer_consent,p.revision)=e.policy_digest
     order by p.revision desc, p.id
     limit 1 for share of p,r;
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
        jsonb_build_object('playbookId', v_playbook.id::text, 'revision', v_playbook.revision, 'rolloutId', (select r.id::text from public.playbook_rollouts r where r.org_id=p_org and r.playbook_id=v_playbook.id), 'evaluationId', (select r.evaluation_id::text from public.playbook_rollouts r where r.org_id=p_org and r.playbook_id=v_playbook.id), 'policyDigest', (select r.policy_digest from public.playbook_rollouts r where r.org_id=p_org and r.playbook_id=v_playbook.id), 'location', 'SF-STORE')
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

revoke all on function public.ambassadors_order(text,text,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.ambassadors_order(text,text,jsonb,boolean) to service_role;

create or replace function public.ambassadors_playbook_rollout(
  p_org text, p_actor text, p_playbook_id uuid, p_payload jsonb
) returns jsonb
language plpgsql security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_action text; v_key text; v_expected_actor text; v_expected_version integer; v_digest text; v_target_id uuid;
  v_request jsonb; v_replay jsonb; v_playbook public.playbooks%rowtype; v_playbook_code text; v_target public.playbooks%rowtype;
  v_rollout public.playbook_rollouts%rowtype; v_target_rollout public.playbook_rollouts%rowtype;
  v_eval public.playbook_evaluations%rowtype; v_target_eval public.playbook_evaluations%rowtype;
  v_audit_id uuid := gen_random_uuid(); v_active jsonb; v_response jsonb; v_policy_digest text;
  v_from_state text; v_target_from_state text;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception using message='UNAUTHORIZED'; end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then raise exception using message='INVALID_INPUT'; end if;
  v_action:=p_payload->>'action'; v_key:=nullif(btrim(p_payload->>'idempotencyKey'),''); v_expected_actor:=p_payload->>'expectedActorId'; v_digest:=lower(coalesce(p_payload->>'policyDigest',''));
  if v_action is null or v_action not in ('activate','pause','rollback') or v_key is null or length(v_key)<8 or length(v_key)>160 or v_expected_actor is distinct from p_actor or v_digest !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_payload->'expectedVersion') is distinct from 'number' or coalesce(p_payload->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$' then raise exception using message='INVALID_INPUT'; end if;
  if (p_payload->>'expectedVersion')::numeric>2147483647 or exists(select 1 from jsonb_object_keys(p_payload) k where k not in ('action','idempotencyKey','expectedActorId','expectedVersion','policyDigest','targetPlaybookId')) then raise exception using message='INVALID_INPUT'; end if;
  v_expected_version:=(p_payload->>'expectedVersion')::integer;
  if p_payload ? 'targetPlaybookId' then
    if coalesce(p_payload->>'targetPlaybookId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception using message='INVALID_INPUT'; end if;
    v_target_id:=(p_payload->>'targetPlaybookId')::uuid;
  end if;
  if v_action='rollback' and v_target_id is null then raise exception using message='INVALID_INPUT'; end if;
  if v_action<>'rollback' and v_target_id is not null then raise exception using message='INVALID_INPUT'; end if;
  v_request:=jsonb_build_object('actorId',p_actor,'playbookId',p_playbook_id,'payload',p_payload);
  v_replay:=public.ambassadors_mutation_replay(p_org,'playbook_rollout',v_key,v_request);
  if v_replay is not null then return v_replay; end if;
  select code into v_playbook_code from public.playbooks where org_id=p_org and id=p_playbook_id;
  if not found then raise exception using message='NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('playbook-rollout:'||p_org||':'||v_playbook_code,0));
  select * into v_playbook from public.playbooks where org_id=p_org and id=p_playbook_id for update;
  if not found then raise exception using message='NOT_FOUND'; end if;
  select * into v_rollout from public.playbook_rollouts where org_id=p_org and playbook_id=p_playbook_id for update;
  if v_playbook.code is distinct from v_playbook_code or v_playbook.status<>'approved' then raise exception using message='APPROVAL_REQUIRED'; end if;
  if not found or v_rollout.playbook_revision<>v_playbook.revision or v_rollout.playbook_code<>v_playbook.code or v_rollout.version<>v_expected_version or v_rollout.policy_digest<>v_digest then raise exception using message='CONFLICT',detail='The rollout changed; refresh its version and digest.'; end if;
  v_policy_digest:=public.ambassadors_playbook_policy_digest(v_playbook.code,v_playbook.conditions,v_playbook.action_spec,v_playbook.requires_customer_consent,v_playbook.revision);
  if v_policy_digest<>v_digest then raise exception using message='CONFLICT',detail='The playbook policy digest no longer matches the evaluated revision.'; end if;
  select * into v_eval from public.playbook_evaluations where id=v_rollout.evaluation_id and org_id=p_org;
  if not found or v_eval.status<>'passed' or v_eval.policy_digest<>v_digest or v_eval.playbook_id<>p_playbook_id or v_eval.playbook_revision<>v_playbook.revision then raise exception using message='APPROVAL_REQUIRED'; end if;
  v_from_state:=v_rollout.state;
  if v_action='activate' then
    if v_rollout.state not in ('staged','paused') then raise exception using message='CONFLICT',detail='Only staged or paused rollouts can be activated.'; end if;
    if exists(select 1 from public.playbook_rollouts r where r.org_id=p_org and r.playbook_code=v_playbook.code and r.state='active' and r.id<>v_rollout.id) then raise exception using message='CONFLICT',detail='Another revision is active; pause it or explicitly roll back.'; end if;
    update public.playbooks set enabled=true where id=p_playbook_id and org_id=p_org;
    update public.playbook_rollouts set state='active',version=version+1,updated_at=clock_timestamp(),updated_by=p_actor,activated_at=clock_timestamp(),paused_at=null,rolled_back_at=null where id=v_rollout.id returning * into v_rollout;
    insert into public.playbook_rollout_audit(org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,action,actor_id,rollout_version,from_state,to_state,idempotency_key) values(p_org,v_rollout.id,p_playbook_id,v_playbook.revision,v_rollout.evaluation_id,v_digest,'activate',p_actor,v_rollout.version,v_from_state,'active',v_key) returning id into v_audit_id;
  elsif v_action='pause' then
    if v_rollout.state<>'active' then raise exception using message='CONFLICT',detail='Only an active rollout can be paused.'; end if;
    update public.playbooks set enabled=false where id=p_playbook_id and org_id=p_org;
    update public.playbook_rollouts set state='paused',version=version+1,updated_at=clock_timestamp(),updated_by=p_actor,paused_at=clock_timestamp() where id=v_rollout.id returning * into v_rollout;
    insert into public.playbook_rollout_audit(org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,action,actor_id,rollout_version,from_state,to_state,idempotency_key) values(p_org,v_rollout.id,p_playbook_id,v_playbook.revision,v_rollout.evaluation_id,v_digest,'pause',p_actor,v_rollout.version,'active','paused',v_key) returning id into v_audit_id;
  else
    if v_rollout.state not in ('active','paused') then raise exception using message='CONFLICT',detail='Rollback requires an active or paused current rollout.'; end if;
    if exists(select 1 from public.playbook_rollouts r where r.org_id=p_org and r.playbook_code=v_playbook.code and r.state='active' and r.id<>v_rollout.id) then raise exception using message='CONFLICT',detail='Another rollout is active.'; end if;
    select * into v_target from public.playbooks where org_id=p_org and id=v_target_id and code=v_playbook.code and revision<v_playbook.revision for update;
    if not found then raise exception using message='CONFLICT',detail='Rollback target must be a lower revision of the same code and organization.'; end if;
    select * into v_target_rollout from public.playbook_rollouts where org_id=p_org and playbook_id=v_target.id for update;
    if not found then raise exception using message='CONFLICT',detail='Rollback target has no rollout record.'; end if;
    select * into v_target_eval from public.playbook_evaluations where id=v_target_rollout.evaluation_id and org_id=p_org;
    if not found or v_target.status<>'approved' or v_target_rollout.playbook_revision<>v_target.revision or v_target_rollout.playbook_code<>v_target.code or v_target_eval.playbook_id<>v_target.id or v_target_eval.playbook_revision<>v_target.revision or v_target_rollout.state not in ('paused','rolled_back') or v_target_eval.status<>'passed' or v_target_eval.policy_digest<>v_target_rollout.policy_digest or public.ambassadors_playbook_policy_digest(v_target.code,v_target.conditions,v_target.action_spec,v_target.requires_customer_consent,v_target.revision)<>v_target_rollout.policy_digest or not exists(select 1 from public.playbook_rollout_audit a where a.org_id=p_org and a.rollout_id=v_target_rollout.id and a.playbook_id=v_target.id and a.playbook_revision=v_target.revision and a.evaluation_id=v_target_rollout.evaluation_id and a.policy_digest=v_target_rollout.policy_digest and a.action='activate' and a.to_state='active' and a.target_playbook_id is null and a.rollout_version<v_target_rollout.version) then raise exception using message='APPROVAL_REQUIRED',detail='Rollback target must be a previously active revision with a matching passed evaluation.'; end if;
    v_target_from_state:=v_target_rollout.state;
    update public.playbooks set enabled=false where id=p_playbook_id and org_id=p_org;
    update public.playbooks set enabled=true where id=v_target.id and org_id=p_org;
    update public.playbook_rollouts set state='rolled_back',version=version+1,updated_at=clock_timestamp(),updated_by=p_actor,rolled_back_at=clock_timestamp() where id=v_rollout.id returning * into v_rollout;
    update public.playbook_rollouts set state='active',version=version+1,updated_at=clock_timestamp(),updated_by=p_actor,activated_at=clock_timestamp(),paused_at=null,rolled_back_at=null where id=v_target_rollout.id returning * into v_target_rollout;
    insert into public.playbook_rollout_audit(org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,action,actor_id,rollout_version,from_state,to_state,target_playbook_id,idempotency_key) values(p_org,v_target_rollout.id,v_target.id,v_target.revision,v_target_rollout.evaluation_id,v_target_rollout.policy_digest,'rollback',p_actor,v_target_rollout.version,v_target_from_state,'active',v_target.id,v_key||':target');
    insert into public.playbook_rollout_audit(org_id,rollout_id,playbook_id,playbook_revision,evaluation_id,policy_digest,action,actor_id,rollout_version,from_state,to_state,target_playbook_id,idempotency_key) values(p_org,v_rollout.id,p_playbook_id,v_playbook.revision,v_rollout.evaluation_id,v_digest,'rollback',p_actor,v_rollout.version,v_from_state,'rolled_back',v_target.id,v_key) returning id into v_audit_id;
    -- Keep the receipt on the source rollout; activeVersion points at the
    -- explicitly reactivated target revision.
  end if;
  select jsonb_build_object('playbookId',r.playbook_id::text,'revision',r.playbook_revision,'rolloutId',r.id::text) into v_active from public.playbook_rollouts r where r.org_id=p_org and r.playbook_code=v_playbook.code and r.state='active' limit 1;
  v_response:=jsonb_build_object('id',v_audit_id::text,'playbookId',p_playbook_id::text,'action',v_action,'rollout',jsonb_build_object('id',v_rollout.id::text,'playbookId',v_rollout.playbook_id::text,'playbookRevision',v_rollout.playbook_revision,'version',v_rollout.version,'state',v_rollout.state,'evaluationId',v_rollout.evaluation_id::text,'policyDigest',v_rollout.policy_digest,'updatedAt',v_rollout.updated_at,'updatedBy',v_rollout.updated_by),'activeVersion',v_active,'createdAt',clock_timestamp());
  perform public.ambassadors_save_mutation(p_org,'playbook_rollout',v_key,v_request,v_response);
  return v_response;
end
$$;

create or replace function public.ambassadors_playbook_version_page(
  p_org text,p_actor text,p_playbook uuid,p_limit integer,
  p_after_at timestamptz default null,p_after_id uuid default null
)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
declare
  v_playbook public.playbooks%rowtype; v_rollout public.playbook_rollouts%rowtype; v_eval public.playbook_evaluations%rowtype;
  v_as_of timestamptz:=statement_timestamp(); v_audit jsonb; v_audit_total integer; v_expected_digest text;
  v_audit_next_at timestamptz; v_audit_next_id uuid; v_active jsonb; v_item jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception using message='UNAUTHORIZED'; end if;
  if p_limit is null or p_limit<1 or p_limit>50 then raise exception using message='INVALID_INPUT'; end if;
  if (p_after_at is null) <> (p_after_id is null) then raise exception using message='INVALID_INPUT'; end if;
  select * into v_playbook from public.playbooks where org_id=p_org and id=p_playbook;
  if not found then raise exception using message='NOT_FOUND'; end if;
  v_expected_digest:=public.ambassadors_playbook_policy_digest(v_playbook.code,v_playbook.conditions,v_playbook.action_spec,v_playbook.requires_customer_consent,v_playbook.revision);
  select * into v_rollout from public.playbook_rollouts where org_id=p_org and playbook_id=v_playbook.id;
  if v_rollout.id is not null then
    if v_rollout.playbook_code is distinct from v_playbook.code
      or v_rollout.playbook_revision is distinct from v_playbook.revision
      or v_rollout.policy_digest is distinct from v_expected_digest then
      raise exception using message='APPROVAL_REQUIRED', detail='The rollout identity is not bound to the requested playbook revision.';
    end if;
    select * into v_eval from public.playbook_evaluations
      where id=v_rollout.evaluation_id and org_id=p_org
        and playbook_id=v_playbook.id and playbook_revision=v_playbook.revision
        and policy_digest=v_rollout.policy_digest;
    if not found then
      raise exception using message='APPROVAL_REQUIRED', detail='The rollout evaluation is not bound to the requested playbook revision.';
    end if;
  end if;
  select jsonb_build_object('playbookId',ar.playbook_id::text,'revision',ar.playbook_revision,'rolloutId',ar.id::text)
    into v_active
    from public.playbook_rollouts ar
    join public.playbooks ap on ap.org_id=ar.org_id and ap.id=ar.playbook_id
      and ap.status='approved' and ap.enabled and ap.code=ar.playbook_code and ap.revision=ar.playbook_revision
      and public.ambassadors_playbook_policy_digest(ap.code,ap.conditions,ap.action_spec,ap.requires_customer_consent,ap.revision)=ar.policy_digest
    join public.playbook_evaluations ae on ae.id=ar.evaluation_id and ae.org_id=ar.org_id
      and ae.playbook_id=ap.id and ae.playbook_revision=ap.revision and ae.status='passed' and ae.policy_digest=ar.policy_digest
    where ar.org_id=p_org and ar.playbook_code=v_playbook.code and ar.state='active'
    limit 1;
  select count(*)::integer into v_audit_total
    from public.playbook_rollout_audit a
    where a.org_id=p_org and a.rollout_id=v_rollout.id
      and a.playbook_id=v_rollout.playbook_id
      and a.playbook_revision=v_rollout.playbook_revision
      and a.evaluation_id=v_rollout.evaluation_id
      and a.policy_digest=v_rollout.policy_digest;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',a.id::text,'action',a.action,'actorId',a.actor_id,'rolloutVersion',a.rollout_version,
      'fromState',a.from_state,'toState',a.to_state,'targetPlaybookId',a.target_playbook_id::text,
      'createdAt',a.created_at
    ) order by a.created_at desc,a.id desc),'[]'::jsonb)
    into v_audit
    from (
      select a.* from public.playbook_rollout_audit a
      where a.org_id=p_org and a.rollout_id=v_rollout.id
        and a.playbook_id=v_rollout.playbook_id
        and a.playbook_revision=v_rollout.playbook_revision
        and a.evaluation_id=v_rollout.evaluation_id
        and a.policy_digest=v_rollout.policy_digest
        and (p_after_at is null or (a.created_at,a.id)<(p_after_at,p_after_id))
      order by a.created_at desc,a.id desc
      limit p_limit+1
    ) a;
  if jsonb_array_length(v_audit)>p_limit then
    v_audit_next_at:=((v_audit->(p_limit-1))->>'createdAt')::timestamptz;
    v_audit_next_id:=((v_audit->(p_limit-1))->>'id')::uuid;
    v_audit:=v_audit-(jsonb_array_length(v_audit)-1);
  end if;
  v_item:=jsonb_build_object(
    'asOf',v_as_of,
    'playbook',jsonb_build_object(
      'id',v_playbook.id::text,'code',v_playbook.code,'status',v_playbook.status,
      'description',v_playbook.description,
      'constraints',jsonb_build_object(
        'maxOrderValueCents',case when v_playbook.conditions->>'max_order_value_cents' ~ '^[0-9]{1,9}$' then (v_playbook.conditions->>'max_order_value_cents')::integer else 0 end,
        'storeStockGte',case when v_playbook.conditions->>'store_stock_gte' ~ '^[0-9]{1,9}$' then (v_playbook.conditions->>'store_stock_gte')::integer else 0 end,
        'customerConsentRequired',v_playbook.requires_customer_consent
      ),
      'approvedBy',v_playbook.approved_by,
      'sourceCaseId',coalesce(v_playbook.source_case_id::text,''),
      'enabled',v_playbook.enabled
    ),
    'revision',v_playbook.revision,
    'policyDigest',coalesce(v_eval.policy_digest,public.ambassadors_playbook_policy_digest(v_playbook.code,v_playbook.conditions,v_playbook.action_spec,v_playbook.requires_customer_consent,v_playbook.revision)),
    'evaluation',case when v_eval.id is null then null else jsonb_build_object(
      'id',v_eval.id::text,'policyDigest',v_eval.policy_digest,'vectorSet',v_eval.vector_set,
      'status',v_eval.status,'vectors',v_eval.vectors,'evaluatedBy',v_eval.evaluated_by,'createdAt',v_eval.created_at
    ) end,
    'rollout',case when v_rollout.id is null then null else jsonb_build_object(
      'id',v_rollout.id::text,'playbookId',v_rollout.playbook_id::text,
      'playbookRevision',v_rollout.playbook_revision,'version',v_rollout.version,
      'state',v_rollout.state,'evaluationId',v_rollout.evaluation_id::text,
      'policyDigest',v_rollout.policy_digest,'updatedAt',v_rollout.updated_at,'updatedBy',v_rollout.updated_by
    ) end,
    'activeVersion',v_active,
    'audit',jsonb_build_object(
      'items',v_audit,'total',v_audit_total,
      'nextCursor',case when v_audit_next_id is null then null else jsonb_build_object('createdAt',v_audit_next_at,'id',v_audit_next_id::text) end,
      'limit',p_limit
    )
  );
  return v_item;
end
$$;

create or replace function public.ambassadors_playbook_rollback_targets_page(
  p_org text,p_actor text,p_playbook uuid,p_limit integer,
  p_after_revision integer default null,p_after_id uuid default null
)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public,pg_temp as $$
declare
  v_playbook public.playbooks%rowtype; v_as_of timestamptz:=statement_timestamp();
  v_items jsonb; v_total integer; v_next_revision integer; v_next_id uuid;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception using message='UNAUTHORIZED'; end if;
  if p_limit is null or p_limit<1 or p_limit>50 then raise exception using message='INVALID_INPUT'; end if;
  if (p_after_revision is null) <> (p_after_id is null) then raise exception using message='INVALID_INPUT'; end if;
  select * into v_playbook from public.playbooks where org_id=p_org and id=p_playbook;
  if not found then raise exception using message='NOT_FOUND'; end if;
  with eligible as (
    select target.id
    from public.playbooks target
    join public.playbook_rollouts tr on tr.org_id=target.org_id and tr.playbook_id=target.id
      and tr.playbook_code=target.code and tr.playbook_revision=target.revision
    join public.playbook_evaluations te on te.org_id=target.org_id and te.id=tr.evaluation_id
      and te.playbook_id=target.id and te.playbook_revision=target.revision
      and te.status='passed' and te.policy_digest=tr.policy_digest
    where target.org_id=p_org and target.code=v_playbook.code and target.revision<v_playbook.revision
      and target.status='approved'
      and tr.state in ('paused','rolled_back')
      and public.ambassadors_playbook_policy_digest(target.code,target.conditions,target.action_spec,target.requires_customer_consent,target.revision)=tr.policy_digest
      and exists(
        select 1 from public.playbook_rollout_audit a
        where a.org_id=p_org and a.rollout_id=tr.id
          and a.playbook_id=target.id and a.playbook_revision=target.revision
          and a.evaluation_id=tr.evaluation_id and a.policy_digest=tr.policy_digest
          and a.action='activate' and a.to_state='active' and a.target_playbook_id is null
          and a.rollout_version<tr.version
      )
  )
  select count(*)::integer into v_total from eligible;
  with eligible as (
    select target.id,target.revision,tr.version as rollout_version,tr.policy_digest
    from public.playbooks target
    join public.playbook_rollouts tr on tr.org_id=target.org_id and tr.playbook_id=target.id
      and tr.playbook_code=target.code and tr.playbook_revision=target.revision
    join public.playbook_evaluations te on te.org_id=target.org_id and te.id=tr.evaluation_id
      and te.playbook_id=target.id and te.playbook_revision=target.revision
      and te.status='passed' and te.policy_digest=tr.policy_digest
    where target.org_id=p_org and target.code=v_playbook.code and target.revision<v_playbook.revision
      and target.status='approved'
      and tr.state in ('paused','rolled_back')
      and public.ambassadors_playbook_policy_digest(target.code,target.conditions,target.action_spec,target.requires_customer_consent,target.revision)=tr.policy_digest
      and exists(
        select 1 from public.playbook_rollout_audit a
        where a.org_id=p_org and a.rollout_id=tr.id
          and a.playbook_id=target.id and a.playbook_revision=target.revision
          and a.evaluation_id=tr.evaluation_id and a.policy_digest=tr.policy_digest
          and a.action='activate' and a.to_state='active' and a.target_playbook_id is null
          and a.rollout_version<tr.version
      )
      and (p_after_revision is null or (target.revision,target.id)<(p_after_revision,p_after_id))
    order by target.revision desc,target.id desc
    limit p_limit+1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'playbookId',eligible.id::text,'revision',eligible.revision,
      'rolloutVersion',eligible.rollout_version,'policyDigest',eligible.policy_digest
    ) order by eligible.revision desc,eligible.id desc),'[]'::jsonb)
    into v_items from eligible;
  if jsonb_array_length(v_items)>p_limit then
    v_next_revision:=((v_items->(p_limit-1))->>'revision')::integer;
    v_next_id:=((v_items->(p_limit-1))->>'playbookId')::uuid;
    v_items:=v_items-(jsonb_array_length(v_items)-1);
  end if;
  return jsonb_build_object(
    'asOf',v_as_of,'playbookId',v_playbook.id::text,
    'targets',jsonb_build_object(
      'items',v_items,'total',v_total,
      'nextCursor',case when v_next_id is null then null else jsonb_build_object('revision',v_next_revision,'id',v_next_id::text) end,
      'limit',p_limit
    )
  );
end
$$;
revoke all on function public.ambassadors_playbook_append_only() from public;
revoke all on function public.ambassadors_playbook_immutable_after_approval() from public;
revoke all on function public.ambassadors_playbook_policy_digest(text,jsonb,jsonb,boolean,integer) from public;
revoke all on function public.ambassadors_playbook_evaluation_vectors(jsonb,text) from public;
revoke all on function public.ambassadors_stage_approved_playbook() from public;
revoke all on function public.ambassadors_playbook_rollout(text,text,uuid,jsonb) from public;
revoke all on function public.ambassadors_playbook_version_page(text,text,uuid,integer,timestamptz,uuid) from public;
revoke all on function public.ambassadors_playbook_rollback_targets_page(text,text,uuid,integer,integer,uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname='anon') then
    execute 'revoke all on function public.ambassadors_playbook_append_only() from anon';
    execute 'revoke all on function public.ambassadors_playbook_immutable_after_approval() from anon';
    execute 'revoke all on function public.ambassadors_playbook_policy_digest(text,jsonb,jsonb,boolean,integer) from anon';
    execute 'revoke all on function public.ambassadors_playbook_evaluation_vectors(jsonb,text) from anon';
    execute 'revoke all on function public.ambassadors_stage_approved_playbook() from anon';
    execute 'revoke all on function public.ambassadors_playbook_rollout(text,text,uuid,jsonb) from anon';
    execute 'revoke all on function public.ambassadors_playbook_version_page(text,text,uuid,integer,timestamptz,uuid) from anon';
    execute 'revoke all on function public.ambassadors_playbook_rollback_targets_page(text,text,uuid,integer,integer,uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname='authenticated') then
    execute 'revoke all on function public.ambassadors_playbook_append_only() from authenticated';
    execute 'revoke all on function public.ambassadors_playbook_immutable_after_approval() from authenticated';
    execute 'revoke all on function public.ambassadors_playbook_policy_digest(text,jsonb,jsonb,boolean,integer) from authenticated';
    execute 'revoke all on function public.ambassadors_playbook_evaluation_vectors(jsonb,text) from authenticated';
    execute 'revoke all on function public.ambassadors_stage_approved_playbook() from authenticated';
    execute 'revoke all on function public.ambassadors_playbook_rollout(text,text,uuid,jsonb) from authenticated';
    execute 'revoke all on function public.ambassadors_playbook_version_page(text,text,uuid,integer,timestamptz,uuid) from authenticated';
    execute 'revoke all on function public.ambassadors_playbook_rollback_targets_page(text,text,uuid,integer,integer,uuid) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname='service_role') then
    grant execute on function public.ambassadors_playbook_append_only() to service_role;
    grant execute on function public.ambassadors_playbook_immutable_after_approval() to service_role;
    grant execute on function public.ambassadors_playbook_policy_digest(text,jsonb,jsonb,boolean,integer) to service_role;
    grant execute on function public.ambassadors_playbook_evaluation_vectors(jsonb,text) to service_role;
    grant execute on function public.ambassadors_stage_approved_playbook() to service_role;
    grant execute on function public.ambassadors_playbook_rollout(text,text,uuid,jsonb) to service_role;
    grant execute on function public.ambassadors_playbook_version_page(text,text,uuid,integer,timestamptz,uuid) to service_role;
    grant execute on function public.ambassadors_playbook_rollback_targets_page(text,text,uuid,integer,integer,uuid) to service_role;
  end if;
end
$$;

-- Active procedure evidence uses the same evaluated rollout boundary.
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
  from public.playbooks p where p.org_id=p_org and p.status='approved' and p.enabled and p.approved_by is not null and exists(select 1 from public.playbook_rollouts pr
    join public.playbook_evaluations pe on pe.id=pr.evaluation_id and pe.org_id=pr.org_id
      and pe.playbook_id=p.id and pe.playbook_revision=p.revision and pe.status='passed' and pe.policy_digest=pr.policy_digest
    where pr.org_id=p.org_id and pr.playbook_id=p.id and pr.playbook_code=p.code
      and pr.playbook_revision=p.revision and pr.state='active'
      and pr.policy_digest=public.ambassadors_playbook_policy_digest(p.code,p.conditions,p.action_spec,p.requires_customer_consent,p.revision))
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

create or replace function ambassadors_local_relationship_knowledge.canonical_sources(p_org text,p_customer text) returns setof jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 with facts as (
  select 'product'::text kind,p.id, to_jsonb(p)-'created_at' content,p.name label,'business'::text scope,null::text customer_id,p.created_at recorded_at,'canonical_record'::text trust
   from public.products p where p.org_id=p_org
  union all
  select 'approved_playbook',p.id::text,to_jsonb(p)-'created_at',p.code,'business',null,p.approved_at,'approved_procedure'
   from public.playbooks p where p.org_id=p_org and p.status='approved' and p.enabled and p.approved_by is not null and exists(select 1 from public.playbook_rollouts pr
    join public.playbook_evaluations pe on pe.id=pr.evaluation_id and pe.org_id=pr.org_id
      and pe.playbook_id=p.id and pe.playbook_revision=p.revision and pe.status='passed' and pe.policy_digest=pr.policy_digest
    where pr.org_id=p.org_id and pr.playbook_id=p.id and pr.playbook_code=p.code
      and pr.playbook_revision=p.revision and pr.state='active'
      and pr.policy_digest=public.ambassadors_playbook_policy_digest(p.code,p.conditions,p.action_spec,p.requires_customer_consent,p.revision))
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

notify pgrst,'reload schema';
