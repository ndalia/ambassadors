-- Durable staff-triggered customer experiences. No provider work occurs in enqueue.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Customer experiences require the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_customer_experiences;
revoke all on schema ambassadors_local_customer_experiences from public,anon,authenticated;
grant usage on schema ambassadors_local_customer_experiences to service_role;
create table if not exists ambassadors_local_customer_experiences.commands(
 id uuid primary key default gen_random_uuid(),org_id text not null,actor_id text not null check(actor_id in ('operator_demo','manager_demo')),
 customer_id text not null references public.customers(id) on delete cascade,idempotency_key text not null,
 feedback_revision integer,brain_revision bigint,memory_consent_id uuid,
 bot_digest text,contact_id uuid,contact_revision integer,contact_purpose text,
 state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
 step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
 version integer not null default 1 check(version>0),attempt integer not null default 0 check(attempt>=0),
 reason_code text check(reason_code in ('CONSENT_REQUIRED','PROMOTIONS_DISABLED','CONTACT_UNAVAILABLE','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')),
 task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,
 checkpoint jsonb not null default '{}',owner uuid,fence bigint not null default 0,lease_until timestamptz,
 checked_at timestamptz not null default '-infinity',created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null default clock_timestamp()+interval '15 minutes',unique(org_id,actor_id,idempotency_key)
);
alter table ambassadors_local_customer_experiences.commands enable row level security;
revoke all on ambassadors_local_customer_experiences.commands from public,anon,authenticated;
grant select,insert,update on ambassadors_local_customer_experiences.commands to service_role;
do $$ begin
 if not exists(select 1 from pg_policies where schemaname='ambassadors_local_customer_experiences' and tablename='commands' and policyname='service_only') then
  create policy service_only on ambassadors_local_customer_experiences.commands for all to service_role using(true) with check(true);
 end if;
end $$;
create or replace function ambassadors_local_customer_experiences.ready_reasoning(r ambassadors_local_customer_experiences.commands)
returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select rr.id from ambassadors_local_reasoning.receipts rr where rr.org_id=r.org_id and rr.customer_id=r.customer_id and rr.task_id=r.task_id
  and rr.task_version=r.task_version and rr.brain_revision=r.brain_revision and rr.idempotency_key='customer-experience-model-'||r.id
  and rr.status='ready' and rr.result_json is not null limit 1;
$$;
create or replace function ambassadors_local_customer_experiences.delivery_proven(r ambassadors_local_customer_experiences.commands)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
   and r.checkpoint->'requiredProductIds'=(select jsonb_agg(x.value->>'productId' order by x.n) from ambassadors_local_reasoning.receipts rr,lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=r.reasoning_receipt_id and x.n<=3)
   and r.reasoning_receipt_id is not null and r.reasoning_receipt_id=ambassadors_local_customer_experiences.ready_reasoning(r)
   and exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id
    and p.task_version=r.task_version and p.idempotency_key='customer-experience-send-'||r.id and p.message_id is not null
    and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
    and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id
        and c.task_id=r.task_id and c.task_version=r.task_version and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null
        and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
        and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision
        and c.idempotency_key='telegram-card-'||encode(public.digest(convert_to(p.id::text,'UTF8')||decode('00','hex')||convert_to(c.product_id,'UTF8'),'sha256'),'hex')))),false);
$$;
create or replace function ambassadors_local_customer_experiences.effective_outcome(r ambassadors_local_customer_experiences.commands)
returns text language sql stable security invoker set search_path=pg_catalog as $$
 select case when ambassadors_local_customer_experiences.delivery_proven(r) then 'accepted'
 when not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) and exists(select 1 from ambassadors_local_reasoning.receipts q
  where q.org_id=r.org_id and q.customer_id=r.customer_id and q.task_id=r.task_id and q.task_version=r.task_version and q.brain_revision=r.brain_revision
   and q.idempotency_key='customer-experience-model-'||r.id and q.status='failed') then 'failed'
 when r.reasoning_receipt_id=ambassadors_local_customer_experiences.ready_reasoning(r) and exists(
  select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id and p.task_version=r.task_version
   and p.idempotency_key='customer-experience-send-'||r.id and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
   and ((p.status='failed' and p.message_id is null and not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id))
    or (p.message_id is not null and jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
     and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') x(product_id) where not exists(
      select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id and c.task_id=r.task_id and c.task_version=r.task_version
       and c.chat_hash=p.chat_hash and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.product_id=x.product_id
       and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision
        and c.idempotency_key='telegram-card-'||encode(public.digest(convert_to(p.id::text,'UTF8')||decode('00','hex')||convert_to(c.product_id,'UTF8'),'sha256'),'hex')
       and ((c.status='accepted' and c.message_id is not null) or (c.status='failed' and c.message_id is null))))
     and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.product_id in(select jsonb_array_elements_text(r.checkpoint->'requiredProductIds')) and c.status='failed')))) then 'failed' else null end;
