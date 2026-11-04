begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028'
    or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then
    raise exception 'Playbook rollout override requires the isolated loopback demo database';
  end if;
end $$;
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
commit;
