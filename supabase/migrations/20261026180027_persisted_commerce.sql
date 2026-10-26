-- Durable purchase consent, commerce mutations, and shared server-side RPC helpers.
-- The demo service role is the only application role allowed to execute these functions.

create table if not exists public.demo_consents (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_id text not null references public.customers(id),
  product_id text not null references public.products(id),
  token_hash text not null unique,
  max_price_cents integer not null check (max_price_cents > 0),
  expires_at timestamptz not null,
  used_run_id uuid references public.agent_runs(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_demo_consents_scope
  on public.demo_consents(org_id, customer_id, product_id, expires_at desc);

alter table public.orders
  add column if not exists consent_id uuid references public.demo_consents(id);

create table if not exists public.action_receipts (
  id uuid primary key,
  org_id text not null references public.organizations(id),
  run_id uuid not null references public.agent_runs(id),
  order_id uuid not null references public.orders(id),
  kind text not null check (kind in ('simulated_order', 'simulated_store_fulfillment')),
  dto jsonb not null,
  created_at timestamptz not null default now(),
  unique (org_id, run_id),
  unique (org_id, order_id)
);

create table if not exists public.mutation_receipts (
  org_id text not null references public.organizations(id),
  action text not null,
  idempotency_key text not null,
  request_fingerprint text not null,
  response_json jsonb not null,
  created_at timestamptz not null default now(),
  primary key (org_id, action, idempotency_key)
);

create unique index if not exists idx_human_cases_one_failure_per_run
  on public.human_cases(org_id, run_id, failure_code);

create or replace function public.ambassadors_reject_event_mutation()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  raise exception using message = 'CONFLICT', detail = 'Agent events are append-only.';
end;
$$;

drop trigger if exists ambassadors_agent_events_append_only on public.agent_events;
create trigger ambassadors_agent_events_append_only
  before update or delete on public.agent_events
  for each row execute function public.ambassadors_reject_event_mutation();

comment on table public.demo_consents is
  'Single-use, scoped simulated-purchase approvals. The presented token is stored only as a SHA-256 hash here.';
comment on table public.action_receipts is
  'Persisted ActionReceipt DTOs for completed simulated orders and store fulfillments.';
comment on table public.mutation_receipts is
  'Tenant- and action-scoped idempotency outcomes. Access is service-role only; consent replay DTOs include the issued token.';

create or replace function public.ambassadors_mutation_replay(
  p_org text,
  p_action text,
  p_key text,
  p_request jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_fingerprint text;
  v_existing_fingerprint text;
  v_response jsonb;
begin
  if coalesce(trim(p_org), '') = '' or coalesce(trim(p_action), '') = ''
     or coalesce(trim(p_key), '') = '' or p_request is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A tenant, action, idempotency key, and request are required.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_org || ':' || p_action || ':' || p_key, 0));
  v_fingerprint := encode(digest(p_request::text, 'sha256'), 'hex');
  select mr.request_fingerprint, mr.response_json
    into v_existing_fingerprint, v_response
    from public.mutation_receipts mr
   where mr.org_id = p_org and mr.action = p_action and mr.idempotency_key = p_key;

  if found then
    if v_existing_fingerprint <> v_fingerprint then
      raise exception using message = 'CONFLICT', detail = 'The idempotency key was already used for a different request.';
    end if;
    return v_response;
  end if;
  return null;
end;
$$;

create or replace function public.ambassadors_save_mutation(
  p_org text,
  p_action text,
  p_key text,
  p_request jsonb,
  p_response jsonb
) returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_fingerprint text;
  v_existing_fingerprint text;
  v_existing_response jsonb;
begin
  if coalesce(trim(p_org), '') = '' or coalesce(trim(p_action), '') = ''
     or coalesce(trim(p_key), '') = '' or p_request is null or p_response is null then
    raise exception using message = 'INVALID_INPUT', detail = 'A tenant, action, idempotency key, request, and response are required.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_org || ':' || p_action || ':' || p_key, 0));
  v_fingerprint := encode(digest(p_request::text, 'sha256'), 'hex');
  select mr.request_fingerprint, mr.response_json
    into v_existing_fingerprint, v_existing_response
    from public.mutation_receipts mr
   where mr.org_id = p_org and mr.action = p_action and mr.idempotency_key = p_key;
  if found then
    if v_existing_fingerprint <> v_fingerprint then
      raise exception using message = 'CONFLICT', detail = 'The idempotency key was already used for a different request.';
    end if;
    if v_existing_response <> p_response then
      raise exception using message = 'CONFLICT', detail = 'The idempotency result does not match the stored response.';
    end if;
    return;
  end if;

  insert into public.mutation_receipts(org_id, action, idempotency_key, request_fingerprint, response_json)
  values (p_org, p_action, p_key, v_fingerprint, p_response);
end;
$$;

create or replace function public.ambassadors_emit_event(
  p_org text,
  p_run uuid,
  p_event_type text,
  p_actor_type text,
  p_status text,
  p_tool_name text,
  p_case uuid,
  p_duration_ms integer,
  p_summary text,
  p_redacted_data jsonb default '{}'::jsonb
) returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_event_id uuid := gen_random_uuid();
begin
  if coalesce(trim(p_org), '') = '' then
    raise exception using message = 'INVALID_INPUT', detail = 'An organization is required for an event.';
  end if;
  if p_run is not null and not exists (
    select 1 from public.agent_runs r where r.id = p_run and r.org_id = p_org
  ) then
    raise exception using message = 'NOT_FOUND', detail = 'Run not found in this organization.';
  end if;
  if p_case is not null and not exists (
    select 1 from public.human_cases c where c.id = p_case and c.org_id = p_org
  ) then
    raise exception using message = 'NOT_FOUND', detail = 'Case not found in this organization.';
  end if;
  if p_run is not null and p_case is not null and not exists (
    select 1 from public.human_cases c where c.id = p_case and c.org_id = p_org and c.run_id = p_run
  ) then
    raise exception using message = 'CONFLICT', detail = 'The event case does not belong to the event run.';
  end if;
  insert into public.agent_events(
    id, org_id, run_id, event_type, actor_type, status, tool_name,
    case_id, duration_ms, summary, redacted_data, created_at
  ) values (
    v_event_id, p_org, p_run, p_event_type, p_actor_type, p_status, p_tool_name,
    p_case, p_duration_ms, coalesce(p_summary, ''), coalesce(p_redacted_data, '{}'::jsonb), clock_timestamp()
  );
  return v_event_id;
end;
$$;

create or replace function public.ambassadors_create_action_receipt(
  p_org text,
  p_run uuid,
  p_order uuid,
  p_kind text,
  p_total_cents integer,
  p_status text,
  p_product text
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_receipt_id uuid := gen_random_uuid();
  v_completed_at timestamptz := clock_timestamp();
  v_dto jsonb;
begin
  if p_kind not in ('simulated_order', 'simulated_store_fulfillment') or p_status <> 'completed'
     or p_total_cents <= 0 or coalesce(trim(p_product), '') = '' then
    raise exception using message = 'INVALID_INPUT', detail = 'A completed simulated order receipt requires a valid kind, amount, and product.';
  end if;
  if not exists (
    select 1 from public.agent_runs r
    join public.orders o on o.run_id = r.id and o.org_id = r.org_id and o.customer_id = r.customer_id
     where r.id = p_run and r.org_id = p_org and o.id = p_order
       and o.status = 'simulated_completed' and o.total_cents = p_total_cents
       and o.product_id = p_product
       and ((p_kind = 'simulated_order' and o.fulfillment_location = 'ONLINE')
         or (p_kind = 'simulated_store_fulfillment' and o.fulfillment_location = 'SF-STORE'))
  ) then
    raise exception using message = 'CONFLICT', detail = 'The completed order is not bound to this tenant, run, and fulfillment kind.';
  end if;

  v_dto := jsonb_build_object(
    'id', v_receipt_id::text,
    'runId', p_run::text,
    'kind', p_kind,
    'completedAt', v_completed_at,
    'simulated', true,
    'totalCents', p_total_cents,
    'status', p_status,
    'productId', p_product
  );
  insert into public.action_receipts(id, org_id, run_id, order_id, kind, dto, created_at)
  values (v_receipt_id, p_org, p_run, p_order, p_kind, v_dto, v_completed_at);
  update public.agent_runs set receipt_id = v_receipt_id, updated_at = v_completed_at
   where id = p_run and org_id = p_org;
  return v_dto;
end;
$$;

create or replace function public.ambassadors_run_dto(
  p_org text,
  p_run_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_run public.agent_runs%rowtype;
  v_events jsonb;
  v_dto jsonb;
begin
  select r.* into v_run from public.agent_runs r where r.id = p_run_id and r.org_id = p_org;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Run not found.';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', e.id::text,
      'runId', e.run_id::text,
      'type', case when e.event_type in ('requested','tool_called','tool_failed','human_case_created','human_resolved','playbook_proposed','playbook_approved','completed','failed') then e.event_type else 'tool_called' end,
      'actor', e.actor_type,
      'timestamp', e.created_at,
      'summary', e.summary,
      'metadata', coalesce(e.redacted_data, '{}'::jsonb)
        || case when e.tool_name is not null then jsonb_build_object('toolName', e.tool_name) else '{}'::jsonb end
        || case when e.event_type not in ('requested','tool_called','tool_failed','human_case_created','human_resolved','playbook_proposed','playbook_approved','completed','failed')
          then jsonb_build_object('sourceEventType', e.event_type) else '{}'::jsonb end
    ) order by e.created_at, e.id
  ), '[]'::jsonb) into v_events
    from public.agent_events e
   where e.org_id = p_org and e.run_id = p_run_id;

  v_dto := jsonb_build_object(
    'id', v_run.id::text,
    'customerId', v_run.customer_id,
    'state', v_run.state,
    'task', v_run.task,
    'events', v_events
  );
  if v_run.receipt_id is not null then
    v_dto := v_dto || jsonb_build_object('receiptId', v_run.receipt_id::text);
  end if;
  return v_dto;
