-- Observe-only relationship care. No model, message, purchase, or approval effects.
begin;
do $$ begin
 if current_database() not in ('ambassadors_demo_20261028','ambassadors_skincare_demo','ambassadors_relationship_agent_test','ambassadors_relationship_planner_test','ambassadors_relationship_knowledge_test')
  or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
  or (current_database() in ('ambassadors_relationship_agent_test','ambassadors_relationship_planner_test','ambassadors_relationship_knowledge_test') and inet_server_port() is distinct from 54329) then
  raise exception 'Relationship objectives require an isolated loopback demo database';
 end if;
end $$;
create schema if not exists ambassadors_local_relationship_objectives;
revoke all on schema ambassadors_local_relationship_objectives from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_objectives to service_role;
create table if not exists ambassadors_local_relationship_objectives.objectives(
 id uuid primary key default gen_random_uuid(),org_id text not null references public.organizations(id) on delete cascade,
 customer_id text not null references public.customers(id) on delete cascade,
 state text not null check(state in ('waiting','review_required','paused','stopped','expired','budget_exhausted','consent_withdrawn')),
 version integer not null default 1 check(version>0),reason text not null check(length(reason)<=500),last_brain_fingerprint text,
 created_at timestamptz not null default clock_timestamp(),deadline_at timestamptz not null,
 last_evaluated_at timestamptz,next_wake_at timestamptz,evaluations integer not null default 0 check(evaluations between 0 and 2880)
);
create unique index if not exists relationship_one_active_customer on ambassadors_local_relationship_objectives.objectives(org_id,customer_id)
 where state in ('waiting','review_required','paused');
create table if not exists ambassadors_local_relationship_objectives.proposals(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 org_id text not null,customer_id text not null,kind text not null check(kind in ('fulfillment_review','delivery_recovery_review','post_purchase_check_in')),
 state text not null default 'pending' check(state in ('pending','reviewed','dismissed','superseded')),
 title text not null,rationale text not null,source_kind text not null,source_id text not null,source_revision text not null,evidence jsonb not null,
 created_at timestamptz not null default clock_timestamp(),decided_at timestamptz,decided_by text,
 unique(objective_id,kind,source_kind,source_id,source_revision)
);
create unique index if not exists relationship_one_pending_proposal on ambassadors_local_relationship_objectives.proposals(objective_id) where state='pending';
create table if not exists ambassadors_local_relationship_objectives.commands(
 id uuid primary key default gen_random_uuid(),org_id text not null,actor_id text not null,idempotency_key text not null,fingerprint text not null,
 objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,receipt jsonb not null,
 unique(org_id,actor_id,idempotency_key)
);
create table if not exists ambassadors_local_relationship_objectives.audit(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 actor_id text not null,event_type text not null,version integer not null,reason text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_relationship_objectives.worker_state(id boolean primary key default true check(id),last_check_at timestamptz);
insert into ambassadors_local_relationship_objectives.worker_state(id) values(true) on conflict do nothing;
do $$ declare t text;begin
 foreach t in array array['objectives','proposals','commands','audit','worker_state'] loop
  execute format('alter table ambassadors_local_relationship_objectives.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_relationship_objectives.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_relationship_objectives.%I to service_role',t);
  if t in ('objectives','proposals','worker_state') then execute format('grant update on ambassadors_local_relationship_objectives.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_objectives' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_relationship_objectives.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
drop trigger if exists relationship_commands_immutable on ambassadors_local_relationship_objectives.commands;
create trigger relationship_commands_immutable before update or delete on ambassadors_local_relationship_objectives.commands for each row execute function public.ambassadors_reject_event_mutation();
drop trigger if exists relationship_audit_immutable on ambassadors_local_relationship_objectives.audit;
create trigger relationship_audit_immutable before update or delete on ambassadors_local_relationship_objectives.audit for each row execute function public.ambassadors_reject_event_mutation();

-- One statement supplies a consistent, bounded view; private agent memories are not consulted.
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
  from public.playbooks where org_id=p_org and status='approved' and enabled and approved_by is not null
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

create or replace function ambassadors_local_relationship_objectives.objective_json(o ambassadors_local_relationship_objectives.objectives) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',o.id,'customerId',o.customer_id,'kind','relationship_care','state',o.state,'version',o.version,'reason',o.reason,
  'lastBrainFingerprint',o.last_brain_fingerprint,'createdAt',o.created_at,'deadlineAt',o.deadline_at,'lastEvaluatedAt',o.last_evaluated_at,
  'nextWakeAt',o.next_wake_at,'evaluations',o.evaluations,'maxEvaluations',2880,'cadenceSeconds',900,'modelCalls',0,'externalActions',0);
$$;
create or replace function ambassadors_local_relationship_objectives.proposal_json(p ambassadors_local_relationship_objectives.proposals,p_current boolean default true) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',p.id,'objectiveId',p.objective_id,'customerId',p.customer_id,'kind',p.kind,
  'state',case when p.state='pending' and not p_current then 'superseded' else p.state end,'title',p.title,'rationale',p.rationale,
  'source',jsonb_build_object('kind',p.source_kind,'id',p.source_id,'revision',p.source_revision),'evidence',p.evidence,
  'createdAt',p.created_at,'decidedAt',p.decided_at,'decidedBy',p.decided_by);
