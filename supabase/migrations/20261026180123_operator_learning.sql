-- Persist the operator completion and independent manager review as one
-- transaction with the commerce receipt/event helpers from the prior migration.

create or replace function public.ambassadors_playbook_policy_allows(
  p_conditions jsonb,
  p_org text,
  p_store text,
  p_total_cents integer,
  p_store_stock integer,
  p_customer_consent boolean
) returns boolean
language sql
immutable
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(p_org = p_conditions->>'org_id', false)
    and coalesce(p_total_cents >= 0, false)
    and coalesce(p_total_cents <= (p_conditions->>'max_order_value_cents')::integer, false)
    and coalesce(p_store_stock >= 0, false)
    and coalesce(p_store_stock >= (p_conditions->>'store_stock_gte')::integer, false)
    and coalesce(
      exists (
        select 1
        from jsonb_array_elements_text(p_conditions->'allowed_stores') as allowed(store_id)
        where allowed.store_id = p_store
      ),
      false
    )
    and (
      coalesce((p_conditions->>'customer_consent_required')::boolean, false) = false
      or coalesce(p_customer_consent, false)
    );
$$;

create or replace function public.ambassadors_resolve(
  p_org text,
  p_actor text,
  p_case_id uuid,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_started_at timestamptz := clock_timestamp();
  v_idempotency_key text;
  v_request jsonb;
  v_replay jsonb;
  v_case public.human_cases%rowtype;
  v_resolution text;
  v_evidence text;
  v_store text;
  v_receipt jsonb;
  v_attempted_tools jsonb;
  v_order_id uuid;
  v_order_total_cents integer;
  v_order_quantity integer;
  v_action_steps jsonb;
  v_intervention_id uuid;
  v_playbook_id uuid;
  v_playbook_revision integer;
  v_elapsed_ms integer;
  v_operator_minutes integer;
  v_response jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then
    raise exception using message = 'UNAUTHORIZED', detail = 'Operator access is not allowed.';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using message = 'INVALID_INPUT', detail = 'A JSON object is required.';
  end if;

  v_idempotency_key := nullif(btrim(p_payload->>'idempotencyKey'), '');
  if v_idempotency_key is null or length(v_idempotency_key) < 8 or length(v_idempotency_key) > 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A valid idempotency key is required.';
  end if;

  v_request := jsonb_build_object('actorId', p_actor, 'caseId', p_case_id, 'payload', p_payload);
  v_replay := public.ambassadors_mutation_replay(p_org, 'case_resolve', v_idempotency_key, v_request);
  if v_replay is not null then
    return v_replay;
  end if;

  if p_payload->>'operatorId' is distinct from p_actor then
    raise exception using message = 'UNAUTHORIZED', detail = 'The operator identity does not match the active principal.';
  end if;
  v_resolution := nullif(btrim(p_payload->>'resolution'), '');
  v_evidence := nullif(btrim(p_payload->>'evidence'), '');
  v_store := p_payload->>'storeId';
  if v_resolution is null or length(v_resolution) < 10 or length(v_resolution) > 2000
    or v_evidence is null or length(v_evidence) < 10 or length(v_evidence) > 2000
    or v_store is distinct from 'SF-STORE' then
    raise exception using message = 'INVALID_INPUT', detail = 'Resolution, evidence, and the allowed store are required.';
  end if;

  select * into v_case
  from public.human_cases
  where org_id = p_org and id = p_case_id
  for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The case was not found.';
  end if;
  if v_case.state <> 'pending' then
    raise exception using message = 'CONFLICT', detail = 'The case is no longer pending.';
  end if;

  select o.total_cents into v_order_total_cents
  from public.orders o
  where o.org_id = p_org and o.run_id = v_case.run_id
    and o.status in ('needs_human', 'pending')
  order by o.created_at desc
  limit 1;
  if not found then
    raise exception using message = 'CONFLICT', detail = 'The case does not have a pending simulated order.';
  end if;
  if v_order_total_cents > 10000 then
    raise exception using message = 'APPROVAL_REQUIRED', detail = 'The existing store fulfillment policy is limited to 10000 cents.';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'toolName', coalesce(e.tool_name, 'unknown'),
        'status', e.status,
        'summary', e.summary
      ) order by e.created_at, e.id
    ),
    '[]'::jsonb
  ) into v_attempted_tools
  from public.agent_events e
  where e.org_id = p_org
    and e.run_id = v_case.run_id
    and (e.event_type in ('tool_called', 'tool_failed') or e.tool_name is not null);

  -- The helper revalidates the linked live consent, current catalog price,
  -- customer budget, and SF-STORE stock before decrementing inventory.
  -- All follow-up writes are in this same transaction and roll back together.
  v_receipt := public.ambassadors_complete_pending_order(
    p_org,
    p_case_id,
    v_store,
    0,
    v_resolution,
    v_evidence
  );

  select o.id, o.total_cents, o.quantity
    into v_order_id, v_order_total_cents, v_order_quantity
  from public.orders o
  where o.org_id = p_org
    and o.run_id = v_case.run_id
    and o.status = 'simulated_completed'
  order by o.created_at desc
  limit 1;
  if v_order_id is null then
    raise exception using message = 'CONFLICT', detail = 'The completed order could not be verified.';
  end if;

  v_action_steps := jsonb_build_object(
    'failureContext', jsonb_build_object(
      'caseId', v_case.id,
      'runId', v_case.run_id,
      'customerId', v_case.customer_id,
      'productId', v_case.product_id,
      'failureCode', v_case.failure_code,
      'summary', v_case.summary
    ),
    'attemptedTools', v_attempted_tools,
    'actionSequence', jsonb_build_array(
      jsonb_build_object('step', 'review_failure_context', 'status', 'confirmed'),
      jsonb_build_object(
        'step', 'validate_bound_consent_budget_price_and_store_stock',
        'status', 'confirmed',
        'policyMaxCents', 10000
      ),
      jsonb_build_object('step', 'fulfill_from_sf_store', 'status', 'completed', 'storeId', v_store)
    ),
    'businessPolicyJustification', jsonb_build_object(
      'policy', 'Northline demo standing policy permits consented store fulfillment from SF-STORE under the order limit.',
      'operatorEvidence', v_evidence
    ),
    'evidence', v_evidence,
    'confirmedOutcome', jsonb_build_object(
      'status', 'simulated_completed',
      'orderId', v_order_id,
      'totalCents', v_order_total_cents,
      'quantity', v_order_quantity,
      'fulfillmentLocation', v_store,
      'receipt', v_receipt
    )
  );

  insert into public.human_interventions (
    org_id, case_id, operator_id, action_type, structured_steps, evidence, duration_minutes
  ) values (
    p_org, p_case_id, p_actor, 'store_fulfillment', v_action_steps, v_evidence, 0
  ) returning id into v_intervention_id;

  perform pg_advisory_xact_lock(hashtextextended(p_org || ':TRANSFER_FROM_STORE_UNDER_LIMIT', 0));
  select coalesce(max(p.revision), 0) + 1 into v_playbook_revision
  from public.playbooks p
  where p.org_id = p_org and p.code = 'TRANSFER_FROM_STORE_UNDER_LIMIT';

  insert into public.playbooks (
    org_id, code, description, source_case_id, status, conditions, action_spec,
    requires_customer_consent, enabled, revision
  ) values (
    p_org,
    'TRANSFER_FROM_STORE_UNDER_LIMIT',
    'Fulfill a consented order from SF-STORE when current stock is available and the order is within the approved limit.',
    p_case_id,
    'proposed',
    jsonb_build_object(
      'max_order_value_cents', 10000,
      'store_stock_gte', 1,
      'allowed_stores', jsonb_build_array('SF-STORE'),
      'org_id', 'northline',
      'customer_consent_required', true
    ),
    jsonb_build_object('type', 'fulfill_from_store_simulated', 'fulfillment_location', 'SF-STORE'),
    true,
    false,
    v_playbook_revision
  ) returning id into v_playbook_id;

  perform public.ambassadors_emit_event(
    p_org, v_case.run_id, 'playbook_proposed', 'operator', 'ok', 'playbook_proposal',
    p_case_id, null, 'A narrow store fulfillment playbook was proposed for manager review.',
    jsonb_build_object('playbookId', v_playbook_id, 'sourceCaseId', p_case_id, 'enabled', false)
  );

  v_elapsed_ms := greatest(
    0,
    least(2147483647, floor(extract(epoch from clock_timestamp() - v_started_at) * 1000)::bigint)
  )::integer;
  v_operator_minutes := ceil(v_elapsed_ms / 60000.0)::integer;

  update public.human_cases
  set operator_minutes = v_operator_minutes
  where org_id = p_org and id = p_case_id;
  update public.human_interventions
  set duration_minutes = v_operator_minutes,
      structured_steps = structured_steps || jsonb_build_object(
        'durationMs', v_elapsed_ms,
        'operatorMinutes', v_operator_minutes,
        'durationKind', 'server_rpc_elapsed_ceil_minute'
      )
  where org_id = p_org and id = v_intervention_id;

  perform public.ambassadors_emit_event(
    p_org, v_case.run_id, 'human_resolved', 'operator', 'ok', 'case_resolve',
    p_case_id, v_elapsed_ms, 'The operator completed consented simulated fulfillment from SF-STORE.',
    jsonb_build_object(
      'caseId', p_case_id,
      'failureCode', v_case.failure_code,
      'storeId', v_store,
      'receiptId', v_receipt->>'id',
      'durationMs', v_elapsed_ms,
      'operatorMinutes', v_operator_minutes,
      'durationKind', 'server_rpc_elapsed_ceil_minute',
      'interventionId', v_intervention_id,
      'playbookId', v_playbook_id
    )
  );

  v_response := public.ambassadors_case_dto(p_org, p_case_id);
  perform public.ambassadors_save_mutation(p_org, 'case_resolve', v_idempotency_key, v_request, v_response);
  return v_response;
