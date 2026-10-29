-- PREPARED ONLY. NOT EXECUTED. Future approved fresh local DB only.
-- No fixture clock overrides, forced expiry, credential issuance or DB reset.
\set ON_ERROR_STOP on
begin;
set local statement_timeout='25s';
set local lock_timeout='3s';
do $$ begin
  if current_database()<>'ambassadors_a2a_worker_queue_test' or to_regclass('ambassadors_worker_private.jobs') is null then
    raise exception 'Exact fresh target and separately approved candidate schema required'; end if;
  if exists(select 1 from auth.users) or exists(select 1 from ambassadors_worker_private.jobs) then
    raise exception 'Mutable fixtures already exist; do not reset them'; end if;
end $$;
insert into auth.users(id) values('20000000-0000-4000-8000-000000000001');
insert into public.auth_bindings(auth_user_id,org_id,actor_id,role,customer_id)
  values('20000000-0000-4000-8000-000000000001','northline','maya','customer','maya');
insert into public.agent_delegations(id,org_id,customer_id,issuer_auth_user_id,token_hash,expires_at)
  values('20000000-0000-4000-8000-000000000002','northline','maya','20000000-0000-4000-8000-000000000001',repeat('3',64),clock_timestamp()+interval '10 minutes');
set local role service_role;
do $$
declare g uuid:='20000000-0000-4000-8000-000000000002'; original jsonb; lease jsonb; enrolled jsonb; replay jsonb; packet jsonb; advanced jsonb; recovered jsonb;
  agent uuid; job uuid; input jsonb; due timestamptz; deadline timestamptz; before_task jsonb; before_events bigint; code text;
begin
  select jsonb_build_object('intent','recommend_and_prepare_cart','budgetCents',budget_cents,'preferredStyles',to_jsonb(preferred_styles)) into input from public.customers where org_id='northline' and id='maya';
  original:=public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g,repeat('a',64),'sync',input,null,null,null,10);
  select id into agent from public.customer_agents where org_id='northline' and customer_id='maya';
  due:=clock_timestamp(); deadline:=due+interval '2 minutes';
  enrolled:=public.ambassadors_worker_enroll(agent,repeat('a',64),due,deadline); job:=(enrolled->>'jobId')::uuid;
  replay:=public.ambassadors_worker_enroll(agent,repeat('a',64),due,deadline);
  if replay is distinct from enrolled then raise exception 'Enrollment replay changed queue'; end if;
  begin
    perform public.ambassadors_worker_enroll(agent,repeat('a',64),due,deadline+interval '1 second');
    raise exception 'Expected changed enrollment conflict';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  perform public.ambassadors_a2a_claim_with_delegation('northline','maya','personal_agent_demo',g,repeat('b',64),'sync',input,null,null,null,10);
  begin
    perform public.ambassadors_worker_enroll(agent,repeat('b',64),due,clock_timestamp()+interval '6 minutes');
    raise exception 'Expected fixed enrollment horizon denial';
  exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
  before_task:=original->'task'; select count(*) into before_events from public.agent_events;
  -- An active HTTP lease is never stolen; scheduling metadata may defer without attempt.
  if public.ambassadors_worker_take_due('maya',1)<>'[]'::jsonb then raise exception 'Active lease was stolen'; end if;
  if (select attempt from ambassadors_worker_private.jobs where id=job)<>0 then raise exception 'Busy observation counted an attempt'; end if;
  if (select snapshot from public.a2a_task_snapshots where task_id=original->'task'->>'id') is distinct from before_task then raise exception 'Busy claim changed canonical task'; end if;
  -- Real-time polling of expiry belongs to the separate controlled-session runner.
  -- This transactional regression uses a fresh expired-lease observation supplied by
  -- that runner via the NOT-EXECUTED concurrency cases; no expiry UPDATE is allowed.
  begin
    perform public.ambassadors_worker_enroll(agent,repeat('f',64),due,deadline);
    raise exception 'Expected absent/legacy binding denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  begin
    update ambassadors_worker_private.jobs set deadline_at=deadline_at+interval '1 second' where id=job;
    raise exception 'Expected immutable deadline denial';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  if exists(select 1 from public.orders) or (select count(*) from public.agent_events)<>before_events then raise exception 'Enrollment created business effects'; end if;
  if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname like 'ambassadors_worker_%' and n.nspname='public'
    and (p.prosecdef or has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))) then
    raise exception 'Queue RPC exposed or definer'; end if;
  if has_schema_privilege('anon','ambassadors_worker_private','USAGE') or has_schema_privilege('authenticated','ambassadors_worker_private','USAGE') then
    raise exception 'Private queue schema exposed'; end if;
end $$;
rollback;
