-- PREPARED ONLY, NOT EXECUTED. Requires separate approval to apply renewal SQL.
-- Metadata fixtures have no passwords, sessions or usable bearer preimages.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database()<>'ambassadors_a2a_grant_binding_test' or
    to_regprocedure('public.ambassadors_a2a_renew_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,timestamptz,integer)') is null then
    raise exception 'The exact isolated DB and separately approved renewal RPC are required';
  end if;
end $$;
insert into auth.users(id) values('00000000-0000-4000-8000-000000000991');
insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id)
  values('00000000-0000-4000-8000-000000000991','northline','maya','customer','maya');
insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,expires_at) values
  ('00000000-0000-4000-8000-000000000981','northline','maya','00000000-0000-4000-8000-000000000991',repeat('1',64),clock_timestamp()+interval '2 minutes'),
  ('00000000-0000-4000-8000-000000000982','northline','maya','00000000-0000-4000-8000-000000000991',repeat('2',64),clock_timestamp()+interval '2 minutes');
set local statement_timeout='25s';
set local lock_timeout='3s';
set local role service_role;
do $$
declare
  g uuid := '00000000-0000-4000-8000-000000000981';
  claim jsonb; renewed jsonb; input jsonb; deadline timestamptz;
  snapshot_before jsonb; fingerprint_before text; task_after jsonb; v_case integer; v_fence bigint; profile jsonb; finished jsonb;