$$;

-- Installed as a no-op until the optional execution module supplies exact-offer suppression.
create schema if not exists ambassadors_local_relationship_execution;
do $install$ begin
 if to_regprocedure('ambassadors_local_relationship_execution.awaiting_offer(text,text,text)') is null then
  execute 'create function ambassadors_local_relationship_execution.awaiting_offer(p_org text,p_customer text,p_case text) returns boolean language sql volatile security invoker set search_path=pg_catalog as ''select false;''';
 end if;
end $install$;
revoke all on schema ambassadors_local_relationship_execution from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_execution to service_role;
revoke all on function ambassadors_local_relationship_execution.awaiting_offer(text,text,text) from public,anon,authenticated;
grant execute on function ambassadors_local_relationship_execution.awaiting_offer(text,text,text) to service_role;

-- Proposals are review suggestions. They never approve or perform an operational action.
create or replace function ambassadors_local_relationship_objectives.candidates(b jsonb,p_org text,p_customer text) returns setof jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
 select jsonb_build_object('kind',case i->>'kind' when 'fulfillment_case' then 'fulfillment_review' else 'delivery_recovery_review' end,
  'title',case i->>'kind' when 'fulfillment_case' then 'Review the blocked fulfillment' else 'Review the delivery recovery' end,
  'rationale',case i->>'kind' when 'fulfillment_case' then 'A saved fulfillment case is still open. Review the existing case and its customer authorization before choosing an operational action.'
   else 'A reported delivery problem still needs review. Consider the existing recovery workflow; any offer keeps its separate manager and customer approvals.' end,
  'source',jsonb_build_object('kind',i->>'kind','id',i->>'id','revision',i->>'revision'),
  'evidence',jsonb_build_object('brainFingerprint',b->>'fingerprint','purchaseIds',case when exists(select 1 from jsonb_array_elements(b->'purchases') p where p->>'id'=i->>'purchaseId') then jsonb_build_array(i->>'purchaseId') else '[]'::jsonb end,
   'issueIds',jsonb_build_array(i->>'id'),'procedureIds','[]'::jsonb))
 from jsonb_array_elements(b->'issues') i
 where coalesce((b->'customer'->'profile'->>'consented')::boolean,false) and b->'customer'->>'messagePreference'<>'none' and not (b->'limits'->>'truncated')::boolean
  and (i->>'kind'='fulfillment_case' or (i->>'state' in ('reported','proposed','rejected','revoked','expired') and not ambassadors_local_relationship_execution.awaiting_offer(p_org,p_customer,i->>'id')))
 union all
 select jsonb_build_object('kind','post_purchase_check_in','title','Plan a post-purchase check-in',
  'rationale','A recorded purchase is at least seven days old, proactive contact is permitted, and no supported issue is open. Review whether a personal check-in would help; no message is sent by this proposal.',
  'source',jsonb_build_object('kind','purchase','id',p->>'id','revision',encode(public.digest((p-'productName')::text,'sha256'),'hex')),
  'evidence',jsonb_build_object('brainFingerprint',b->>'fingerprint','purchaseIds',jsonb_build_array(p->>'id'),'issueIds','[]'::jsonb,'procedureIds','[]'::jsonb))
 from jsonb_array_elements(b->'purchases') p
 where coalesce((b->'customer'->'profile'->>'consented')::boolean,false) and b->'customer'->>'messagePreference'<>'none' and not (b->'limits'->>'truncated')::boolean
  and b->'customer'->>'messagePreference'='proactive' and jsonb_array_length(b->'issues')=0
  and (p->>'purchasedAt')::timestamptz<=(b->>'asOf')::timestamptz-interval '604800 seconds' and (p->>'purchasedAt')::timestamptz>=(b->>'asOf')::timestamptz-interval '2592000 seconds'
  and exists(select 1 from jsonb_array_elements(b->'business'->'workflows') w where w->>'id'='personalized_followup' and (w->>'enabled')::boolean)
  and not exists(select 1 from ambassadors_local_merchant.delays d where d.org_id=p_org and d.customer_id=p_customer);
