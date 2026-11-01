-- Opt-in, bounded model planning. Provider I/O is performed only by the server worker.
begin;
do $$ begin
 if current_database() not in ('ambassadors_demo_20261028','ambassadors_skincare_demo','ambassadors_relationship_agent_test','ambassadors_relationship_planner_test','ambassadors_relationship_knowledge_test')
  or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
  or (current_database() in ('ambassadors_relationship_agent_test','ambassadors_relationship_planner_test','ambassadors_relationship_knowledge_test') and inet_server_port() is distinct from 54329) then raise exception 'Relationship planning requires an isolated loopback demo database';end if;
end $$;
create schema if not exists ambassadors_local_relationship_planning;
revoke all on schema ambassadors_local_relationship_planning from public,anon,authenticated;
grant usage on schema ambassadors_local_relationship_planning to service_role;
alter table ambassadors_local_relationship_objectives.objectives add column if not exists planner_mode text not null default 'deterministic' check(planner_mode in ('deterministic','model_assisted'));
alter table ambassadors_local_relationship_objectives.objectives add column if not exists planner_epoch integer not null default 0;
create table if not exists ambassadors_local_relationship_planning.config(id boolean primary key default true check(id),enabled boolean not null default false);
insert into ambassadors_local_relationship_planning.config(id) values(true) on conflict do nothing;
create table if not exists ambassadors_local_relationship_planning.attempts(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 org_id text not null,customer_id text not null,epoch integer not null,fingerprint text not null,bundle jsonb not null,brain_fingerprint text not null,
 status text not null check(status in ('reserved','counting','generating','applied','waiting','unknown','failed','invalid','stale')),
 owner uuid,fence bigint not null default 0,lease_until timestamptz,count_started boolean not null default false,generation_started boolean not null default false,
 input_tokens_counted integer,input_tokens_known integer,output_tokens_known integer,provider_response_id text,model text,
 tokens_reserved integer not null default 6600,cost_reserved integer not null default 7200,cost_known integer not null default 0,
 envelope jsonb,error_code text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(objective_id,fingerprint),check(tokens_reserved>=0 and cost_reserved>=0 and cost_known>=0)
);
create unique index if not exists relationship_unique_provider_response on ambassadors_local_relationship_planning.attempts(provider_response_id) where provider_response_id is not null;
create unique index if not exists relationship_one_live_attempt on ambassadors_local_relationship_planning.attempts(objective_id) where status in ('reserved','counting','generating');
create table if not exists ambassadors_local_relationship_planning.plans(
 id uuid primary key default gen_random_uuid(),objective_id uuid not null references ambassadors_local_relationship_objectives.objectives(id) on delete cascade,
 attempt_id uuid not null unique references ambassadors_local_relationship_planning.attempts(id) on delete cascade,revision integer not null,body jsonb not null,created_at timestamptz not null default clock_timestamp(),unique(objective_id,revision)
);
do $$ declare t text;begin
 foreach t in array array['config','attempts','plans'] loop
  execute format('alter table ambassadors_local_relationship_planning.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_relationship_planning.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_relationship_planning.%I to service_role',t);
  if t<>'plans' then execute format('grant update on ambassadors_local_relationship_planning.%I to service_role',t);end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_relationship_planning' and tablename=t and policyname='service_only') then execute format('create policy service_only on ambassadors_local_relationship_planning.%I for all to service_role using(true) with check(true)',t);end if;
 end loop;
end $$;
drop trigger if exists relationship_plans_immutable on ambassadors_local_relationship_planning.plans;
create trigger relationship_plans_immutable before update or delete on ambassadors_local_relationship_planning.plans for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_relationship_planning.epoch_guard() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if new.planner_mode<>old.planner_mode or (new.state<>old.state and (new.state in ('paused','stopped','expired','budget_exhausted','consent_withdrawn') or old.state='paused')) then new.planner_epoch:=old.planner_epoch+1;
 elsif new.planner_epoch<>old.planner_epoch then raise exception 'CONFLICT';end if;
 return new;
end $$;
drop trigger if exists relationship_planning_epoch on ambassadors_local_relationship_objectives.objectives;
create trigger relationship_planning_epoch before update on ambassadors_local_relationship_objectives.objectives for each row execute function ambassadors_local_relationship_planning.epoch_guard();