end;
$$;

comment on function public.ambassadors_resolve(text, text, uuid, jsonb) is
  'Returns the frozen HumanCase DTO. operatorMinutes is rounded-up elapsed database RPC time and excludes operator UI dwell time.';

create or replace function public.ambassadors_approve(
  p_org text,
  p_actor text,
  p_playbook_id uuid,
  p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_idempotency_key text;
  v_request jsonb;
  v_replay jsonb;
  v_decision text;
  v_notes text;
  v_playbook public.playbooks%rowtype;
  v_run_id uuid;
  v_proposer text;
  v_expected_conditions jsonb;
  v_expected_action jsonb;
  v_positive_allowed boolean;
  v_price_rejected boolean;
  v_stock_rejected boolean;
  v_consent_rejected boolean;
  v_store_rejected boolean;
  v_org_rejected boolean;
  v_negative_evaluations jsonb;
  v_review_evidence jsonb;
  v_response jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then
    raise exception using message = 'UNAUTHORIZED', detail = 'Manager access is not allowed.';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception using message = 'INVALID_INPUT', detail = 'A JSON object is required.';
  end if;

  v_idempotency_key := nullif(btrim(p_payload->>'idempotencyKey'), '');
  if v_idempotency_key is null or length(v_idempotency_key) < 8 or length(v_idempotency_key) > 160 then
    raise exception using message = 'INVALID_INPUT', detail = 'A valid idempotency key is required.';
  end if;

  v_request := jsonb_build_object('actorId', p_actor, 'playbookId', p_playbook_id, 'payload', p_payload);
  v_replay := public.ambassadors_mutation_replay(p_org, 'playbook_approve', v_idempotency_key, v_request);
  if v_replay is not null then
    return v_replay;
  end if;

  if p_payload->>'approverId' is distinct from p_actor then
    raise exception using message = 'UNAUTHORIZED', detail = 'The approver identity does not match the active principal.';
  end if;
  v_decision := p_payload->>'decision';
  v_notes := nullif(btrim(p_payload->>'notes'), '');
  if v_decision is null or v_decision not in ('approve', 'reject')
    or v_notes is null or length(v_notes) < 10 or length(v_notes) > 2000 then
    raise exception using message = 'INVALID_INPUT', detail = 'A valid decision and review notes are required.';
  end if;

  select * into v_playbook
  from public.playbooks
  where org_id = p_org and id = p_playbook_id
  for update;
  if not found then
    raise exception using message = 'NOT_FOUND', detail = 'The playbook was not found.';
  end if;
  if v_playbook.status <> 'proposed' or v_playbook.enabled then
    raise exception using message = 'CONFLICT', detail = 'The playbook has already been reviewed.';
  end if;
  if v_playbook.code <> 'TRANSFER_FROM_STORE_UNDER_LIMIT' or v_playbook.source_case_id is null then
    raise exception using message = 'APPROVAL_REQUIRED', detail = 'Only the narrow store fulfillment proposal can be reviewed here.';
  end if;

  select c.run_id into v_run_id
  from public.human_cases c
  where c.org_id = p_org and c.id = v_playbook.source_case_id and c.state = 'resolved';
  if v_run_id is null then
    raise exception using message = 'APPROVAL_REQUIRED', detail = 'A resolved source case is required.';
  end if;
  select i.operator_id into v_proposer
  from public.human_interventions i
  where i.org_id = p_org and i.case_id = v_playbook.source_case_id
  order by i.created_at
  limit 1;
  if v_proposer is null then
    raise exception using message = 'APPROVAL_REQUIRED', detail = 'A persisted operator proposal is required.';
  end if;
  if v_proposer = p_actor then
    raise exception using message = 'UNAUTHORIZED', detail = 'The proposer cannot approve their own playbook.';
  end if;

  v_expected_conditions := jsonb_build_object(
    'max_order_value_cents', 10000,
    'store_stock_gte', 1,
    'allowed_stores', jsonb_build_array('SF-STORE'),
    'org_id', 'northline',
    'customer_consent_required', true
  );
  v_expected_action := jsonb_build_object(
    'type', 'fulfill_from_store_simulated',
    'fulfillment_location', 'SF-STORE'
  );
  if v_playbook.conditions <> v_expected_conditions
    or v_playbook.action_spec <> v_expected_action
    or not v_playbook.requires_customer_consent then
    raise exception using message = 'APPROVAL_REQUIRED', detail = 'The proposal scope does not match the reviewed policy.';
  end if;

  v_positive_allowed := public.ambassadors_playbook_policy_allows(
    v_playbook.conditions, p_org, 'SF-STORE', 10000, 1, true
  );
  v_price_rejected := not public.ambassadors_playbook_policy_allows(
    v_playbook.conditions, p_org, 'SF-STORE', 10001, 1, true
  );
  v_stock_rejected := not public.ambassadors_playbook_policy_allows(
    v_playbook.conditions, p_org, 'SF-STORE', 10000, 0, true
  );
  v_consent_rejected := not public.ambassadors_playbook_policy_allows(
    v_playbook.conditions, p_org, 'SF-STORE', 10000, 1, false
  );
  v_store_rejected := not public.ambassadors_playbook_policy_allows(
    v_playbook.conditions, p_org, 'OTHER-STORE', 10000, 1, true
  );
  v_org_rejected := not public.ambassadors_playbook_policy_allows(
    v_playbook.conditions, 'other-org', 'SF-STORE', 10000, 1, true
  );
  v_negative_evaluations := jsonb_build_object(
    'abovePriceLimitDenied', v_price_rejected,
    'zeroStoreStockDenied', v_stock_rejected,
    'missingConsentDenied', v_consent_rejected,
    'otherStoreDenied', v_store_rejected,
    'otherOrganizationDenied', v_org_rejected
  );

  if v_decision = 'approve' and (
    not v_positive_allowed
    or not v_price_rejected
    or not v_stock_rejected
    or not v_consent_rejected
    or not v_store_rejected
    or not v_org_rejected
  ) then
    raise exception using message = 'APPROVAL_REQUIRED', detail = 'The playbook did not pass its positive and negative policy evaluations.';
  end if;

  v_review_evidence := jsonb_build_object(
    'decision', v_decision,
    'notes', v_notes,
    'reviewerId', p_actor,
    'sourceCaseId', v_playbook.source_case_id,
    'positiveEvaluation', jsonb_build_object(
      'orgId', p_org,
      'storeId', 'SF-STORE',
      'totalCents', 10000,
      'storeStock', 1,
      'customerConsent', true,
      'allowed', v_positive_allowed
    ),
    'negativeEvaluations', v_negative_evaluations
  );

  if v_decision = 'approve' then
    update public.playbooks
    set status = 'approved', approved_by = p_actor, approved_at = clock_timestamp(), enabled = true
    where org_id = p_org and id = p_playbook_id;
    perform public.ambassadors_emit_event(
      p_org, v_run_id, 'playbook_approved', 'manager', 'ok', 'playbook_approve',
      v_playbook.source_case_id, null, 'The manager approved the evaluated narrow store fulfillment playbook.',
      jsonb_build_object('playbookId', p_playbook_id, 'reviewEvidence', v_review_evidence)
    );
  else
    update public.playbooks
    set status = 'rejected', enabled = false
    where org_id = p_org and id = p_playbook_id;
    perform public.ambassadors_emit_event(
      p_org, v_run_id, 'playbook_reviewed', 'manager', 'rejected', 'playbook_approve',
      v_playbook.source_case_id, null, 'The manager rejected the proposed playbook.',
      jsonb_build_object('playbookId', p_playbook_id, 'reviewEvidence', v_review_evidence)
    );
  end if;

  v_response := public.ambassadors_playbook_dto(p_org, p_playbook_id);
  perform public.ambassadors_save_mutation(p_org, 'playbook_approve', v_idempotency_key, v_request, v_response);
  return v_response;
end;
$$;

revoke all on function public.ambassadors_playbook_policy_allows(jsonb, text, text, integer, integer, boolean) from public;
revoke all on function public.ambassadors_resolve(text, text, uuid, jsonb) from public;
revoke all on function public.ambassadors_approve(text, text, uuid, jsonb) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.ambassadors_playbook_policy_allows(jsonb, text, text, integer, integer, boolean) from anon';
    execute 'revoke all on function public.ambassadors_resolve(text, text, uuid, jsonb) from anon';
    execute 'revoke all on function public.ambassadors_approve(text, text, uuid, jsonb) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.ambassadors_playbook_policy_allows(jsonb, text, text, integer, integer, boolean) from authenticated';
    execute 'revoke all on function public.ambassadors_resolve(text, text, uuid, jsonb) from authenticated';
    execute 'revoke all on function public.ambassadors_approve(text, text, uuid, jsonb) from authenticated';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'service_role is required to install the operator RPCs';
  end if;
  execute 'grant execute on function public.ambassadors_playbook_policy_allows(jsonb, text, text, integer, integer, boolean) to service_role';
  execute 'grant execute on function public.ambassadors_resolve(text, text, uuid, jsonb) to service_role';
  execute 'grant execute on function public.ambassadors_approve(text, text, uuid, jsonb) to service_role';
end;
$$;