$$;
create or replace function ambassadors_local_relationship_objectives.proposal_current(p ambassadors_local_relationship_objectives.proposals,b jsonb) returns boolean
language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(exists(select 1 from ambassadors_local_relationship_objectives.candidates(b,p.org_id,p.customer_id) c
  where c->>'kind'=p.kind and c->'source'->>'kind'=p.source_kind and c->'source'->>'id'=p.source_id and c->'source'->>'revision'=p.source_revision)
  and not exists(select 1 from jsonb_array_elements_text(p.evidence->'procedureIds') id where not exists(select 1 from jsonb_array_elements(b->'business'->'procedures') proc where proc->>'id'=id)),false);
$$;

create or replace function ambassadors_local_relationship_objectives.evaluate(p_id uuid,p_actor text) returns ambassadors_local_relationship_objectives.objectives
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; p ambassadors_local_relationship_objectives.proposals; b jsonb; candidate jsonb; planning jsonb; next_state text; why text; at_time timestamptz:=clock_timestamp();
begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_id for update;
 b:=ambassadors_local_relationship_objectives.brain(o.org_id,o.customer_id);
 if not coalesce((b->'customer'->'profile'->>'consented')::boolean,false) then next_state:='consent_withdrawn';why:='Customer consent was withdrawn. Start a new objective only after consent is restored.';
 elsif o.deadline_at<=at_time then next_state:='expired';why:='The thirty-day observation window has ended.';
 elsif o.evaluations>=2880 then next_state:='budget_exhausted';why:='The fixed check budget has been used. No further checks will run.';
 end if;
 if next_state is null then
  o.evaluations:=o.evaluations+1;
  if o.evaluations>=2880 then
   next_state:='budget_exhausted';why:='The fixed check budget has been used. No further checks will run.';
  else
  select * into p from ambassadors_local_relationship_objectives.proposals where objective_id=o.id and state='pending' for update;
  if p.id is not null and not ambassadors_local_relationship_objectives.proposal_current(p,b) then
   update ambassadors_local_relationship_objectives.proposals set state='superseded',decided_at=at_time,decided_by=p_actor where id=p.id;
   p:=null;
  end if;
  if p.id is null then
   select c into candidate from ambassadors_local_relationship_objectives.candidates(b,o.org_id,o.customer_id) c
    where not exists(select 1 from ambassadors_local_relationship_objectives.proposals old where old.objective_id=o.id and old.kind=c->>'kind'
      and old.source_kind=c->'source'->>'kind' and old.source_id=c->'source'->>'id' and old.source_revision=c->'source'->>'revision')
    order by case c->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end,c->'source'->>'id' limit 1;
   if candidate is not null and to_regprocedure('ambassadors_local_relationship_planning.reserve(uuid,jsonb)') is not null then
    planning:=ambassadors_local_relationship_planning.reserve(o.id,b);
    if coalesce((planning->>'handled')::boolean,false) then candidate:=null;end if;
   end if;
   if candidate is not null then
    insert into ambassadors_local_relationship_objectives.proposals(objective_id,org_id,customer_id,kind,title,rationale,source_kind,source_id,source_revision,evidence)
     values(o.id,o.org_id,o.customer_id,candidate->>'kind',candidate->>'title',candidate->>'rationale',candidate->'source'->>'kind',candidate->'source'->>'id',candidate->'source'->>'revision',candidate->'evidence') returning * into p;
   end if;
  end if;
  if p.id is not null then next_state:='review_required';why:='A source-grounded care proposal is ready for staff review. Reviewing it does not send a message or approve an operational action.';
  else
   next_state:='waiting';
   if coalesce((planning->>'handled')::boolean,false) then why:=planning->>'reason';
   elsif (b->'limits'->>'truncated')::boolean then why:='The bounded brain snapshot is incomplete. No proposal is permitted until the source volume is reviewed.';
   elsif b->'customer'->>'messagePreference'='none' then why:='Messaging permission is off. Observation continues without proposing care actions.';
   elsif exists(select 1 from ambassadors_local_merchant.delays d where d.org_id=o.org_id and d.customer_id=o.customer_id) then why:='A merchant-reported delivery delay exists outside this observer’s supported case workflow. Review the merchant issue before proposing a check-in.';
   elsif jsonb_array_length(b->'issues')>0 then why:='Known issues are awaiting an existing approval or customer action, or this source was already reviewed. No new action is proposed.';
   elsif b->'customer'->>'messagePreference'<>'proactive' then why:='Only transactional contact is permitted. No eligible operational issue currently needs a new review.';
   else why:='No new eligible care action was found. Previously reviewed or dismissed source revisions will not be proposed again.';end if;
  end if;
  end if;
 end if;
 if next_state in ('consent_withdrawn','expired','budget_exhausted') then
  update ambassadors_local_relationship_objectives.proposals set state='superseded',decided_at=at_time,decided_by=p_actor where objective_id=o.id and state='pending';
 end if;
 update ambassadors_local_relationship_objectives.objectives set state=next_state,reason=why,version=version+1,
  last_brain_fingerprint=b->>'fingerprint',last_evaluated_at=at_time,evaluations=o.evaluations,
  next_wake_at=case when next_state in ('waiting','review_required') then at_time+interval '15 minutes' else null end where id=o.id returning * into o;
 insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,'evaluated',o.version,o.reason);
 return o;