$$;
create or replace function ambassadors_local_customer_experiences.accepted_at(r ambassadors_local_customer_experiences.commands)
returns timestamptz language sql stable security invoker set search_path=pg_catalog as $$
 select max(c.updated_at) from ambassadors_local_telegram.receipts p join ambassadors_local_telegram.children c on c.parent_id=p.id
 where ambassadors_local_customer_experiences.delivery_proven(r) and p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id and p.task_version=r.task_version
  and p.idempotency_key='customer-experience-send-'||r.id and c.product_id in(select jsonb_array_elements_text(r.checkpoint->'requiredProductIds'))
  and c.org_id=r.org_id and c.customer_id=r.customer_id and c.task_id=r.task_id and c.task_version=r.task_version
  and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
  and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision
  and c.idempotency_key='telegram-card-'||encode(public.digest(convert_to(p.id::text,'UTF8')||decode('00','hex')||convert_to(c.product_id,'UTF8'),'sha256'),'hex')
  and c.status='accepted' and c.message_id is not null;
$$;
create or replace function ambassadors_local_customer_experiences.dto(r ambassadors_local_customer_experiences.commands)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'customerName',(select name from public.customers where id=r.customer_id and org_id=r.org_id),
  'state',r.state,'step',r.step,'version',r.version,'attempt',r.attempt,'reasonCode',r.reason_code,'effectiveOutcome',ambassadors_local_customer_experiences.effective_outcome(r),
  'taskId',r.task_id,'taskVersion',r.task_version,'reasoningReceiptId',r.reasoning_receipt_id,'deliveryReceiptId',r.delivery_receipt_id,
  'createdAt',r.created_at,'updatedAt',r.updated_at,'expiresAt',r.expires_at);
$$;
create or replace function ambassadors_local_customer_experiences.claim_dto(r ambassadors_local_customer_experiences.commands,p_owner uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('command',ambassadors_local_customer_experiences.dto(r),'owner',p_owner,'fence',r.fence,'leaseExpiresAt',r.lease_until,
  'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'botDigest',r.bot_digest,
  'taskKey','customer-experience-task-'||r.id,'reasoningKey','customer-experience-model-'||r.id,'deliveryKey','customer-experience-send-'||r.id,'checkpoint',r.checkpoint);
$$;
create or replace function public.ambassadors_local_customer_experience_enqueue(p_org text,p_actor text,p_customer text,p_key text,p_transport_enabled boolean,p_bot_digest text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_customer public.customers%rowtype;v_reason text;v_contact jsonb;v_agent uuid;v_brain bigint;v_feedback integer;v_memory uuid;v_active uuid;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or p_customer='' or p_key is null or length(p_key) not between 8 and 160 or p_key<>trim(p_key) or p_transport_enabled is null
  or (p_bot_digest is not null and p_bot_digest !~ '^[a-f0-9]{64}$') then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('customer-experience:'||p_org||':'||p_actor||':'||p_key,0));
 select * into r from ambassadors_local_customer_experiences.commands where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
 if found then if r.customer_id<>p_customer then raise exception 'CONFLICT';end if;return ambassadors_local_customer_experiences.dto(r);end if;
 select * into v_customer from public.customers where id=p_customer and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 -- Never acquire another command row lock while holding the customer lock: workers lock command then customer.
 select id into v_active from ambassadors_local_customer_experiences.commands x where x.org_id=p_org and x.customer_id=p_customer
  and (x.state in ('queued','running') or (x.state='needs_attention' and ambassadors_local_customer_experiences.effective_outcome(x) is null)) order by created_at,id limit 1;
 if found then raise exception using message='CONFLICT',detail=jsonb_build_object('reason','CUSTOMER_EXPERIENCE_ACTIVE','commandId',v_active)::text;end if;
 if not v_customer.consented then v_reason:='CONSENT_REQUIRED';
 elsif coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive')<>'proactive' then v_reason:='PROMOTIONS_DISABLED';
 elsif not p_transport_enabled or p_bot_digest is null or not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=p_bot_digest) then v_reason:='TRANSPORT_DISABLED';
 else
  v_contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_customer,p_bot_digest,'proactive');
  if v_contact is null then v_reason:='CONTACT_UNAVAILABLE';
  else
   v_agent:=public.ambassadors_resolve_customer_agent(p_org,p_customer);
   select brain_revision into v_brain from public.customer_agents where id=v_agent and org_id=p_org for update;
   select coalesce((select revision from ambassadors_local_feedback.revisions where org_id=p_org and customer_id=p_customer),0) into v_feedback;
   select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=p_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  end if;
 end if;
 insert into ambassadors_local_customer_experiences.commands(org_id,actor_id,customer_id,idempotency_key,feedback_revision,brain_revision,memory_consent_id,
  bot_digest,contact_id,contact_revision,contact_purpose,state,step,reason_code)
 values(p_org,p_actor,p_customer,p_key,v_feedback,v_brain,v_memory,p_bot_digest,(v_contact->>'id')::uuid,(v_contact->>'revision')::integer,v_contact->>'purpose',
  case when v_reason is null then 'queued' else 'skipped' end,case when v_reason is null then 'queued' else 'done' end,v_reason) returning * into r;
 perform public.ambassadors_emit_event(p_org,null,'customer_experience_'||r.state,case when p_actor='manager_demo' then 'manager' else 'operator' end,'ok','customer_experience',null,null,
  'Staff submitted a durable customer experience.',jsonb_build_object('workflowId','customer_experience','commandId',r.id,'customerId',r.customer_id,'state',r.state));
 return ambassadors_local_customer_experiences.dto(r);