begin
  select jsonb_build_object('intent','recommend_and_prepare_cart','budgetCents',budget_cents,
    'preferredStyles',to_jsonb(preferred_styles)) into input from public.customers where id='maya' and org_id='northline';
  claim := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),'sync',input,null,null,null,30);
  snapshot_before := claim->'task';
  select request_fingerprint into fingerprint_before from public.a2a_task_messages where message_id_hash=repeat('d',64);
  deadline := clock_timestamp()+interval '15 seconds';
  renewed := public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',
    0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,deadline,60);
  if renewed->'task' is distinct from snapshot_before or renewed->>'version'<>'0'
    or renewed->>'leaseFence' is distinct from claim->>'leaseFence'
    or renewed->>'leaseToken' is distinct from claim->>'leaseToken'
    or (renewed->>'leaseExpiresAt')::timestamptz>deadline then raise exception 'Renewal changed canonical progress or exceeded deadline'; end if;
  update public.agent_delegations set expires_at=clock_timestamp()+interval '20 seconds' where id=g;
  renewed := public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',
    0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',60);
  if (renewed->>'leaseExpiresAt')::timestamptz>(select expires_at from public.agent_delegations where id=g) then raise exception 'Lease outlives grant'; end if;
  for v_case in 1..4 loop
    begin
      perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',
        case when v_case=1 then 1 else 0 end,
        case when v_case=2 then '00000000-0000-4000-8000-000000000999' else claim->>'leaseToken' end,
        (claim->>'leaseFence')::bigint+case when v_case=3 then 1 else 0 end,
        case when v_case=4 then clock_timestamp()-interval '1 second' else clock_timestamp()+interval '1 minute' end,30);
      raise exception 'Expected stale lease/deadline denial';
    exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  end loop;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo','00000000-0000-4000-8000-000000000982',repeat('d',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected different-grant denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','jordan','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected owner denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('e',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected message binding denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  update public.agent_delegations set revoked_at=clock_timestamp() where id=g;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected revoked grant denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  update public.agent_delegations set revoked_at=null where id=g; -- synthetic fixture only
  perform public.ambassadors_a2a_cancel_with_delegation('northline','maya','personal_agent_demo',g,claim->'task'->>'id');
  select snapshot,lease_fence into task_after,v_fence from public.a2a_task_snapshots where task_id=claim->'task'->>'id';
  if task_after->'status'->>'state'<>'5' or v_fence<>(claim->>'leaseFence')::bigint+1
    or exists(select 1 from public.a2a_task_snapshots where task_id=claim->'task'->>'id' and (lease_token_hash is not null or lease_expires_at is not null or version<>0)) then
    raise exception 'Cancel did not retain version and fence the lease';
  end if;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected canceled-task denial';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  update public.agent_delegations set expires_at=clock_timestamp()-interval '1 second' where id=g;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('d',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected expired-grant denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  if (select snapshot from public.a2a_task_snapshots where task_id=claim->'task'->>'id') is distinct from task_after
    or (select request_fingerprint from public.a2a_task_messages where message_id_hash=repeat('d',64)) is distinct from fingerprint_before then
    raise exception 'Renewal resurrected task or changed fingerprint';
  end if;
  g := '00000000-0000-4000-8000-000000000982';
  claim := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g,repeat('7',64),'sync',input,null,null,null,30);
  profile := public.ambassadors_a2a_advance_with_delegation('northline','maya','personal_agent_demo',g,repeat('7',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,'profile_loaded',null);
  finished := public.ambassadors_a2a_advance_with_delegation('northline','maya','personal_agent_demo',g,repeat('7',64),claim->'task'->>'id',1,profile->>'leaseToken',(profile->>'leaseFence')::bigint,'proposals_ready',
    jsonb_build_object('proposals',jsonb_build_array(jsonb_build_object('productId','tee-black-01','priceCents',3200,'rationale','Matches the current profile.')),'requiresCustomerApproval',true,'simulated',true));
  select snapshot,lease_fence into task_after,v_fence from public.a2a_task_snapshots where task_id=claim->'task'->>'id';
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('7',64),claim->'task'->>'id',2,profile->>'leaseToken',v_fence,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected completed task denial';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  if task_after->'status'->>'state'<>'3' or (select snapshot from public.a2a_task_snapshots where task_id=claim->'task'->>'id') is distinct from task_after then
    raise exception 'Renewal changed terminal completion';
  end if;
  claim := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g,repeat('8',64),'sync',input,null,null,null,10);
  select snapshot,lease_fence into task_after,v_fence from public.a2a_task_snapshots where task_id=claim->'task'->>'id';
  -- Observe real DB time until this 10-second lease expires; never rewrite clocks/expiry.
  while clock_timestamp()<(claim->>'leaseExpiresAt')::timestamptz loop perform pg_sleep(0.01); end loop;
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('8',64),claim->'task'->>'id',0,claim->>'leaseToken',v_fence,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected expired lease denial';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  if (select snapshot from public.a2a_task_snapshots where task_id=claim->'task'->>'id') is distinct from task_after or
    (select lease_fence from public.a2a_task_snapshots where task_id=claim->'task'->>'id')<>v_fence then raise exception 'Renewal resurrected expired lease'; end if;
  claim := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g,repeat('f',64),'sync',input,null,null,null,30);
  update public.customers set consented=false where org_id='northline' and id='maya';
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('f',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected profile consent denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  update public.customers set consented=true where org_id='northline' and id='maya';
  begin
    perform public.ambassadors_a2a_renew_with_delegation('northline','maya','personal_agent_demo',g,repeat('f',64),claim->'task'->>'id',0,claim->>'leaseToken',(claim->>'leaseFence')::bigint,clock_timestamp()+interval '1 minute',30);
    raise exception 'Expected scrubbed/fenced task denial';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  if (select prosecdef from pg_proc where oid='public.ambassadors_a2a_renew_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,timestamptz,integer)'::regprocedure) then
    raise exception 'Renewal must remain security invoker';
  end if;
  if has_function_privilege('anon','public.ambassadors_a2a_renew_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,timestamptz,integer)','EXECUTE')
    or has_function_privilege('authenticated','public.ambassadors_a2a_renew_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,timestamptz,integer)','EXECUTE') then
    raise exception 'Renewal exposed to browser roles';
  end if;
end $$;
rollback;
