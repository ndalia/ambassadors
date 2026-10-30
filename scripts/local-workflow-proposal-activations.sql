begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then
    raise exception 'Workflow proposal activations require the isolated loopback local demo database on port 54329';
  end if;
end $$;
create table if not exists ambassadors_local_workflow_proposals.activations (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup')),
  expected_revision integer not null check(expected_revision between 1 and 2147483646),
  actor_id text not null check(actor_id='manager_demo'),
  created_at timestamptz not null,
  evidence jsonb not null,
  unique(org_id,workflow_id,expected_revision)
);
alter table ambassadors_local_workflow_proposals.activations enable row level security;
revoke all on ambassadors_local_workflow_proposals.activations from public,anon,authenticated,service_role;
grant select,insert on ambassadors_local_workflow_proposals.activations to service_role;
drop policy if exists service_only on ambassadors_local_workflow_proposals.activations;
create policy service_only on ambassadors_local_workflow_proposals.activations for all to service_role using(true) with check(true);
drop trigger if exists workflow_proposal_activation_immutable on ambassadors_local_workflow_proposals.activations;
create trigger workflow_proposal_activation_immutable before update or delete on ambassadors_local_workflow_proposals.activations
  for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_workflow_proposals.activation_json(r ambassadors_local_workflow_proposals.activations)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'proposalId',r.workflow_id||'-enable-r'||r.expected_revision,
    'workflowId',r.workflow_id,'expectedRevision',r.expected_revision,'action','activated','actorId',r.actor_id,
    'scope','organization','createdAt',r.created_at,'before',jsonb_build_object('enabled',false,'revision',r.expected_revision),
    'after',jsonb_build_object('enabled',true,'revision',r.expected_revision+1),'evidence',r.evidence);