end $$;
create or replace function ambassadors_local_customer_experiences.policy(r ambassadors_local_customer_experiences.commands)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_brain bigint;v_memory uuid;v_revision integer;v_task public.agent_tasks%rowtype;begin
 if r.expires_at is null or r.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;
 if not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=r.bot_digest) then return 'TRANSPORT_DISABLED';end if;
 if not exists(select 1 from public.customers where id=r.customer_id and org_id=r.org_id and consented) then return 'CONSENT_REQUIRED';end if;
 if coalesce((select message_preference from ambassadors_local_context.profiles where org_id=r.org_id and customer_id=r.customer_id),'proactive')<>'proactive' then return 'PROMOTIONS_DISABLED';end if;
 if public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,'proactive',r.contact_id,r.contact_revision) is null then return 'CONTACT_CHANGED';end if;
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=r.customer_id and org_id=r.org_id),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status='active';
 if v_brain is null or v_brain<>r.brain_revision or v_revision<>r.feedback_revision then return 'STALE_RECOMMENDATION';end if;
 select id into v_memory from public.agent_memory_consents where org_id=r.org_id and customer_id=r.customer_id and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 if r.memory_consent_id is distinct from v_memory then return 'STALE_RECOMMENDATION';end if;
 if r.task_id is not null then
   select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-task-'||r.id;
   if not found or v_task.state='canceled' or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id then return 'STALE_RECOMMENDATION';end if;
   if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and (v_task.version is distinct from r.task_version or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return 'STALE_RECOMMENDATION';end if;
 end if;
 return null;
end $$;
create or replace function public.ambassadors_local_customer_experience_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_ready uuid;v_parent uuid;v_reason text;begin
 if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 600 then raise exception 'INVALID_INPUT';end if;
 -- Reconcile old evidence before selecting new work. Late proof is historical truth even after policy changes.
 for r in select * from ambassadors_local_customer_experiences.commands where (state='running' and lease_until<clock_timestamp()) or state='needs_attention'
   order by checked_at,created_at limit 20 for no key update skip locked loop
   if ambassadors_local_customer_experiences.delivery_proven(r) then
     select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-send-'||r.id;
     update ambassadors_local_customer_experiences.commands set state='accepted',step='done',delivery_receipt_id=v_parent,reason_code=null,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif r.state='running' then
     v_ready:=ambassadors_local_customer_experiences.ready_reasoning(r);
     v_reason:=ambassadors_local_customer_experiences.policy(r);
     if coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and v_ready is null) then
       update ambassadors_local_customer_experiences.commands set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     elsif v_reason is not null then
       update ambassadors_local_customer_experiences.commands set state='skipped',step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     else
       update ambassadors_local_customer_experiences.commands set state='queued',owner=null,lease_until=null,reasoning_receipt_id=coalesce(v_ready,reasoning_receipt_id),
         checkpoint=case when v_ready is null then checkpoint else checkpoint||jsonb_build_object('reasoningReceiptId',v_ready) end,
         version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     end if;
   elsif coalesce((r.checkpoint->>'modelStarted')::boolean,false) and not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false)
     and ambassadors_local_customer_experiences.ready_reasoning(r) is not null and ambassadors_local_customer_experiences.policy(r) is null then
     v_ready:=ambassadors_local_customer_experiences.ready_reasoning(r);
     update ambassadors_local_customer_experiences.commands set state='queued',step='reasoning',reason_code=null,reasoning_receipt_id=v_ready,checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',v_ready),
       version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   else update ambassadors_local_customer_experiences.commands set checked_at=clock_timestamp() where id=r.id;end if;
 end loop;
 select * into r from ambassadors_local_customer_experiences.commands where state='queued' order by created_at,id limit 1 for no key update skip locked;
 if not found then return null;end if;
 update ambassadors_local_customer_experiences.commands set state='running',step=case when step='queued' then 'preparing' else step end,
   owner=p_owner,fence=fence+1,attempt=attempt+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_customer_experiences.claim_dto(r,p_owner);