end $$;

create or replace function public.ambassadors_relationship_workspace(p_org text,p_actor text,p_customer text) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; b jsonb; active_proposal jsonb; history jsonb; result jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
 if to_regprocedure('ambassadors_local_relationship_knowledge.retrieval(text,text,jsonb,text)') is not null then
  b:=b||jsonb_build_object('retrieval',ambassadors_local_relationship_knowledge.retrieval(p_org,p_customer,b,null));
 end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=p_customer order by created_at desc,id desc limit 1;
 if o.id is not null then
  select ambassadors_local_relationship_objectives.proposal_json(p,
   o.state in ('waiting','review_required') and o.deadline_at>(b->>'asOf')::timestamptz and o.evaluations<2880 and ambassadors_local_relationship_objectives.proposal_current(p,b))
   into active_proposal from ambassadors_local_relationship_objectives.proposals p where p.objective_id=o.id and p.state='pending';
 end if;
 select coalesce(jsonb_agg(item order by created_at desc,id desc),'[]'::jsonb) into history from (
  select p.id,p.created_at,ambassadors_local_relationship_objectives.proposal_json(p,
   p.state<>'pending' or (o.id=p.objective_id and o.state in ('waiting','review_required') and o.deadline_at>(b->>'asOf')::timestamptz and o.evaluations<2880 and ambassadors_local_relationship_objectives.proposal_current(p,b))) item
  from ambassadors_local_relationship_objectives.proposals p where p.org_id=p_org and p.customer_id=p_customer order by p.created_at desc,p.id desc limit 20) rows;
 result:=jsonb_build_object('customerId',p_customer,'brain',b,'objective',case when o.id is null then null else ambassadors_local_relationship_objectives.objective_json(o) end,
  'runtime',jsonb_build_object('enabled',false,'lastWorkerCheckAt',(select last_check_at from ambassadors_local_relationship_objectives.worker_state where id)),
  'proposal',active_proposal,'history',history,'historyLimit',20);
 if o.id is not null and to_regprocedure('public.ambassadors_relationship_planner_get(text,text,text,uuid)') is not null then
  result:=result||jsonb_build_object('planner',public.ambassadors_relationship_planner_get(p_org,p_actor,p_customer,o.id));
 end if;
 return result;