$$;
create or replace function public.ambassadors_local_workflow_proposal_activate(p_org text,p_actor text,p_id text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare rule ambassadors_local_workflows.rules%rowtype;saved ambassadors_local_workflow_proposals.activations%rowtype;
  request jsonb;result jsonb;activation jsonb;reason text;v_event text;v_as_of timestamptz;v_purchases bigint;v_permitting bigint;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_id is null or p_id not in ('purchase_confirmation','personalized_followup') or p_expected_revision is null
    or p_expected_revision not between 1 and 2147483646 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  request:=jsonb_build_object('actorId',p_actor,'id',p_id,'expectedRevision',p_expected_revision,'action','activated');
  result:=public.ambassadors_mutation_replay(p_org,'workflow_proposal_activate',p_key,request);
  if result is not null then return result;end if;
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  select * into rule from ambassadors_local_workflows.rules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into saved from ambassadors_local_workflow_proposals.activations
    where org_id=p_org and workflow_id=p_id and expected_revision=p_expected_revision;
  if found then
    activation:=ambassadors_local_workflow_proposals.activation_json(saved);
    v_as_of:=clock_timestamp();v_event:='workflow_proposal_activation_recovered';
  else
    if rule.enabled or rule.revision<>p_expected_revision then reason:='RULE_CHANGED';
    elsif exists(select 1 from ambassadors_local_workflow_proposals.decisions where org_id=p_org and workflow_id=p_id
      and expected_revision=p_expected_revision and decision='kept_paused') then reason:='KEPT_PAUSED';
    else
      -- Both cohort counts use one fresh snapshot and clock after any activation-rule lock wait.
      with anchor as materialized(select clock_timestamp() as as_of)
      select a.as_of,
        (select count(distinct o.id) from public.orders o join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id
          where o.org_id=p_org and o.status='simulated_completed' and r.created_at between a.as_of-interval '24 hours' and a.as_of),
        (select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id
          where c.org_id=p_org and c.consented and (coalesce(x.message_preference,'proactive')='proactive'
            or (p_id='purchase_confirmation' and x.message_preference='transactional')))
        into v_as_of,v_purchases,v_permitting from anchor a;
      if v_purchases<1 or v_permitting<1 then reason:='INSUFFICIENT_EVIDENCE';end if;
    end if;
    if reason is null then
      update ambassadors_local_workflows.rules set enabled=true,revision=revision+1,updated_at=v_as_of where id=p_id;
      insert into ambassadors_local_workflow_proposals.activations(org_id,workflow_id,expected_revision,actor_id,created_at,evidence)
        values(p_org,p_id,p_expected_revision,p_actor,v_as_of,
          jsonb_build_object('asOf',v_as_of,'periodHours',24,'completedPurchases',v_purchases,'permittingCustomers',v_permitting)) returning * into saved;
      activation:=ambassadors_local_workflow_proposals.activation_json(saved);v_event:='workflow_updated';
    else
      v_as_of:=coalesce(v_as_of,clock_timestamp());v_event:='workflow_proposal_activation_not_applied';
    end if;
  end if;
  result:=jsonb_build_object('id',gen_random_uuid(),'proposalId',p_id||'-enable-r'||p_expected_revision,
    'workflowId',p_id,'expectedRevision',p_expected_revision,'idempotencyKey',p_key,'actorId',p_actor,'scope','organization',
    'createdAt',v_as_of,'status',case when reason is null then 'activated' else 'not_applied' end,'reasonCode',reason,'activation',activation);
  perform public.ambassadors_save_mutation(p_org,'workflow_proposal_activate',p_key,request,result);
  perform public.ambassadors_emit_event(p_org,null,v_event,'manager','ok',
    case when v_event='workflow_updated' then 'workflow.update' else 'workflow.proposal_activate' end,null,null,
    case when v_event='workflow_updated' then 'A manager explicitly activated an eligible workflow proposal.'
      when reason is not null then 'A manager proposal activation command was not applied.' else 'A manager recovered an existing proposal activation.' end,
    jsonb_build_object('workflowId',p_id,'proposalId',result->>'proposalId','commandId',result->>'id','activationId',activation->>'id',
      'sourceRevision',p_expected_revision,'action','activated','status',result->>'status','reasonCode',reason)
      ||case when v_event='workflow_updated' then jsonb_build_object('enabled',true,'revision',p_expected_revision+1) else '{}'::jsonb end);
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_proposal_activations(p_org text,p_revisions jsonb)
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
    matching as(select a.* from ambassadors_local_workflow_proposals.activations a join jsonb_array_elements(p_revisions) requested
      on a.workflow_id=requested->>'id' and a.expected_revision=(requested->>'revision')::numeric::integer where a.org_id=p_org),
    history as(select a.* from ambassadors_local_workflow_proposals.activations a where a.org_id=p_org order by a.created_at desc,a.id desc limit 20)
  select jsonb_build_object('asOf',anchor.as_of,
    'matching',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.activation_json(a::ambassadors_local_workflow_proposals.activations) order by a.workflow_id) from matching a),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(ambassadors_local_workflow_proposals.activation_json(a::ambassadors_local_workflow_proposals.activations) order by a.created_at desc,a.id desc) from history a),'[]'::jsonb))
    into result from anchor;
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_proposal_activation_outcome(p_org text,p_id text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare request jsonb;fingerprint text;saved public.mutation_receipts%rowtype;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
  if p_id is null or p_id not in ('purchase_confirmation','personalized_followup') or p_expected_revision is null
    or p_expected_revision not between 1 and 2147483646 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  request:=jsonb_build_object('actorId','manager_demo','id',p_id,'expectedRevision',p_expected_revision,'action','activated');
  fingerprint:=encode(public.digest(request::text,'sha256'),'hex');
  select * into saved from public.mutation_receipts where org_id=p_org and action='workflow_proposal_activate' and idempotency_key=p_key;
  if not found then return jsonb_build_object('command',null);end if;
  if saved.request_fingerprint<>fingerprint then raise exception 'CONFLICT';end if;
  return jsonb_build_object('command',saved.response_json);
end $$;
revoke all on function ambassadors_local_workflow_proposals.activation_json(ambassadors_local_workflow_proposals.activations) from public,anon,authenticated;
grant execute on function ambassadors_local_workflow_proposals.activation_json(ambassadors_local_workflow_proposals.activations) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_activate(text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_activate(text,text,text,integer,text) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_activations(text,jsonb) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_activations(text,jsonb) to service_role;
revoke all on function public.ambassadors_local_workflow_proposal_activation_outcome(text,text,integer,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_workflow_proposal_activation_outcome(text,text,integer,text) to service_role;
notify pgrst,'reload schema';
commit;