-- Only relevant public context and the highest unseen eligible class enter a model request.
create or replace function ambassadors_local_relationship_planning.bundle(o ambassadors_local_relationship_objectives.objectives,b jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare rows jsonb;candidate jsonb;items jsonb:='[]';evidence jsonb;provenance jsonb;refs jsonb;facts jsonb;source_fact jsonb;i integer:=0;workflow jsonb;result jsonb;
begin
 select coalesce(jsonb_agg(c order by c->'source'->>'id'),'[]') into rows from ambassadors_local_relationship_objectives.candidates(b,o.org_id,o.customer_id) c
 where not exists(select 1 from ambassadors_local_relationship_objectives.proposals p where p.objective_id=o.id and p.kind=c->>'kind' and p.source_kind=c->'source'->>'kind' and p.source_id=c->'source'->>'id' and p.source_revision=c->'source'->>'revision');
 select coalesce(jsonb_agg(c order by c->'source'->>'id'),'[]') into rows from jsonb_array_elements(rows) c where
  case c->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end=(select min(case x->>'kind' when 'fulfillment_review' then 1 when 'delivery_recovery_review' then 2 else 3 end) from jsonb_array_elements(rows) x);
 facts:=jsonb_build_object('segment',b->'customer'->'profile'->'segment','preferredStyles',b->'customer'->'profile'->'preferredStyles','preferredColors',b->'customer'->'profile'->'preferredColors','budgetCents',b->'customer'->'profile'->'budgetCents',
  'routineInterests',coalesce(b->'customer'->'profile'->'beauty'->'routineInterests','[]'),'productPreferences',coalesce(b->'customer'->'profile'->'beauty'->'productPreferences','[]'),'messagePreference',b->'customer'->'messagePreference');
 evidence:=jsonb_build_array(jsonb_build_object('ref','profile_1','kind','profile','facts',facts));
 provenance:=jsonb_build_array(jsonb_build_object('ref','profile_1','kind','profile','sourceId',o.customer_id,'revision',b->'customer'->>'profileRevision','observedAt',b->>'asOf'));
 for candidate in select * from jsonb_array_elements(rows) loop
  i:=i+1;refs:=jsonb_build_array('profile_1','source_'||i);
  if candidate->'source'->>'kind'='purchase' then
   select p into source_fact from jsonb_array_elements(b->'purchases') p where p->>'id'=candidate->'source'->>'id';
   source_fact:=source_fact-'id'-'productId';
  else
   select issue_row||jsonb_build_object('productName',p.name,'productCategory',p.category) into source_fact from jsonb_array_elements(b->'issues') issue_row left join public.products p on p.id=issue_row->>'productId' and p.org_id=o.org_id where issue_row->>'id'=candidate->'source'->>'id';
   source_fact:=source_fact-'id'-'purchaseId'-'productId'-'revision';
  end if;
  evidence:=evidence||jsonb_build_array(jsonb_build_object('ref','source_'||i,'kind',candidate->'source'->>'kind','facts',source_fact));
  provenance:=provenance||jsonb_build_array(jsonb_build_object('ref','source_'||i,'kind',candidate->'source'->>'kind','sourceId',candidate->'source'->>'id','revision',candidate->'source'->>'revision','observedAt',b->>'asOf'));
  if candidate->>'kind'='post_purchase_check_in' then
   select w into workflow from jsonb_array_elements(b->'business'->'workflows') w where w->>'id'='personalized_followup';
   refs:=refs||jsonb_build_array('workflow_'||i);
   evidence:=evidence||jsonb_build_array(jsonb_build_object('ref','workflow_'||i,'kind','workflow','facts',jsonb_build_object('name','Post-purchase care','enabled',workflow->'enabled')));
   provenance:=provenance||jsonb_build_array(jsonb_build_object('ref','workflow_'||i,'kind','workflow','sourceId',workflow->>'id','revision',workflow->>'revision','observedAt',b->>'asOf'));
  end if;
  items:=items||jsonb_build_array(candidate||jsonb_build_object('ref','candidate_'||i,'evidenceRefs',refs));
 end loop;
 result:=jsonb_build_object('candidates',items,'evidence',provenance,'input',jsonb_build_object('allowWait',coalesce(rows->0->>'kind'='post_purchase_check_in',false),'evidence',evidence,
  'candidates',coalesce((select jsonb_agg(jsonb_build_object('ref',c->>'ref','kind',c->>'kind','evidenceRefs',c->'evidenceRefs') order by c->>'ref') from jsonb_array_elements(items) c),'[]')));
 if to_regprocedure('ambassadors_local_relationship_knowledge.augment_bundle(ambassadors_local_relationship_objectives.objectives,jsonb,jsonb)') is not null then
  return ambassadors_local_relationship_knowledge.augment_bundle(o,b,result);
 end if;
 return result;
end $$;
create or replace function ambassadors_local_relationship_planning.fingerprint(bundle jsonb) returns text language sql immutable security invoker set search_path=pg_catalog,public as $$
 select encode(public.digest(jsonb_build_array('care-planner-v1',bundle->'input',(select coalesce(jsonb_agg(c->'source' order by c->>'ref'),'[]') from jsonb_array_elements(bundle->'candidates') c),bundle->'retrieval'->>'fingerprint')::text,'sha256'),'hex');
$$;
create or replace function ambassadors_local_relationship_planning.attempt_json(a ambassadors_local_relationship_planning.attempts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',a.id,'objectiveId',a.objective_id,'customerId',a.customer_id,'status',a.status,'createdAt',a.created_at,'updatedAt',a.updated_at,'errorCode',a.error_code,
  'inputTokensCounted',a.input_tokens_counted,'providerResponseId',a.provider_response_id,'model',a.model,'inputTokensKnown',a.input_tokens_known,'outputTokensKnown',a.output_tokens_known);
$$;
create or replace function ambassadors_local_relationship_planning.claim_json(a ambassadors_local_relationship_planning.attempts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',a.id,'owner',a.owner,'fence',a.fence,'objectiveId',a.objective_id,'customerId',a.customer_id,'input',a.bundle->'input','status',a.status,'countStarted',a.count_started,'generationStarted',a.generation_started,'inputTokensCounted',a.input_tokens_counted,'envelope',a.envelope);
$$;
create or replace function ambassadors_local_relationship_planning.applicable(a ambassadors_local_relationship_planning.attempts) returns boolean language plpgsql stable security invoker set search_path=pg_catalog as $$
declare o ambassadors_local_relationship_objectives.objectives;b jsonb;begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=a.objective_id;
 if o.id is null or o.planner_mode<>'model_assisted' or o.planner_epoch<>a.epoch or o.state not in ('waiting','review_required') or o.deadline_at<=clock_timestamp() or o.evaluations>=2880
  or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) then return false;end if;
 b:=ambassadors_local_relationship_objectives.brain(o.org_id,o.customer_id);
 return ambassadors_local_relationship_planning.fingerprint(ambassadors_local_relationship_planning.bundle(o,b))=a.fingerprint
  and not exists(select 1 from ambassadors_local_relationship_objectives.proposals p where p.objective_id=o.id and p.state='pending');
end $$;

create or replace function ambassadors_local_relationship_planning.reserve(p_objective uuid,b jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives;a ambassadors_local_relationship_planning.attempts;bundle jsonb;fp text;turns integer;tokens bigint;cost bigint;
begin
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective;
 if o.planner_mode<>'model_assisted' or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) then return jsonb_build_object('handled',false);end if;
 select * into a from ambassadors_local_relationship_planning.attempts where objective_id=o.id and status in ('reserved','counting','generating','unknown') order by created_at desc limit 1;
 if a.id is not null then return jsonb_build_object('handled',true,'reason',case when a.status='unknown' then 'The model planning result is uncertain. Further model calls are blocked; a Manager can choose deterministic care rules.' else 'A bounded model planning attempt is pending. No care proposal has been chosen yet.' end);end if;
 bundle:=ambassadors_local_relationship_planning.bundle(o,b);fp:=ambassadors_local_relationship_planning.fingerprint(bundle);
 if jsonb_array_length(bundle->'candidates')=0 then return jsonb_build_object('handled',false);end if;
 select * into a from ambassadors_local_relationship_planning.attempts where objective_id=o.id and fingerprint=fp;
 if a.id is not null then return jsonb_build_object('handled',a.status='waiting','reason','The model chose to wait for materially new evidence. No repeated model call is needed.');end if;
 select count(*),coalesce(sum(coalesce(input_tokens_known,0)+coalesce(output_tokens_known,0)+tokens_reserved),0),coalesce(sum(cost_known+cost_reserved),0) into turns,tokens,cost from ambassadors_local_relationship_planning.attempts where objective_id=o.id;
 if turns>=4 or tokens+6600>26400 or cost+7200>30000 then return jsonb_build_object('handled',false);end if;
 insert into ambassadors_local_relationship_planning.attempts(objective_id,org_id,customer_id,epoch,fingerprint,bundle,brain_fingerprint,status)
  values(o.id,o.org_id,o.customer_id,o.planner_epoch,fp,bundle,b->>'fingerprint','reserved');
 return jsonb_build_object('handled',true,'reason','A bounded model planning attempt is reserved. The model will select an eligible next step before any proposal is saved.');
end $$;

create or replace function public.ambassadors_relationship_planner_configure(p_enabled boolean) returns void language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_enabled is null then raise exception 'INVALID_INPUT';end if;
 update ambassadors_local_relationship_planning.config set enabled=p_enabled where id;
end $$;
create or replace function public.ambassadors_relationship_planner_mode(p_org text,p_actor text,p_customer text,p_objective uuid,p_expected_version integer,p_mode text,p_key text,p_runtime_enabled boolean default true) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o ambassadors_local_relationship_objectives.objectives;prior ambassadors_local_relationship_objectives.commands;fp text;result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_mode is null or p_mode not in ('deterministic','model_assisted') or p_objective is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(jsonb_build_array(p_customer,'planner_mode',p_objective,p_expected_version,p_mode)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_org||':'||p_actor||':'||p_key,0));
 select * into prior from ambassadors_local_relationship_objectives.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if prior.fingerprint<>fp then raise exception 'CONFLICT';end if;return prior.receipt;end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org for update;if not found then raise exception 'NOT_FOUND';end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if o.version<>p_expected_version or o.state not in ('waiting','review_required','paused') or o.deadline_at<=clock_timestamp() then raise exception 'CONFLICT';end if;
 if p_mode='model_assisted' and (not coalesce(p_runtime_enabled,false) or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) or not (select consented from public.customers where id=p_customer and org_id=p_org)) then raise exception 'NOT_CONFIGURED';end if;
 update ambassadors_local_relationship_objectives.objectives set planner_mode=p_mode,version=version+1,
  reason=case when p_mode='model_assisted' then 'A Manager enabled bounded model planning. Existing care work and all operational approvals remain in force.' else 'A Manager selected deterministic care rules. Saved model receipts and budgets are preserved.' end,
  next_wake_at=case when state in ('waiting','review_required') then clock_timestamp() else null end where id=o.id returning * into o;
 update ambassadors_local_relationship_planning.attempts set status='stale',tokens_reserved=0,cost_reserved=0,error_code='MODE_CHANGED',updated_at=clock_timestamp()
  where objective_id=o.id and status='reserved';
 result:=jsonb_build_object('id',gen_random_uuid(),'action','planner_mode','mode',p_mode,'objectiveId',o.id,'customerId',p_customer,'actorId',p_actor,'idempotencyKey',p_key,'version',o.version,'createdAt',clock_timestamp());
 insert into ambassadors_local_relationship_objectives.commands(org_id,actor_id,idempotency_key,fingerprint,objective_id,receipt) values(p_org,p_actor,p_key,fp,o.id,result);
 insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,p_actor,'planner_mode',o.version,o.reason);
 return result;