end $$;

create or replace function public.ambassadors_relationship_command(p_org text,p_actor text,p_customer text,p_action text,p_objective uuid,p_expected_version integer,p_proposal uuid,p_key text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives; prior ambassadors_local_relationship_objectives.commands; proposal ambassadors_local_relationship_objectives.proposals;
 fingerprint text; result jsonb; at_time timestamptz:=clock_timestamp();b jsonb;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_action is null or p_action not in ('start','check','pause','resume','stop','reviewed','dismissed') or p_key is null or length(p_key) not between 8 and 160
  or (p_action='start' and (p_objective is not null or p_expected_version is not null or p_proposal is not null))
  or (p_action<>'start' and (p_objective is null or p_expected_version is null or p_expected_version<1))
  or (p_action in ('reviewed','dismissed') and p_proposal is null) or (p_action not in ('reviewed','dismissed') and p_proposal is not null) then raise exception 'INVALID_INPUT';end if;
 fingerprint:=encode(public.digest(jsonb_build_array(p_customer,p_action,p_objective,p_expected_version,p_proposal)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_org||':'||p_actor||':'||p_key,0));
 select * into prior from ambassadors_local_relationship_objectives.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if prior.fingerprint<>fingerprint then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if p_action='start' then
  at_time:=clock_timestamp();
  if exists(select 1 from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=p_customer and state in ('waiting','review_required','paused')) then raise exception 'CONFLICT';end if;
  if not (select consented from public.customers where id=p_customer and org_id=p_org) then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_relationship_objectives.objectives(org_id,customer_id,state,reason,deadline_at,next_wake_at)
   values(p_org,p_customer,'waiting','Scheduled to observe canonical purchases and supported issues. No messages or operational actions are authorized.',at_time+interval '2592000 seconds',at_time) returning * into o;
 else
  select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if o.version<>p_expected_version then raise exception 'CONFLICT';end if;
  at_time:=clock_timestamp();
  if p_action='check' then
   if o.state not in ('waiting','review_required') then raise exception 'CONFLICT';end if;
   o:=ambassadors_local_relationship_objectives.evaluate(o.id,p_actor);
  elsif p_action in ('reviewed','dismissed') then
   if o.state<>'review_required' or o.deadline_at<=at_time or o.evaluations>=2880 then raise exception 'CONFLICT';end if;
   select * into proposal from ambassadors_local_relationship_objectives.proposals where id=p_proposal and objective_id=o.id and state='pending' for update;
   b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
   if proposal.id is null or not ambassadors_local_relationship_objectives.proposal_current(proposal,b) then raise exception 'CONFLICT';end if;
   update ambassadors_local_relationship_objectives.proposals set state=p_action,decided_at=at_time,decided_by=p_actor where id=proposal.id;
   update ambassadors_local_relationship_objectives.objectives set state='waiting',version=version+1,next_wake_at=at_time+interval '15 minutes',
    reason='The proposal was '||p_action||' by staff. No message, purchase, recovery offer, or operational approval was executed.' where id=o.id returning * into o;
  else
   if o.state not in ('waiting','review_required','paused') or (p_action='resume' and o.state<>'paused') or (p_action='pause' and o.state='paused') then raise exception 'CONFLICT';end if;
   if p_action='resume' and (o.deadline_at<=at_time or o.evaluations>=2880 or not (select consented from public.customers where id=p_customer and org_id=p_org)) then raise exception 'CONFLICT';end if;
   update ambassadors_local_relationship_objectives.objectives set state=case p_action when 'pause' then 'paused' when 'stop' then 'stopped' else 'waiting' end,
    version=version+1,next_wake_at=case when p_action='resume' then at_time else null end,
    reason=case p_action when 'pause' then 'Observation is paused by staff. The original deadline and check budget remain in force.' when 'stop' then 'Observation was stopped by staff. No future checks will run.' else 'Observation resumed within its original deadline and check budget.' end where id=o.id returning * into o;
   if p_action='stop' then update ambassadors_local_relationship_objectives.proposals set state='superseded',decided_at=at_time,decided_by=p_actor where objective_id=o.id and state='pending';end if;
  end if;
 end if;
 result:=jsonb_build_object('id',gen_random_uuid(),'action',p_action,'objectiveId',o.id,'customerId',p_customer,'actorId',p_actor,'idempotencyKey',p_key,'version',o.version,'createdAt',at_time);
 insert into ambassadors_local_relationship_objectives.commands(org_id,actor_id,idempotency_key,fingerprint,objective_id,receipt) values(p_org,p_actor,p_key,fingerprint,o.id,result);
 if p_action<>'check' then insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,p_action,o.version,o.reason);end if;
 return result;