end;
$$;

create or replace function public.ambassadors_case_dto(
  p_org text,
  p_case_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_case public.human_cases%rowtype;
begin
  select c.* into v_case from public.human_cases c where c.id = p_case_id and c.org_id = p_org;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Case not found.';
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'id', v_case.id::text,
    'runId', v_case.run_id::text,
    'customerId', v_case.customer_id,
    'failureCode', v_case.failure_code,
    'state', v_case.state,
    'productId', v_case.product_id,
    'summary', v_case.summary,
    'locationSuggestion', v_case.location_suggestion,
    'operatorMinutes', v_case.operator_minutes,
    'resolution', v_case.resolution,
    'evidence', v_case.evidence
  ));
end;
$$;

create or replace function public.ambassadors_playbook_dto(
  p_org text,
  p_playbook_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_playbook public.playbooks%rowtype;
begin
  select p.* into v_playbook from public.playbooks p where p.id = p_playbook_id and p.org_id = p_org;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Playbook not found.';
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'id', v_playbook.id::text,
    'code', v_playbook.code,
    'status', v_playbook.status,
    'description', v_playbook.description,
    'constraints', jsonb_build_object(
      'maxOrderValueCents', coalesce(v_playbook.conditions->'max_order_value_cents', '0'::jsonb),
      'storeStockGte', coalesce(v_playbook.conditions->'store_stock_gte', '1'::jsonb),
      'customerConsentRequired', v_playbook.requires_customer_consent
    ),
    'approvedBy', v_playbook.approved_by,
    'sourceCaseId', v_playbook.source_case_id::text,
    'enabled', v_playbook.enabled
  ));
