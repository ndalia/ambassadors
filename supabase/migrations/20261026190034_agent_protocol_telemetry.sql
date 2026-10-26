-- External transports share the existing commerce transaction and persisted telemetry.
create or replace function public.ambassadors_agent_order(
  p_org text, p_customer text, p_principal text, p_payload jsonb, p_retry boolean default false
) returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_request jsonb := jsonb_build_object('customerId',p_customer,'principal',p_principal,'payload',p_payload,'retry',p_retry);
  v_result jsonb;
  v_run uuid;
  v_key text := p_payload->>'idempotencyKey';
begin
  if p_org is distinct from 'northline' or p_principal is distinct from 'personal_agent_demo'
    or p_customer is distinct from p_payload->>'customerId' then
    raise exception using message='UNAUTHORIZED', detail='The delegated customer scope does not match.';
  end if;
  v_result := public.ambassadors_mutation_replay(p_org,'agent_order',v_key,v_request);
  if v_result is not null then return v_result; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org||':order_attempt:'||v_key,0));
  if exists(select 1 from public.mutation_receipts where org_id=p_org and action='order_attempt' and idempotency_key=v_key) then
    raise exception using message='CONFLICT', detail='This purchase key belongs to a different transport request.';
  end if;
  -- The server adds this marker; neither HTTP nor MCP accepts it from callers.
  -- It keeps first-party and delegated purchase replays from relabeling each other.
  v_result := public.ambassadors_order(p_org,p_customer,p_payload || jsonb_build_object('_serverTransport','personal_agent'),p_retry);
  v_run := (v_result->'run'->>'id')::uuid;
  update public.agent_runs set initiator='personal_agent' where org_id=p_org and id=v_run;
  perform public.ambassadors_emit_event(
    p_org,v_run,'tool_called','personal_agent','ok','create_simulated_order',null,null,
    'A scoped personal agent submitted a separately consented simulated order.',
    jsonb_build_object('principal',p_principal,'customerId',p_customer,'orderId',v_result->>'orderId')
  );
  v_result := v_result || jsonb_build_object('run',public.ambassadors_run_dto(p_org,v_run));
  perform public.ambassadors_save_mutation(p_org,'agent_order',v_key,v_request,v_result);
  return v_result;
end;
$$;

create or replace function public.ambassadors_record_a2a(
  p_org text,p_customer text,p_principal text,p_task text,p_request jsonb,p_response jsonb
) returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_redacted jsonb;
  v_request_key jsonb;
  v_replay jsonb;
  v_id uuid;
begin
  if p_org is distinct from 'northline' or p_principal is distinct from 'personal_agent_demo'
    or not exists(select 1 from public.customers where org_id=p_org and id=p_customer and consented) then
    raise exception using message='UNAUTHORIZED', detail='The external customer delegation is unavailable.';
  end if;
  if coalesce(length(p_task),0) not between 1 and 200
    or p_request->>'intent' is distinct from 'recommend_and_prepare_cart'
    or jsonb_typeof(p_response->'proposals') is distinct from 'array'
    or p_response->>'requiresCustomerApproval' is distinct from 'true'
    or p_response->>'simulated' is distinct from 'true' then
    raise exception using message='INVALID_INPUT', detail='A recommendation task and approval-required proposals are required.';
  end if;
  v_redacted := jsonb_build_object('intent','recommend_and_prepare_cart',
    'budgetCents',p_request->'budgetCents','preferredStyles',p_request->'preferredStyles','taskId',p_task);
  v_request_key := jsonb_build_object('customerId',p_customer,'principal',p_principal,
    'request',v_redacted,'response',p_response);
  v_replay := public.ambassadors_mutation_replay(p_org,'a2a_exchange',p_task,v_request_key);
  if v_replay is not null then return (v_replay->>'id')::uuid; end if;
  insert into public.agent_messages(org_id,customer_id,external_principal,request_kind,request_redacted,response_redacted,status)
  values(p_org,p_customer,p_principal,'a2a_recommend_and_prepare_cart',v_redacted,p_response,'completed') returning id into v_id;
  perform public.ambassadors_emit_event(p_org,null,'a2a_requested','personal_agent','ok',
    'recommend_and_prepare_cart',null,null,'A scoped personal agent requested mock cart recommendations.',
    jsonb_build_object('messageId',v_id,'taskId',p_task));
  perform public.ambassadors_emit_event(p_org,null,'a2a_completed','brand_agent','ok',
    'recommend_and_prepare_cart',null,null,'Mock cart proposals were returned; separate customer purchase approval is required.',
    jsonb_build_object('messageId',v_id,'taskId',p_task,'requiresCustomerApproval',true));
  perform public.ambassadors_save_mutation(p_org,'a2a_exchange',p_task,v_request_key,jsonb_build_object('id',v_id));
  return v_id;
end;
$$;

revoke all on function public.ambassadors_agent_order(text,text,text,jsonb,boolean) from public;
revoke all on function public.ambassadors_record_a2a(text,text,text,text,jsonb,jsonb) from public;
do $$ begin
  if exists(select 1 from pg_roles where rolname='anon') then
    revoke all on function public.ambassadors_agent_order(text,text,text,jsonb,boolean) from anon;
    revoke all on function public.ambassadors_record_a2a(text,text,text,text,jsonb,jsonb) from anon;
  end if;
  if exists(select 1 from pg_roles where rolname='authenticated') then
    revoke all on function public.ambassadors_agent_order(text,text,text,jsonb,boolean) from authenticated;
    revoke all on function public.ambassadors_record_a2a(text,text,text,text,jsonb,jsonb) from authenticated;
  end if;
  if exists(select 1 from pg_roles where rolname='service_role') then
    grant execute on function public.ambassadors_agent_order(text,text,text,jsonb,boolean) to service_role;
    grant execute on function public.ambassadors_record_a2a(text,text,text,text,jsonb,jsonb) to service_role;
  end if;
end $$;
