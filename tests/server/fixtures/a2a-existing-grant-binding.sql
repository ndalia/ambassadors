-- PREPARED ONLY; NOT RUN. Requires explicit isolated-DB apply/test approval.
-- Baseline migrations, seed and the candidate SQL must already be present.
-- No provider Auth, issuance RPC, bearer generation, reset or fixture clock.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database() <> 'ambassadors_a2a_grant_binding_test' then
    raise exception 'Refusing grant-binding tests outside the dedicated database';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema='public'
      and table_name='a2a_task_messages' and column_name='delegation_id') then
    raise exception 'The separately approved candidate migration is required';
  end if;
end $$;

-- Metadata representing pre-existing grants. These hashes have no known bearer.
insert into auth.users(id) values
  ('00000000-0000-4000-8000-000000000091'), ('00000000-0000-4000-8000-000000000092');
insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id) values
  ('00000000-0000-4000-8000-000000000091','northline','maya','customer','maya'),
  ('00000000-0000-4000-8000-000000000092','northline','jordan','customer','jordan');
insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,expires_at) values
  ('00000000-0000-4000-8000-000000000001','northline','maya','00000000-0000-4000-8000-000000000091',repeat('1',64),clock_timestamp()+interval '30 minutes'),
  ('00000000-0000-4000-8000-000000000002','northline','maya','00000000-0000-4000-8000-000000000091',repeat('2',64),clock_timestamp()+interval '30 minutes'),
  ('00000000-0000-4000-8000-000000000003','northline','jordan','00000000-0000-4000-8000-000000000092',repeat('3',64),clock_timestamp()+interval '30 minutes'),
  ('00000000-0000-4000-8000-000000000004','northline','maya','00000000-0000-4000-8000-000000000091',repeat('4',64),clock_timestamp()-interval '1 second');

set local role service_role;
do $$
declare
  g1 uuid := '00000000-0000-4000-8000-000000000001';
  g2 uuid := '00000000-0000-4000-8000-000000000002';
  g3 uuid := '00000000-0000-4000-8000-000000000003';
  expired uuid := '00000000-0000-4000-8000-000000000004';
  input jsonb;
  claimed jsonb;
  paused jsonb;
  replayed jsonb;
  continued jsonb;
  legacy jsonb;
  canceled jsonb;
  saved_fingerprint text;
  orders_before bigint;
begin
  select jsonb_build_object('intent','recommend_and_prepare_cart','budgetCents',budget_cents,
    'preferredStyles',to_jsonb(preferred_styles)) into input from public.customers where org_id='northline' and id='maya';
  select count(*) into orders_before from public.orders;
  claimed := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g1,
    repeat('a',64),'checkpointed',input,null,null,null,30);
  if claimed->>'claimState' <> 'claimed' then raise exception 'Initial claim failed'; end if;
  select m.request_fingerprint into saved_fingerprint from public.a2a_task_messages m where message_id_hash=repeat('a',64);
  if saved_fingerprint is distinct from public.ambassadors_a2a_job_fingerprint('checkpointed',input,null,null,null) then
    raise exception 'Grant binding changed the canonical fingerprint';
  end if;
  if (claimed->>'leaseExpiresAt')::timestamptz > (select expires_at from public.agent_delegations where id=g1) then
    raise exception 'Lease outlives authority';
  end if;
  paused := public.ambassadors_a2a_advance_with_delegation('northline','maya','personal_agent_demo',g1,
    repeat('a',64),claimed->'task'->>'id',0,claimed->>'leaseToken',(claimed->>'leaseFence')::bigint,'profile_loaded',null);
  replayed := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g1,
    repeat('a',64),'checkpointed',input,null,null,null,30);
  if replayed->>'claimState' <> 'replay' or replayed->'task' is distinct from paused->'task' then
    raise exception 'Committed replay changed the task';
  end if;
  begin
    perform public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g2,
      repeat('a',64),'checkpointed',input,null,null,null,30);
    raise exception 'Expected cross-grant denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  begin
    update public.a2a_task_messages set delegation_id=g2 where message_id_hash=repeat('a',64);
    raise exception 'Expected immutable binding denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  begin
    perform public.ambassadors_a2a_load_with_delegation('northline','maya','personal_agent_demo',g3,claimed->'task'->>'id');
    raise exception 'Expected foreign customer denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  begin
    perform public.ambassadors_a2a_load_with_delegation('northline','maya','personal_agent_demo',expired,claimed->'task'->>'id');
    raise exception 'Expected expired grant denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  if public.ambassadors_a2a_load_with_delegation('northline','maya','personal_agent_demo',g2,claimed->'task'->>'id') is null then
    raise exception 'Current owner grant cannot read another grant task';
  end if;

  -- New explicit paused continuation binds only its new operation to g2.
  continued := public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g2,
    repeat('b',64),'checkpointed',input,claimed->'task'->>'id',claimed->'task'->>'contextId',1,30);
  if continued->>'claimState' <> 'claimed' or
     (select delegation_id from public.a2a_task_messages where message_id_hash=repeat('a',64)) is distinct from g1 or
     (select delegation_id from public.a2a_task_messages where message_id_hash=repeat('b',64)) is distinct from g2 then
    raise exception 'Explicit continuation rewrote operation authority';
  end if;
  -- Saved recommendation constraints may hide reads, but owner cancellation remains possible.
  update public.customers set budget_cents=1 where org_id='northline' and id='maya';
  canceled := public.ambassadors_a2a_cancel_with_delegation('northline','maya','personal_agent_demo',g2,claimed->'task'->>'id');
  if canceled->'status'->>'state' <> '5' or canceled is distinct from
    public.ambassadors_a2a_cancel_with_delegation('northline','maya','personal_agent_demo',g2,claimed->'task'->>'id') then
    raise exception 'Owner cancellation is not stable';
  end if;
  update public.customers set budget_cents=(input->>'budgetCents')::integer where org_id='northline' and id='maya';

  -- Local legacy rows stay null. They remain owner-readable but cannot be adopted.
  legacy := public.ambassadors_a2a_checkpoint_claim('northline','maya','personal_agent_demo',
    repeat('c',64),'sync',input,null,null,null,30);
  begin
    perform public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g2,
      repeat('c',64),'sync',input,null,null,null,30);
    raise exception 'Expected legacy replay denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  begin
    update public.a2a_task_messages set delegation_id=g2 where message_id_hash=repeat('c',64);
    raise exception 'Expected legacy backfill denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  perform public.ambassadors_a2a_cancel_with_delegation('northline','maya','personal_agent_demo',g2,legacy->'task'->>'id');

  update public.agent_delegations set revoked_at=clock_timestamp() where id=g1;
  begin
    perform public.ambassadors_a2a_check_with_delegation('northline','maya','personal_agent_demo',g1,
      repeat('a',64),claimed->'task'->>'id');
    raise exception 'Expected revocation denial';
  exception when raise_exception then if sqlerrm <> 'UNAUTHORIZED' then raise; end if; end;
  delete from public.agent_delegations where id=g1;
  if (select delegation_id from public.a2a_task_messages where message_id_hash=repeat('a',64)) is distinct from g1
    or (select request_fingerprint from public.a2a_task_messages where message_id_hash=repeat('a',64)) is distinct from saved_fingerprint then
    raise exception 'Grant deletion erased audit provenance';
  end if;
  if (select count(*) from public.orders) <> orders_before then raise exception 'Recommendation flow created an order'; end if;
end $$;
rollback;