end;
$$;

create or replace function public.ambassadors_complete_pending_order(
  p_org text,
  p_case_id uuid,
  p_location text,
  p_operator_minutes integer,
  p_resolution text,
  p_evidence text
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_case public.human_cases%rowtype;
  v_order public.orders%rowtype;
  v_consent public.demo_consents%rowtype;
  v_customer public.customers%rowtype;
  v_product public.products%rowtype;
  v_store_qty integer;
  v_receipt jsonb;
begin
  if p_location <> 'SF-STORE' or p_operator_minutes is null or p_operator_minutes < 0
     or coalesce(trim(p_resolution), '') = '' then
    raise exception using message = 'INVALID_INPUT', detail = 'A supported store, duration, and resolution are required.';
  end if;

  select c.* into v_case from public.human_cases c
   where c.id = p_case_id and c.org_id = p_org for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Case not found.';
  end if;
  if v_case.state <> 'pending' then
    raise exception using message = 'CONFLICT', detail = 'Case is not pending resolution.';
  end if;

  select o.* into v_order from public.orders o
   where o.org_id = p_org and o.run_id = v_case.run_id for update;
  if not found or v_order.status not in ('needs_human', 'pending') then
    raise exception using message = 'CONFLICT', detail = 'The case does not have a pending simulated order.';
  end if;
  if v_case.customer_id <> v_order.customer_id or v_case.product_id <> v_order.product_id then
    raise exception using message = 'CONFLICT', detail = 'The case does not match the linked order.';
  end if;
  if v_order.consent_id is null then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The pending order has no bound purchase consent.';
  end if;

  select c.* into v_consent from public.demo_consents c
   where c.id = v_order.consent_id and c.org_id = p_org for update;
  if not found or v_consent.used_run_id <> v_order.run_id
     or v_consent.customer_id <> v_order.customer_id or v_consent.product_id <> v_order.product_id
     or v_consent.expires_at <= clock_timestamp() then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The purchase consent is expired or does not cover this order.';
  end if;

  select c.* into v_customer from public.customers c
   where c.id = v_order.customer_id and c.org_id = p_org for share;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Customer not found.';
  end if;
  if not v_customer.consented then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The customer has not enabled demo purchase consent.';
  end if;
  select p.* into v_product from public.products p
   where p.id = v_order.product_id and p.org_id = p_org for share;
  if not found or v_product.price_cents <> v_order.unit_price_cents
     or v_order.total_cents > v_consent.max_price_cents
     or v_order.total_cents > v_customer.budget_cents
     or v_order.total_cents > 10000 then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The current server price is outside the confirmed amount or standing policy limit.';
  end if;

  select i.qty into v_store_qty from public.inventory i
   where i.org_id = p_org and i.product_id = v_order.product_id and i.location_id = p_location
   for update;
  if not found or v_store_qty < v_order.quantity then
    raise exception using message = 'INSUFFICIENT_STOCK', detail = 'The selected store no longer has enough stock.';
  end if;

  update public.inventory i set qty = i.qty - v_order.quantity
   where i.org_id = p_org and i.product_id = v_order.product_id and i.location_id = p_location;
  update public.orders o set status = 'simulated_completed', fulfillment_location = p_location
   where o.id = v_order.id and o.org_id = p_org;
  v_receipt := public.ambassadors_create_action_receipt(
    p_org, v_order.run_id, v_order.id, 'simulated_store_fulfillment', v_order.total_cents, 'completed', v_order.product_id
  );
  update public.agent_runs r set state = 'completed', updated_at = clock_timestamp()
   where r.id = v_order.run_id and r.org_id = p_org;
  update public.human_cases c set state = 'resolved', operator_minutes = p_operator_minutes,
    resolution = p_resolution, evidence = p_evidence, resolved_at = clock_timestamp()
   where c.id = v_case.id and c.org_id = p_org;
  perform public.ambassadors_emit_event(
    p_org, v_order.run_id, 'completed', 'operator', 'ok', 'fulfill_from_store_simulated',
    v_case.id, null, 'Operator completed the consented simulated store fulfillment.',
    jsonb_build_object('receiptId', v_receipt->>'id', 'location', p_location)
  );
  return v_receipt;
end;
$$;

create or replace function public.ambassadors_consent(
  p_org text,
  p_actor text,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_customer_id text := p_payload->>'customerId';
  v_product_id text := p_payload->>'productId';
  v_key text := p_payload->>'idempotencyKey';
  v_token text;
  v_max_text text := p_payload->>'maxPriceCents';
  v_max_price integer;
  v_customer public.customers%rowtype;
  v_product public.products%rowtype;
  v_expires_at timestamptz;
  v_request jsonb;
  v_response jsonb;
begin
  if p_payload is null or coalesce(trim(v_customer_id), '') = '' or coalesce(trim(v_product_id), '') = ''
     or coalesce(trim(v_key), '') = '' or length(v_key) > 200
     or coalesce(v_max_text, '') !~ '^[1-9][0-9]*$' then
    raise exception using message = 'INVALID_INPUT', detail = 'A scoped customer, product, amount, and idempotency key are required.';
  end if;
  if length(v_max_text) > 10 or v_max_text::numeric > 2147483647 then
    raise exception using message = 'INVALID_INPUT', detail = 'The confirmed amount is outside the supported range.';
  end if;
  v_max_price := v_max_text::integer;
  if p_actor is null or p_actor <> v_customer_id then
    raise exception using message = 'UNAUTHORIZED', detail = 'Only the confirmed customer may issue demo purchase consent.';
  end if;
  v_request := jsonb_build_object(
    'actorId', p_actor,
    'customerId', v_customer_id,
    'productId', v_product_id,
    'maxPriceCents', v_max_price
  );

  v_response := public.ambassadors_mutation_replay(p_org, 'purchase_consent', v_key, v_request);
  if v_response is not null then return v_response; end if;

  select c.* into v_customer from public.customers c
   where c.org_id = p_org and c.id = v_customer_id for share;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Customer not found.';
  end if;
  if not v_customer.consented then
    raise exception using message = 'UNAUTHORIZED', detail = 'The customer has not enabled demo purchase consent.';
  end if;
  select p.* into v_product from public.products p
   where p.org_id = p_org and p.id = v_product_id for share;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'Product not found.';
  end if;
  if v_max_price < v_product.price_cents or v_max_price > v_customer.budget_cents then
    raise exception using message = 'UNAUTHORIZED', detail = 'The confirmed amount must cover the server price and stay within the customer budget.';
  end if;

  v_token := encode(gen_random_bytes(32), 'hex');
  v_expires_at := clock_timestamp() + interval '15 minutes';
  insert into public.demo_consents(org_id, customer_id, product_id, token_hash, max_price_cents, expires_at)
  values (p_org, v_customer_id, v_product_id, encode(digest(v_token, 'sha256'), 'hex'), v_max_price, v_expires_at);
  v_response := jsonb_build_object(
    'authorizationToken', v_token,
    'customerId', v_customer_id,
    'productId', v_product_id,
    'maxPriceCents', v_max_price,
    'expiresAt', v_expires_at,
    'simulated', true
  );
  perform public.ambassadors_save_mutation(p_org, 'purchase_consent', v_key, v_request, v_response);
  return v_response;
end;
$$;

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
  v_total_big := v_product.price_cents::bigint * v_qty::bigint;
  if v_total_big > 2147483647 then
    raise exception using message = 'INVALID_INPUT', detail = 'The requested quantity is outside the supported order amount.';
  end if;
  v_total := v_total_big::integer;
  if v_total > v_customer.budget_cents then
    raise exception using message = 'UNAUTHORIZED', detail = 'The order exceeds the customer budget.';
  end if;

  select c.* into v_consent from public.demo_consents c
   where c.org_id = p_org and c.customer_id = v_customer_id and c.product_id = v_product_id
     and c.token_hash = encode(digest(v_token, 'sha256'), 'hex')
   for update;
  if not found or v_consent.used_run_id is not null or v_consent.expires_at <= clock_timestamp()
     or v_total > v_consent.max_price_cents then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'A valid, unused consent for this customer, product, and total amount is required.';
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
  if v_online_qty >= v_qty then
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
      v_product.price_cents, v_total, null, 'needs_human', v_key, v_consent.id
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
      v_product.price_cents, v_total, v_fulfillment, 'simulated_completed', v_key, v_consent.id
    );
    update public.agent_runs set state = 'completed', updated_at = clock_timestamp()
     where id = v_run_id and org_id = p_org;
    v_receipt := public.ambassadors_create_action_receipt(
      p_org, v_run_id, v_order_id,
      case when v_fulfillment = 'ONLINE' then 'simulated_order' else 'simulated_store_fulfillment' end,
      v_total, 'completed', v_product_id
    );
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

-- Keep the starter tables private from browser roles. The server service role uses the
-- existing bypass-RLS credential, while all direct anonymous/authenticated access is denied.
alter table public.organizations enable row level security;
alter table public.customers enable row level security;
alter table public.products enable row level security;
alter table public.inventory enable row level security;
alter table public.campaigns enable row level security;
alter table public.recommendation_sets enable row level security;
alter table public.agent_runs enable row level security;
alter table public.orders enable row level security;
alter table public.agent_events enable row level security;
alter table public.human_cases enable row level security;
alter table public.human_interventions enable row level security;
alter table public.playbooks enable row level security;
alter table public.agent_messages enable row level security;
alter table public.demo_consents enable row level security;
alter table public.action_receipts enable row level security;
alter table public.mutation_receipts enable row level security;

revoke all on table public.organizations, public.customers, public.products, public.inventory,
  public.campaigns, public.recommendation_sets, public.agent_runs, public.orders,
  public.agent_events, public.human_cases, public.human_interventions, public.playbooks,
  public.agent_messages, public.demo_consents, public.action_receipts, public.mutation_receipts
  from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table public.organizations, public.customers, public.products, public.inventory, public.campaigns, public.recommendation_sets, public.agent_runs, public.orders, public.agent_events, public.human_cases, public.human_interventions, public.playbooks, public.agent_messages, public.demo_consents, public.action_receipts, public.mutation_receipts from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table public.organizations, public.customers, public.products, public.inventory, public.campaigns, public.recommendation_sets, public.agent_runs, public.orders, public.agent_events, public.human_cases, public.human_interventions, public.playbooks, public.agent_messages, public.demo_consents, public.action_receipts, public.mutation_receipts from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant usage on schema public to service_role';
    execute 'grant all on table public.organizations, public.customers, public.products, public.inventory, public.campaigns, public.recommendation_sets, public.agent_runs, public.orders, public.agent_events, public.human_cases, public.human_interventions, public.playbooks, public.agent_messages, public.demo_consents, public.action_receipts, public.mutation_receipts to service_role';
  end if;
end;
$$;

revoke all on function public.ambassadors_mutation_replay(text, text, text, jsonb) from public;
revoke all on function public.ambassadors_reject_event_mutation() from public;
revoke all on function public.ambassadors_save_mutation(text, text, text, jsonb, jsonb) from public;
revoke all on function public.ambassadors_emit_event(text, uuid, text, text, text, text, uuid, integer, text, jsonb) from public;
revoke all on function public.ambassadors_create_action_receipt(text, uuid, uuid, text, integer, text, text) from public;
revoke all on function public.ambassadors_run_dto(text, uuid) from public;
revoke all on function public.ambassadors_case_dto(text, uuid) from public;
revoke all on function public.ambassadors_playbook_dto(text, uuid) from public;
revoke all on function public.ambassadors_complete_pending_order(text, uuid, text, integer, text, text) from public;
revoke all on function public.ambassadors_consent(text, text, jsonb) from public;
revoke all on function public.ambassadors_order(text, text, jsonb, boolean) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.ambassadors_mutation_replay(text, text, text, jsonb), public.ambassadors_reject_event_mutation(), public.ambassadors_save_mutation(text, text, text, jsonb, jsonb), public.ambassadors_emit_event(text, uuid, text, text, text, text, uuid, integer, text, jsonb), public.ambassadors_create_action_receipt(text, uuid, uuid, text, integer, text, text), public.ambassadors_run_dto(text, uuid), public.ambassadors_case_dto(text, uuid), public.ambassadors_playbook_dto(text, uuid), public.ambassadors_complete_pending_order(text, uuid, text, integer, text, text), public.ambassadors_consent(text, text, jsonb), public.ambassadors_order(text, text, jsonb, boolean) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.ambassadors_mutation_replay(text, text, text, jsonb), public.ambassadors_reject_event_mutation(), public.ambassadors_save_mutation(text, text, text, jsonb, jsonb), public.ambassadors_emit_event(text, uuid, text, text, text, text, uuid, integer, text, jsonb), public.ambassadors_create_action_receipt(text, uuid, uuid, text, integer, text, text), public.ambassadors_run_dto(text, uuid), public.ambassadors_case_dto(text, uuid), public.ambassadors_playbook_dto(text, uuid), public.ambassadors_complete_pending_order(text, uuid, text, integer, text, text), public.ambassadors_consent(text, text, jsonb), public.ambassadors_order(text, text, jsonb, boolean) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.ambassadors_mutation_replay(text, text, text, jsonb), public.ambassadors_save_mutation(text, text, text, jsonb, jsonb), public.ambassadors_emit_event(text, uuid, text, text, text, text, uuid, integer, text, jsonb), public.ambassadors_create_action_receipt(text, uuid, uuid, text, integer, text, text), public.ambassadors_run_dto(text, uuid), public.ambassadors_case_dto(text, uuid), public.ambassadors_playbook_dto(text, uuid), public.ambassadors_complete_pending_order(text, uuid, text, integer, text, text), public.ambassadors_consent(text, text, jsonb), public.ambassadors_order(text, text, jsonb, boolean) to service_role';
  end if;
end;
$$;
