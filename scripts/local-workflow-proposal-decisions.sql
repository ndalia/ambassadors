begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then
    raise exception 'Workflow proposal decisions require the isolated loopback local demo database on port 54329';
  end if;
end $$;
create schema if not exists ambassadors_local_workflow_proposals;
revoke all on schema ambassadors_local_workflow_proposals from public,anon,authenticated;
grant usage on schema ambassadors_local_workflow_proposals to service_role;
create table if not exists ambassadors_local_workflow_proposals.decisions (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup')),
  expected_revision integer not null check(expected_revision>0),
  decision text not null check(decision='kept_paused'),
  actor_id text not null check(actor_id='manager_demo'),
  created_at timestamptz not null,
  evidence jsonb not null,
  unique(org_id,workflow_id,expected_revision,decision)
);
alter table ambassadors_local_workflow_proposals.decisions enable row level security;
revoke all on ambassadors_local_workflow_proposals.decisions from public,anon,authenticated,service_role;
grant select,insert on ambassadors_local_workflow_proposals.decisions to service_role;
drop policy if exists service_only on ambassadors_local_workflow_proposals.decisions;
create policy service_only on ambassadors_local_workflow_proposals.decisions for all to service_role using(true) with check(true);
drop trigger if exists workflow_proposal_immutable on ambassadors_local_workflow_proposals.decisions;
create trigger workflow_proposal_immutable before update or delete on ambassadors_local_workflow_proposals.decisions
  for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_workflow_proposals.decision_json(r ambassadors_local_workflow_proposals.decisions)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'proposalId',r.workflow_id||'-enable-r'||r.expected_revision,
    'workflowId',r.workflow_id,'expectedRevision',r.expected_revision,'decision',r.decision,'actorId',r.actor_id,
    'scope','organization','createdAt',r.created_at,'evidence',r.evidence);
$$;
create or replace function public.ambassadors_local_workflow_proposal_decide(p_org text,p_actor text,p_id text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare rule ambassadors_local_workflows.rules%rowtype;saved ambassadors_local_workflow_proposals.decisions%rowtype;
  request jsonb;result jsonb;v_as_of timestamptz;v_purchases bigint;v_permitting bigint;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_id is null or p_id not in ('purchase_confirmation','personalized_followup') or p_expected_revision is null or p_expected_revision<1
    or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  request:=jsonb_build_object('actorId',p_actor,'id',p_id,'expectedRevision',p_expected_revision,'decision','kept_paused');
  result:=public.ambassadors_mutation_replay(p_org,'workflow_proposal_keep_paused',p_key,request);
  if result is not null then return result;end if;
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  select * into rule from ambassadors_local_workflows.rules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into saved from ambassadors_local_workflow_proposals.decisions
    where org_id=p_org and workflow_id=p_id and expected_revision=p_expected_revision and decision='kept_paused';
  if found then
    result:=ambassadors_local_workflow_proposals.decision_json(saved);
    perform public.ambassadors_save_mutation(p_org,'workflow_proposal_keep_paused',p_key,request,result);
    return result;
  end if;
  if rule.enabled or rule.revision<>p_expected_revision then raise exception 'CONFLICT';end if;
  -- A new statement snapshot and clock are taken after the shared activation-rule lock wait.
  with anchor as materialized(select clock_timestamp() as as_of)
  select a.as_of,
    (select count(distinct o.id) from public.orders o join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id
      where o.org_id=p_org and o.status='simulated_completed' and r.created_at between a.as_of-interval '24 hours' and a.as_of),
    (select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id
      where c.org_id=p_org and c.consented and (coalesce(x.message_preference,'proactive')='proactive'
        or (p_id='purchase_confirmation' and x.message_preference='transactional')))
    into v_as_of,v_purchases,v_permitting from anchor a;
  if v_purchases<1 or v_permitting<1 then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_workflow_proposals.decisions(org_id,workflow_id,expected_revision,decision,actor_id,created_at,evidence)
    values(p_org,p_id,p_expected_revision,'kept_paused',p_actor,v_as_of,
      jsonb_build_object('asOf',v_as_of,'periodHours',24,'completedPurchases',v_purchases,'permittingCustomers',v_permitting)) returning * into saved;
  result:=ambassadors_local_workflow_proposals.decision_json(saved);
  perform public.ambassadors_save_mutation(p_org,'workflow_proposal_keep_paused',p_key,request,result);
  perform public.ambassadors_emit_event(p_org,null,'workflow_proposal_kept_paused','manager','ok','workflow.proposal_decide',null,null,
    'A manager kept an eligible workflow proposal paused for this revision.',
    jsonb_build_object('workflowId',p_id,'proposalId',result->>'proposalId','decisionId',saved.id,'expectedRevision',p_expected_revision,'decision','kept_paused'));
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_proposal_decisions(p_org text,p_revisions jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare item jsonb;seen text[]:='{}';v_revision numeric;result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_revisions is null or jsonb_typeof(p_revisions)<>'array' then raise exception 'INVALID_INPUT';end if;
  if jsonb_array_length(p_revisions)>2 then raise exception 'INVALID_INPUT';end if;
  for item in select value from jsonb_array_elements(p_revisions) loop
    if jsonb_typeof(item)<>'object' then raise exception 'INVALID_INPUT';end if;
    if (select count(*) from jsonb_object_keys(item))<>2 or not(item ?& array['id','revision'])
      or jsonb_typeof(item->'id')<>'string' or (item->>'id') not in ('purchase_confirmation','personalized_followup')
      or (item->>'id')=any(seen) or jsonb_typeof(item->'revision')<>'number' then raise exception 'INVALID_INPUT';end if;
    v_revision:=(item->>'revision')::numeric;
    if v_revision<1 or v_revision>2147483647 or v_revision<>trunc(v_revision) then raise exception 'INVALID_INPUT';end if;
    seen:=array_append(seen,item->>'id');
  end loop;
  with anchor as materialized(select clock_timestamp() as as_of),
    matching as(select d.* from ambassadors_local_workflow_proposals.decisions d join jsonb_array_elements(p_revisions) requested
      on d.workflow_id=requested->>'id' and d.expected_revision=(requested->>'revision')::numeric::integer where d.org_id=p_org),
    history as(select d.* from ambassadors_local_workflow_proposals.decisions d where d.org_id=p_org order by d.created_at desc,d.id desc limit 20)
  select jsonb_build_object('asOf',a.as_of,
    'matching',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.decision_json(d::ambassadors_local_workflow_proposals.decisions) order by d.workflow_id) from matching d),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.decision_json(d::ambassadors_local_workflow_proposals.decisions) order by d.created_at desc,d.id desc) from history d),'[]'::jsonb))
    into result from anchor a;
  return result;
end $$;
revoke all on all functions in schema ambassadors_local_workflow_proposals from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_workflow_proposals to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_decide(text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_decide(text,text,text,integer,text) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_decisions(text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_decisions(text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