end $$;

create or replace function public.ambassadors_relationship_due_tick(p_org text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare customer_key text;o ambassadors_local_relationship_objectives.objectives;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 update ambassadors_local_relationship_objectives.worker_state set last_check_at=clock_timestamp() where id;
 -- Match the customer-before-objective lock order of staff commands and commerce.
 select c.id into customer_key from public.customers c where c.org_id=p_org and exists(
  select 1 from ambassadors_local_relationship_objectives.objectives x where x.org_id=p_org and x.customer_id=c.id and x.state in ('waiting','review_required') and x.next_wake_at<=clock_timestamp())
  order by c.id for update of c skip locked limit 1;
 if customer_key is null then return jsonb_build_object('processed',false);end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where org_id=p_org and customer_id=customer_key and state in ('waiting','review_required') and next_wake_at<=clock_timestamp() for update skip locked;
 if o.id is null then return jsonb_build_object('processed',false);end if;
 o:=ambassadors_local_relationship_objectives.evaluate(o.id,'relationship_worker');
 return jsonb_build_object('processed',true,'objectiveId',o.id,'state',o.state);
end $$;

revoke all on all functions in schema ambassadors_local_relationship_objectives from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_objectives to service_role;
revoke all on function public.ambassadors_relationship_workspace(text,text,text),public.ambassadors_relationship_command(text,text,text,text,uuid,integer,uuid,text),public.ambassadors_relationship_due_tick(text) from public,anon,authenticated;
grant execute on function public.ambassadors_relationship_workspace(text,text,text),public.ambassadors_relationship_command(text,text,text,text,uuid,integer,uuid,text),public.ambassadors_relationship_due_tick(text) to service_role;
notify pgrst,'reload schema';
commit;