end $$;
create or replace function ambassadors_local_customer_experiences.owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_customer_experiences.commands language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;begin
 select * into r from ambassadors_local_customer_experiences.commands where id=p_id for no key update;
 if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until is null or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 return r;
end $$;
create or replace function public.ambassadors_local_customer_experience_guard(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_reason text;begin
 r:=ambassadors_local_customer_experiences.owned(p_id,p_owner,p_fence);
 perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
 v_reason:=ambassadors_local_customer_experiences.policy(r);
 if v_reason is not null then
   update ambassadors_local_customer_experiences.commands set state=case when coalesce((checkpoint->>'modelStarted')::boolean,false) or coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'needs_attention' else 'skipped' end,
     step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 else update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=r.id returning * into r;end if;
 return ambassadors_local_customer_experiences.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_customer_experience_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_checkpoint jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_guard jsonb;v_data jsonb;v_task public.agent_tasks%rowtype;v_ready uuid;v_required jsonb;v_key text;begin
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' or (p_checkpoint-array['taskId','taskVersion','reasoningReceiptId','deliveryReceiptId','requiredProductIds','modelStarted','deliveryStarted'])<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 v_guard:=public.ambassadors_local_customer_experience_guard(p_id,p_owner,p_fence);
 if v_guard->'command'->>'state'<>'running' then return v_guard;end if;
 r:=ambassadors_local_customer_experiences.owned(p_id,p_owner,p_fence);v_data:=r.checkpoint||p_checkpoint;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'string' or (p_checkpoint->>v_key)!~'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then raise exception 'INVALID_INPUT';end if;
 end loop;
 if p_checkpoint ? 'requiredProductIds' and (jsonb_typeof(p_checkpoint->'requiredProductIds') is distinct from 'array' or v_data->>'deliveryStarted' is distinct from 'true') then raise exception 'INVALID_INPUT';end if;
 if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and p_checkpoint ? 'taskVersion' and (p_checkpoint->>'taskVersion')::integer is distinct from r.task_version then raise exception 'CONFLICT';end if;
 foreach v_key in array array['modelStarted','deliveryStarted'] loop
   if p_checkpoint ? v_key and (jsonb_typeof(p_checkpoint->v_key) is distinct from 'boolean' or (coalesce((r.checkpoint->>v_key)::boolean,false) and p_checkpoint->>v_key<>'true')) then raise exception 'INVALID_INPUT';end if;
 end loop;
 foreach v_key in array array['taskId','reasoningReceiptId','deliveryReceiptId','requiredProductIds'] loop
   if r.checkpoint ? v_key and p_checkpoint ? v_key and r.checkpoint->v_key is distinct from p_checkpoint->v_key then raise exception 'CONFLICT';end if;
 end loop;
 if v_data ? 'taskId' then
   select * into v_task from public.agent_tasks where id=(v_data->>'taskId')::uuid and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-task-'||r.id;
   if not found or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.state='canceled' then raise exception 'CONFLICT';end if;
   if v_data ? 'taskVersion' and (v_data->>'taskVersion')::integer<>v_task.version then raise exception 'CONFLICT';end if;
   r.task_id:=v_task.id;r.task_version:=v_task.version;v_data:=v_data||jsonb_build_object('taskVersion',v_task.version);
 end if;
 if coalesce((v_data->>'modelStarted')::boolean,false) then
   if v_task.id is null or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready' then raise exception 'CONFLICT';end if;
 end if;
 v_ready:=ambassadors_local_customer_experiences.ready_reasoning(r);
 if v_data ? 'reasoningReceiptId' and (v_data->>'reasoningReceiptId')::uuid is distinct from v_ready then raise exception 'CONFLICT';end if;
 if coalesce((v_data->>'deliveryStarted')::boolean,false) then
   if v_ready is null or not(v_data ? 'reasoningReceiptId') then raise exception 'CONFLICT';end if;
   select jsonb_agg(x.value->>'productId' order by x.n) into v_required from ambassadors_local_reasoning.receipts rr,
     lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=v_ready and x.n<=3;
   if jsonb_typeof(v_required) is distinct from 'array' or jsonb_array_length(v_required) not between 1 and 3 or v_data->'requiredProductIds' is distinct from v_required then raise exception 'CONFLICT';end if;
 end if;
 if v_data ? 'deliveryReceiptId' and not exists(select 1 from ambassadors_local_telegram.receipts where id=(v_data->>'deliveryReceiptId')::uuid and org_id=r.org_id and customer_id=r.customer_id
   and task_id=r.task_id and task_version=r.task_version and idempotency_key='customer-experience-send-'||r.id and contact_id=r.contact_id and contact_revision=r.contact_revision and contact_purpose=r.contact_purpose) then raise exception 'CONFLICT';end if;
 update ambassadors_local_customer_experiences.commands set checkpoint=v_data,task_id=r.task_id,task_version=r.task_version,
   reasoning_receipt_id=case when v_data ? 'reasoningReceiptId' then (v_data->>'reasoningReceiptId')::uuid else null end,
   delivery_receipt_id=case when v_data ? 'deliveryReceiptId' then (v_data->>'deliveryReceiptId')::uuid else null end,
   step=case when coalesce((v_data->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((v_data->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end,
   version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_customer_experiences.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_customer_experience_finish(p_id uuid,p_owner uuid,p_fence bigint,p_state text,p_reason text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;v_state text;v_parent uuid;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','PROMOTIONS_DISABLED','CONTACT_UNAVAILABLE','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_customer_experiences.owned(p_id,p_owner,p_fence);v_state:=p_state;
 if ambassadors_local_customer_experiences.delivery_proven(r) then
   v_state:='accepted';select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='customer-experience-send-'||r.id;
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_customer_experiences.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_customer_experiences.commands set state=v_state,step='done',reason_code=case when v_state='accepted' then null else p_reason end,
   delivery_receipt_id=coalesce(v_parent,delivery_receipt_id),owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_customer_experiences.dto(r);
end $$;
create or replace function public.ambassadors_local_customer_experience_list(p_org text,p_actor text,p_customer text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_customer is not null and not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 with matching as materialized(select * from ambassadors_local_customer_experiences.commands where org_id=p_org and (p_customer is null or customer_id=p_customer)),
 limited as(select * from matching order by created_at desc,id limit 50)
 select jsonb_build_object('customerId',p_customer,'commands',coalesce((select jsonb_agg(ambassadors_local_customer_experiences.dto(r) order by r.created_at desc,r.id) from limited r),'[]'::jsonb),
  'total',(select count(*) from matching),'limit',50) into v_result;return v_result;
end $$;
create or replace function public.ambassadors_local_customer_experience_get(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_customer_experiences.commands%rowtype;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select * into r from ambassadors_local_customer_experiences.commands where org_id=p_org and id=p_id;
 if not found then raise exception 'NOT_FOUND';end if;return ambassadors_local_customer_experiences.dto(r);
end $$;
revoke all on all functions in schema ambassadors_local_customer_experiences from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_customer_experiences to service_role;
do $$ declare f regprocedure;begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'ambassadors_local_customer_experience_%' loop
  execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
