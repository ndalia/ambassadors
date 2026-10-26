-- Revalidate one-use consent after serialized stock locks so lock waits cannot outlive approval.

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
  if v_consent.expires_at <= clock_timestamp() then
    raise exception using message = 'CONSENT_REQUIRED', detail = 'The purchase consent expired while waiting for store stock.';
  end if;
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
