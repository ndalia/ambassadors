-- Local-only durable OpenAI generation receipts; no provider call in SQL.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Reasoning storage requires the isolated local demo database'; end if;
end $$;
create schema if not exists ambassadors_local_reasoning;
revoke all on schema ambassadors_local_reasoning from public,anon,authenticated;
grant usage on schema ambassadors_local_reasoning to service_role;
create table if not exists ambassadors_local_reasoning.receipts (
  id uuid primary key default gen_random_uuid(), org_id text not null, customer_id text not null,
  task_id uuid not null, task_version integer not null, brain_revision bigint not null,
  idempotency_key text not null, fingerprint text not null,
  status text not null default 'generating' check(status in ('generating','ready','failed','unknown')),
  result_json jsonb, error_code text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key),unique(org_id,customer_id,task_id,task_version)
);
alter table ambassadors_local_reasoning.receipts enable row level security;
revoke all on ambassadors_local_reasoning.receipts from public,anon,authenticated;
grant select,insert,update on ambassadors_local_reasoning.receipts to service_role;
do $$ begin
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_reasoning' and tablename='receipts' and policyname='service_only') then
    create policy service_only on ambassadors_local_reasoning.receipts for all to service_role using(true) with check(true);
  end if;
end $$;
create or replace function ambassadors_local_reasoning.receipt_json(r ambassadors_local_reasoning.receipts,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',r.id,'taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'status',r.status,'result',r.result_json,'errorCode',r.error_code,'createdAt',r.created_at,'updatedAt',r.updated_at,'newlyReserved',p_new));
$$;
revoke all on function ambassadors_local_reasoning.receipt_json(ambassadors_local_reasoning.receipts,boolean) from public;
grant execute on function ambassadors_local_reasoning.receipt_json(ambassadors_local_reasoning.receipts,boolean) to service_role;

create or replace function public.ambassadors_local_reasoning_reserve(p_org text,p_actor text,p_task uuid,p_task_version integer,p_key text,p_fingerprint text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare t record; r ambassadors_local_reasoning.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_task_version is null or p_task_version<0 or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key)
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select x.*,c.consented,a.status as agent_status,a.brain_revision as current_brain into t
    from public.agent_tasks x join public.customers c on c.org_id=x.org_id and c.id=x.customer_id
    join public.customer_agents a on a.id=x.customer_agent_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,c,a;
  if not found or not t.consented or t.agent_status<>'active' then raise exception 'NOT_FOUND'; end if;
  if t.version<>p_task_version or t.state<>'input_required' or t.checkpoint_json->>'step'<>'proposals_ready' or t.brain_revision<>t.current_brain then raise exception 'CONFLICT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('local-reasoning:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_reasoning.receipts where org_id=p_org and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.task_version<>p_task_version or r.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
    return ambassadors_local_reasoning.receipt_json(r,false);
  end if;
  if exists(select 1 from ambassadors_local_reasoning.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and task_version=p_task_version) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_reasoning.receipts(org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint)
    values(p_org,p_actor,p_task,p_task_version,t.brain_revision,p_key,p_fingerprint) returning * into r;
  perform public.ambassadors_emit_event(p_org,null,'reasoning_requested','customer','ok','openai.reasoning',null,null,
    'A bounded model analysis was requested.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'taskVersion',p_task_version));
  return ambassadors_local_reasoning.receipt_json(r,true);
end $$;

create or replace function public.ambassadors_local_reasoning_settle(p_org text,p_actor text,p_task uuid,p_key text,p_fingerprint text,p_status text,p_result jsonb,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_reasoning.receipts%rowtype; t record;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('ready','failed','unknown') or coalesce(length(p_error_code),0)>80 then raise exception 'INVALID_INPUT'; end if;
  -- Match the reserve lock order before taking the receipt lock.
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select x.version,x.brain_revision,x.state,c.consented,a.brain_revision as current_brain,a.status as agent_status into t
    from public.agent_tasks x join public.customers c on c.org_id=x.org_id and c.id=x.customer_id
    join public.customer_agents a on a.id=x.customer_agent_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,c,a;
  select * into r from ambassadors_local_reasoning.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and idempotency_key=p_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
  if r.status<>'generating' then return ambassadors_local_reasoning.receipt_json(r,false); end if;
  if p_status='ready' then
    if t.version is null or not t.consented or t.agent_status<>'active' or t.state<>'input_required'
      or t.version<>r.task_version or t.brain_revision<>r.brain_revision or t.current_brain<>r.brain_revision then raise exception 'CONFLICT'; end if;
    if p_result is null or jsonb_typeof(p_result)<>'object' or length(p_result->>'summary') not between 1 and 2000
      or length(p_result->>'message') not between 1 and 4096 then raise exception 'INVALID_INPUT'; end if;
  elsif p_result is not null then raise exception 'INVALID_INPUT'; end if;
  update ambassadors_local_reasoning.receipts set status=p_status,result_json=p_result,error_code=p_error_code,updated_at=clock_timestamp() where id=r.id returning * into r;
  perform public.ambassadors_emit_event(p_org,null,'reasoning_'||p_status,'customer',case when p_status='ready' then 'ok' else 'failed' end,'openai.reasoning',null,null,
    'The bounded model analysis has a persisted outcome.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'status',p_status));
  return ambassadors_local_reasoning.receipt_json(r,false);
end $$;

create or replace function public.ambassadors_local_reasoning_get(p_org text,p_actor text,p_task uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_reasoning.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  select r0.* into r from ambassadors_local_reasoning.receipts r0
    join public.agent_tasks t on t.id=r0.task_id and t.org_id=r0.org_id and t.customer_id=r0.customer_id
    join public.customers c on c.id=t.customer_id and c.org_id=t.org_id
    join public.customer_agents a on a.id=t.customer_agent_id
    where r0.org_id=p_org and r0.customer_id=p_actor and r0.task_id=p_task and c.consented and a.status='active'
      and t.version=r0.task_version and t.brain_revision=r0.brain_revision and a.brain_revision=r0.brain_revision
    order by r0.created_at desc limit 1;
  if not found then raise exception 'NOT_FOUND'; end if;
  return ambassadors_local_reasoning.receipt_json(r,false);
end $$;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_reasoning_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