end $$;
create or replace function ambassadors_local_relationship_planning.lock_attempt(p_id uuid,p_owner uuid,p_fence bigint) returns ambassadors_local_relationship_planning.attempts language plpgsql security invoker set search_path=pg_catalog as $$
declare a ambassadors_local_relationship_planning.attempts;begin
 perform 1 from public.customers c where c.id=(select customer_id from ambassadors_local_relationship_planning.attempts where id=p_id) for update;
 perform 1 from ambassadors_local_relationship_objectives.objectives o where o.id=(select objective_id from ambassadors_local_relationship_planning.attempts where id=p_id) for update;
 select * into a from ambassadors_local_relationship_planning.attempts where id=p_id for update;
 if a.id is null or p_owner is null or a.owner is distinct from p_owner or p_fence is null or a.fence<>p_fence then raise exception 'CONFLICT';end if;
 return a;
end $$;
create or replace function public.ambassadors_relationship_planning_claim(p_owner uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare customer_key text;a ambassadors_local_relationship_planning.attempts;begin
 if p_owner is null then raise exception 'INVALID_INPUT';end if;
 -- A claim schedules work only. Provider phases and application acquire the knowledge fence and recheck.
 select c.id into customer_key from public.customers c where c.org_id='northline' and exists(select 1 from ambassadors_local_relationship_planning.attempts x where x.customer_id=c.id and x.org_id=c.org_id
  and ((x.status='reserved' and (x.owner is null or x.lease_until<=clock_timestamp())) or (x.status in ('counting','generating','unknown') and x.lease_until<=clock_timestamp() and (x.status<>'unknown' or (x.envelope is not null and ((x.input_tokens_known is not null and x.output_tokens_known is not null) or x.envelope->>'errorCode'='PROVIDER_REJECTED')))))) order by c.id for update of c skip locked limit 1;
 if customer_key is null then return null;end if;
 perform 1 from ambassadors_local_relationship_objectives.objectives o where o.customer_id=customer_key and o.id in (select objective_id from ambassadors_local_relationship_planning.attempts where customer_id=customer_key and status in ('reserved','counting','generating','unknown')) for update;
 select * into a from ambassadors_local_relationship_planning.attempts where customer_id=customer_key and ((status='reserved' and (owner is null or lease_until<=clock_timestamp())) or (status in ('counting','generating','unknown') and lease_until<=clock_timestamp() and (status<>'unknown' or (envelope is not null and ((input_tokens_known is not null and output_tokens_known is not null) or envelope->>'errorCode'='PROVIDER_REJECTED'))))) order by created_at,id for update limit 1;
 if a.status in ('counting','generating','unknown') and not (
   (a.status='counting' and a.input_tokens_counted is not null and not a.generation_started)
   or (a.envelope is not null and ((a.input_tokens_known is not null and a.output_tokens_known is not null) or a.envelope->>'errorCode'='PROVIDER_REJECTED'))) then
  update ambassadors_local_relationship_planning.attempts set status='unknown',error_code='LEASE_EXPIRED_PROVIDER_STEP',updated_at=clock_timestamp() where id=a.id;return null;
 end if;
 if a.envelope is null and not ambassadors_local_relationship_planning.applicable(a) then
  update ambassadors_local_relationship_planning.attempts set status='stale',tokens_reserved=0,cost_reserved=0,error_code='CONTEXT_CHANGED',updated_at=clock_timestamp() where id=a.id;return null;
 end if;
 update ambassadors_local_relationship_planning.attempts set owner=p_owner,fence=fence+1,lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=a.id returning * into a;
 return ambassadors_local_relationship_planning.claim_json(a);
end $$;
create or replace function public.ambassadors_relationship_planning_step(p_id uuid,p_owner uuid,p_fence bigint,p_step text,p_count integer default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare a ambassadors_local_relationship_planning.attempts;requests integer;begin
 if p_step is distinct from 'counted' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if to_regprocedure('ambassadors_local_relationship_knowledge.planning_fence(text)') is not null then perform ambassadors_local_relationship_knowledge.planning_fence('northline');end if;
 end if;
 a:=ambassadors_local_relationship_planning.lock_attempt(p_id,p_owner,p_fence);
 if p_step='counted' then
  if a.status<>'counting' then raise exception 'CONFLICT';end if;
  if p_count is null or p_count<=0 then raise exception 'INVALID_INPUT';end if;
  update ambassadors_local_relationship_planning.attempts set input_tokens_counted=p_count,
   status=case when p_count>6000 then 'failed' else status end,tokens_reserved=case when p_count>6000 then 0 else p_count+600 end,
   cost_reserved=case when p_count>6000 then 0 else ceil(p_count*0.75)::integer+2700 end,error_code=case when p_count>6000 then 'INPUT_TOKEN_LIMIT' else null end,updated_at=clock_timestamp() where id=a.id returning * into a;
  if a.status='failed' then return null;end if;
  return ambassadors_local_relationship_planning.claim_json(a);
 end if;
 if p_step is null or p_step not in ('counting','generating') or (p_step='counting' and a.status<>'reserved') or (p_step='generating' and (a.status<>'counting' or a.input_tokens_counted is null or a.input_tokens_counted>6000)) then raise exception 'CONFLICT';end if;
 if a.lease_until<=clock_timestamp() or not ambassadors_local_relationship_planning.applicable(a) then
  update ambassadors_local_relationship_planning.attempts set status='stale',tokens_reserved=0,cost_reserved=0,error_code='CONTEXT_CHANGED',updated_at=clock_timestamp() where id=a.id;return null;
 end if;
 select count(*) into requests from ambassadors_local_relationship_planning.attempts where objective_id=a.objective_id and (case when p_step='counting' then count_started else generation_started end);
 if requests>=4 then raise exception 'CONFLICT';end if;
 update ambassadors_local_relationship_planning.attempts set status=p_step,count_started=count_started or p_step='counting',generation_started=generation_started or p_step='generating',updated_at=clock_timestamp() where id=a.id returning * into a;
 return ambassadors_local_relationship_planning.claim_json(a);
end $$;

-- Historical evidence can settle after lease/mode loss; application is separately fenced.
create or replace function public.ambassadors_relationship_planning_record(p_id uuid,p_owner uuid,p_fence bigint,p_envelope jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare a ambassadors_local_relationship_planning.attempts;input_n integer;output_n integer;known boolean;begin
 a:=ambassadors_local_relationship_planning.lock_attempt(p_id,p_owner,p_fence);
 if not a.generation_started or p_envelope is null or jsonb_typeof(p_envelope)<>'object' then raise exception 'CONFLICT';end if;
 if a.envelope is not null then if a.envelope<>p_envelope then raise exception 'CONFLICT';end if;return ambassadors_local_relationship_planning.attempt_json(a);end if;
 input_n:=(p_envelope->>'inputTokensKnown')::integer;output_n:=(p_envelope->>'outputTokensKnown')::integer;
 known:=input_n is not null and input_n>=0 and output_n is not null and output_n>=0;
 update ambassadors_local_relationship_planning.attempts set envelope=p_envelope,provider_response_id=p_envelope->>'providerResponseId',model=p_envelope->>'model',
  input_tokens_known=case when input_n>=0 then input_n else null end,output_tokens_known=case when output_n>=0 then output_n else null end,
  tokens_reserved=case when known or p_envelope->>'errorCode'='PROVIDER_REJECTED' then 0 else tokens_reserved end,
  cost_reserved=case when known or p_envelope->>'errorCode'='PROVIDER_REJECTED' then 0 else cost_reserved end,
  cost_known=ceil(coalesce(greatest(input_n,0),0)*0.75+coalesce(greatest(output_n,0),0)*4.5)::integer,updated_at=clock_timestamp() where id=a.id returning * into a;
 return ambassadors_local_relationship_planning.attempt_json(a);
end $$;
create or replace function public.ambassadors_relationship_planning_finish(p_id uuid,p_owner uuid,p_fence bigint,p_status text,p_decision jsonb default null,p_error text default null) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare a ambassadors_local_relationship_planning.attempts;o ambassadors_local_relationship_objectives.objectives;b jsonb;c jsonb;refs jsonb;current_ok boolean;proposal_id uuid;plan_id uuid:=gen_random_uuid();prior_plan uuid;revision_n integer;body jsonb;summary text;policy_reason text;next_time timestamptz;raw_choice jsonb;
begin
 if p_status is null or p_status not in ('apply','unknown','failed','invalid') or coalesce(length(p_error),0)>80 then raise exception 'INVALID_INPUT';end if;
 select * into a from ambassadors_local_relationship_planning.attempts where id=p_id and owner=p_owner and fence=p_fence;
 if a.status in ('applied','waiting','failed','invalid','stale') then return ambassadors_local_relationship_planning.attempt_json(a);end if;
 if p_status='apply' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if to_regprocedure('ambassadors_local_relationship_knowledge.planning_fence(text)') is not null then perform ambassadors_local_relationship_knowledge.planning_fence('northline');end if;
 end if;
 a:=ambassadors_local_relationship_planning.lock_attempt(p_id,p_owner,p_fence);
 if a.status in ('applied','waiting','failed','invalid','stale') then return ambassadors_local_relationship_planning.attempt_json(a);end if;
 if p_status<>'apply' then
  update ambassadors_local_relationship_planning.attempts set status=p_status,error_code=p_error,
   tokens_reserved=case when p_status='failed' and not generation_started then 0 else tokens_reserved end,
   cost_reserved=case when p_status='failed' and not generation_started then 0 else cost_reserved end,updated_at=clock_timestamp() where id=a.id returning * into a;
  return ambassadors_local_relationship_planning.attempt_json(a);
 end if;
 if not a.generation_started or a.envelope is null or a.envelope->>'errorCode' is not null or a.model is distinct from 'gpt-5.4-mini-2026-03-17' or a.provider_response_id is null or a.input_tokens_known is null or a.output_tokens_known is null or a.input_tokens_known>6000 or a.output_tokens_known>600 then raise exception 'CONFLICT';end if;
 if p_decision is null or jsonb_typeof(p_decision)<>'object' or jsonb_typeof(p_decision->'evidenceRefs')<>'array' or jsonb_array_length(p_decision->'evidenceRefs')=0
  or exists(select 1 from jsonb_array_elements_text(p_decision->'evidenceRefs') ref where not exists(select 1 from jsonb_array_elements(a.bundle->'evidence') e where e->>'ref'=ref))
  or (select count(*)<>count(distinct value) from jsonb_array_elements_text(p_decision->'evidenceRefs')) then raise exception 'INVALID_INPUT';end if;
 raw_choice:=jsonb_strip_nulls(a.envelope->'rawDecision');
 if raw_choice is null or jsonb_typeof(raw_choice)<>'object' or (select count(*) from jsonb_object_keys(p_decision))<>3
  or raw_choice-'evidenceRefs' is distinct from p_decision-'evidenceRefs' or jsonb_typeof(raw_choice->'evidenceRefs') is distinct from 'array'
  or ((raw_choice->'evidenceRefs') @> (p_decision->'evidenceRefs')) is not true or ((p_decision->'evidenceRefs') @> (raw_choice->'evidenceRefs')) is not true then raise exception 'INVALID_INPUT';end if;
 if p_decision->>'capability'='propose_care' then
  select x into c from jsonb_array_elements(a.bundle->'candidates') x where x->>'ref'=p_decision->>'candidateRef';
  if c is null or ((p_decision->'evidenceRefs') @> (c->'evidenceRefs')) is not true or ((c->'evidenceRefs') @> (p_decision->'evidenceRefs')) is not true then raise exception 'INVALID_INPUT';end if;
 elsif p_decision->>'capability'='wait' then
  if not (a.bundle->'input'->>'allowWait')::boolean or p_decision->>'reasonCode' not in ('await_new_evidence','no_suitable_candidate') then raise exception 'INVALID_INPUT';end if;
 else raise exception 'INVALID_INPUT';end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=a.objective_id;
 b:=ambassadors_local_relationship_objectives.brain(a.org_id,a.customer_id);
 current_ok:=a.lease_until>clock_timestamp() and ambassadors_local_relationship_planning.applicable(a);
 if current_ok and p_decision->>'capability'='propose_care' then
  insert into ambassadors_local_relationship_objectives.proposals(objective_id,org_id,customer_id,kind,title,rationale,source_kind,source_id,source_revision,evidence)
   values(o.id,o.org_id,o.customer_id,c->>'kind',c->>'title',c->>'rationale',c->'source'->>'kind',c->'source'->>'id',c->'source'->>'revision',c->'evidence') returning id into proposal_id;
 end if;
 next_time:=case when current_ok then clock_timestamp()+interval '900 seconds' else null end;
 summary:=case when c is not null then 'The model selected: '||(c->>'title')||'. This is a proposal for staff review.' else 'The model selected a wait for materially new evidence before proposing optional care.' end;
 policy_reason:=case when not current_ok then 'The saved model choice no longer has current application authority. No care proposal was created.' when c is not null then 'Current source evidence, permissions and care eligibility permit this review proposal. Operational approvals remain separate.' else 'Optional post-purchase care may wait. The observer will check again without repeating this unchanged model input.' end;
 select id,revision+1 into prior_plan,revision_n from ambassadors_local_relationship_planning.plans where objective_id=o.id order by revision desc limit 1;
 refs:=coalesce((select jsonb_agg(e order by e->>'ref') from jsonb_array_elements(a.bundle->'evidence') e where p_decision->'evidenceRefs' ? (e->>'ref')),'[]');
 body:=jsonb_build_object('id',plan_id,'attemptId',a.id,'objectiveId',o.id,'customerId',a.customer_id,'revision',coalesce(revision_n,1),'supersedesId',prior_plan,
  'brainFingerprint',a.brain_fingerprint,'summary',summary,
  'decision',case when c is not null then jsonb_build_object('capability','propose_care','kind',c->>'kind','source',c->'source') else jsonb_build_object('capability','wait','reasonCode',p_decision->>'reasonCode') end,
  'evidence',refs,'steps',jsonb_build_array(jsonb_build_object('label',case when c is not null then c->>'title' else 'Wait for new relationship evidence' end,'status',case when c is not null then 'proposed' else 'waiting' end)),
  'policy',jsonb_build_object('status',case when not current_ok then 'blocked' when c is not null then 'allowed' else 'waiting' end,'reason',policy_reason),
  'applicability',case when current_ok then 'current' else 'stale' end,'proposalId',proposal_id,'createdAt',clock_timestamp(),'nextWakeAt',next_time);
 if a.bundle ? 'retrieval' then body:=body||jsonb_build_object('retrieval',a.bundle->'retrieval');end if;
 insert into ambassadors_local_relationship_planning.plans(id,objective_id,attempt_id,revision,body) values(plan_id,o.id,a.id,coalesce(revision_n,1),body);
 update ambassadors_local_relationship_planning.attempts set status=case when not current_ok then 'stale' when c is null then 'waiting' else 'applied' end,
  error_code=case when not current_ok then 'CONTEXT_CHANGED' else null end,updated_at=clock_timestamp() where id=a.id returning * into a;
 if current_ok then
  update ambassadors_local_relationship_objectives.objectives set state=case when c is null then 'waiting' else 'review_required' end,version=version+1,
   reason=policy_reason,next_wake_at=next_time,last_brain_fingerprint=b->>'fingerprint' where id=o.id returning * into o;
  insert into ambassadors_local_relationship_objectives.audit(objective_id,actor_id,event_type,version,reason) values(o.id,'relationship_planner','model_plan_applied',o.version,policy_reason);
 end if;
 return ambassadors_local_relationship_planning.attempt_json(a);
end $$;

create or replace function public.ambassadors_relationship_planner_get(p_org text,p_actor text,p_customer text,p_objective uuid) returns jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
declare o ambassadors_local_relationship_objectives.objectives;a ambassadors_local_relationship_planning.attempts;p ambassadors_local_relationship_planning.plans;b jsonb;active boolean;plan jsonb;turns integer;counts integer;generations integer;inputs bigint;outputs bigint;reserved bigint;cost bigint;held bigint;state text;why text;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select * into o from ambassadors_local_relationship_objectives.objectives where id=p_objective and org_id=p_org and customer_id=p_customer;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into a from ambassadors_local_relationship_planning.attempts where objective_id=o.id order by created_at desc,id desc limit 1;
 select * into p from ambassadors_local_relationship_planning.plans where objective_id=o.id order by revision desc limit 1;
 select count(*),count(*) filter(where count_started),count(*) filter(where generation_started),coalesce(sum(input_tokens_known),0),coalesce(sum(output_tokens_known),0),coalesce(sum(tokens_reserved),0),coalesce(sum(cost_known),0),coalesce(sum(cost_reserved),0)
  into turns,counts,generations,inputs,outputs,reserved,cost,held from ambassadors_local_relationship_planning.attempts where objective_id=o.id;
 if p.id is not null then
  b:=ambassadors_local_relationship_objectives.brain(p_org,p_customer);
  active:=o.state in ('waiting','review_required') and o.deadline_at>(b->>'asOf')::timestamptz and o.evaluations<2880
   and case when p.body->>'proposalId' is not null then exists(select 1 from ambassadors_local_relationship_objectives.proposals q where q.id=(p.body->>'proposalId')::uuid and q.state='pending' and ambassadors_local_relationship_objectives.proposal_current(q,b))
    else o.planner_mode='model_assisted' and (select epoch=o.planner_epoch from ambassadors_local_relationship_planning.attempts where id=p.attempt_id) and ambassadors_local_relationship_planning.fingerprint(ambassadors_local_relationship_planning.bundle(o,b))=(select fingerprint from ambassadors_local_relationship_planning.attempts where id=p.attempt_id) end;
  if active and p.body ? 'retrieval' and to_regprocedure('ambassadors_local_relationship_knowledge.retrieval(text,text,jsonb,text)') is not null then
   active:=p.body->'retrieval'->>'fingerprint'=ambassadors_local_relationship_knowledge.retrieval(p_org,p_customer,b,p.body->'decision'->>'kind')->>'fingerprint';
  end if;
  plan:=p.body||jsonb_build_object('applicability',case when active then 'current' else 'stale' end);
 end if;
 if o.planner_mode='deterministic' or not coalesce((select enabled from ambassadors_local_relationship_planning.config where id),false) then state:='disabled';why:='Deterministic care rules are active. Historical model attempts and their budgets remain visible.';
 elsif a.status='unknown' then state:='unknown';why:='A provider result is uncertain. Automatic model calls are blocked; a Manager can select deterministic care rules.';
 elsif o.state not in ('waiting','review_required') then state:='blocked';why:='The objective is not active for model planning.';
 elsif a.status in ('reserved','counting','generating') then state:=a.status;why:='A bounded planning attempt is pending; no new care proposal is implied.';
 elsif turns>=4 or inputs+outputs+reserved>=26400 or cost+held>=30000 then state:='budget_exhausted';why:='The model planning budget is exhausted. New eligible work uses deterministic care rules.';
 elsif a.status in ('failed','invalid') then state:='failed';why:='The last model attempt did not produce an applicable choice. Care rules can handle the unchanged source.';
 elsif a.status='waiting' and active then state:='waiting';why:='The model chose to wait for materially new evidence; the observer continues checking.';
 elsif a.status='applied' and active then state:='ready';why:='The model selected a source-grounded proposal; current policy validation is shown separately.';
 else state:='idle';why:='No model request is currently pending. Only materially new eligible context can use another turn.';end if;
 return jsonb_build_object('mode',o.planner_mode,'enabled',(select enabled from ambassadors_local_relationship_planning.config where id),'status',state,'reason',why,'policyVersion','care-planner-v1',
  'latestAttempt',case when a.id is null then null else ambassadors_local_relationship_planning.attempt_json(a) end,'latestPlan',plan,
  'budget',jsonb_build_object('maxTurns',4,'turnsUsed',turns,'countRequestsUsed',counts,'generationRequestsUsed',generations,'maxInputTokensPerTurn',6000,'maxOutputTokensPerTurn',600,'maxTokens',26400,
   'inputTokensKnown',inputs,'outputTokensKnown',outputs,'tokensReserved',reserved,'maxEstimatedCostMicros',30000,'estimatedCostKnownMicros',cost,'estimatedCostReservedMicros',held,'rateCardVersion','gpt-5.4-mini-standard-2026-11-01'));
end $$;
create or replace function ambassadors_local_relationship_objectives.objective_json(o ambassadors_local_relationship_objectives.objectives) returns jsonb
language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',o.id,'customerId',o.customer_id,'kind','relationship_care','state',o.state,'version',o.version,'reason',o.reason,
  'lastBrainFingerprint',o.last_brain_fingerprint,'createdAt',o.created_at,'deadlineAt',o.deadline_at,'lastEvaluatedAt',o.last_evaluated_at,
  'nextWakeAt',o.next_wake_at,'evaluations',o.evaluations,'maxEvaluations',2880,'cadenceSeconds',900,
  'modelCalls',(select count(*) from ambassadors_local_relationship_planning.attempts where objective_id=o.id and generation_started),'externalActions',0);
$$;
revoke all on all functions in schema ambassadors_local_relationship_planning from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_relationship_planning to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and (proname like 'ambassadors_relationship_planning_%' or proname like 'ambassadors_relationship_planner_%') loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
