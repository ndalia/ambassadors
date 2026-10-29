-- Local signed-card feedback and cursor-independent recommendation refresh commands.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then raise exception 'Telegram feedback requires the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_telegram_feedback;
revoke all on schema ambassadors_local_telegram_feedback from public,anon,authenticated;
grant usage on schema ambassadors_local_telegram_feedback to service_role;
create table if not exists ambassadors_local_telegram_feedback.interactions(
  source_id uuid primary key references ambassadors_local_telegram.children(id) on delete cascade,
  org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  feedback_revision integer not null,brain_revision bigint not null,updated_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_telegram_feedback.refreshes(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  source_id uuid not null references ambassadors_local_telegram.children(id) on delete cascade,source_task_id uuid not null,source_product_id text not null,
  feedback_revision integer not null,brain_revision bigint not null,memory_consent_id uuid,
  bot_digest text not null,contact_id uuid not null,contact_revision integer not null,contact_purpose text not null,
  state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
  step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
  version integer not null default 1,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,
  checkpoint jsonb not null default '{}',owner uuid,fence bigint not null default 0,lease_until timestamptz,
  checked_at timestamptz not null default '-infinity',created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(source_id,feedback_revision,brain_revision)
);
-- A durable request cannot extend the customer's signed callback window. Existing
-- commands receive the same bounded deadline without renewing it on reinstall.
alter table ambassadors_local_telegram_feedback.refreshes add column if not exists expires_at timestamptz;
update ambassadors_local_telegram_feedback.refreshes r set expires_at=least(r.created_at+interval '15 minutes',
  coalesce((select min(b.expires_at) from ambassadors_local_telegram.product_callbacks b
    where b.child_id=r.source_id and b.action_name='show_updated_picks'),r.created_at)) where r.expires_at is null;
alter table ambassadors_local_telegram_feedback.refreshes alter column expires_at set not null;
create table if not exists ambassadors_local_telegram_feedback.callbacks(
  bot_digest text not null,callback_id text not null,update_id bigint not null,fingerprint text not null,
  customer_id text not null references public.customers(id) on delete cascade,
  source_id uuid not null references ambassadors_local_telegram.children(id) on delete cascade,
  refresh_id uuid references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
  result_json jsonb not null,created_at timestamptz not null default clock_timestamp(),
  primary key(bot_digest,callback_id),unique(bot_digest,update_id)
);
create or replace function ambassadors_local_telegram_feedback.immutable_callback() returns trigger language plpgsql set search_path=pg_catalog as $$ begin raise exception 'CONFLICT';end $$;
drop trigger if exists telegram_feedback_callback_immutable on ambassadors_local_telegram_feedback.callbacks;
create trigger telegram_feedback_callback_immutable before update on ambassadors_local_telegram_feedback.callbacks for each row execute function ambassadors_local_telegram_feedback.immutable_callback();
do $$ declare v_table text;begin
  foreach v_table in array array['interactions','refreshes','callbacks'] loop
    execute format('alter table ambassadors_local_telegram_feedback.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_telegram_feedback.%I from public,anon,authenticated',v_table);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram_feedback' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram_feedback.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
grant select,insert,update on ambassadors_local_telegram_feedback.interactions,ambassadors_local_telegram_feedback.refreshes to service_role;
grant select,insert on ambassadors_local_telegram_feedback.callbacks to service_role;
create or replace function ambassadors_local_telegram_feedback.dto(r ambassadors_local_telegram_feedback.refreshes)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'sourceTaskId',r.source_task_id,'sourceProductId',r.source_product_id,'sourceReceiptId',r.source_id,
  'feedbackRevision',r.feedback_revision,'brainRevision',r.brain_revision,'state',r.state,'step',r.step,'version',r.version,'reasonCode',r.reason_code,
  'taskId',r.task_id,'taskVersion',r.task_version,'reasoningReceiptId',r.reasoning_receipt_id,'deliveryReceiptId',r.delivery_receipt_id,'createdAt',r.created_at,'updatedAt',r.updated_at);
$$;
create or replace function ambassadors_local_telegram_feedback.claim_dto(r ambassadors_local_telegram_feedback.refreshes,p_owner uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('command',ambassadors_local_telegram_feedback.dto(r),'owner',p_owner,'fence',r.fence,'leaseExpiresAt',r.lease_until,
  'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'botDigest',r.bot_digest,
  'taskKey','telegram-feedback-task-'||r.id,'reasoningKey','telegram-feedback-model-'||r.id,'deliveryKey','telegram-feedback-send-'||r.id,'checkpoint',r.checkpoint);
$$;
-- No caller supplied customer/product/value is authoritative. Shared-demo identity comes only from this accepted card.
create or replace function ambassadors_local_telegram_feedback.source(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_source record;begin
  if p_org is distinct from 'northline' or p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' or p_message_id is null then raise exception 'INVALID_INPUT';end if;
  select r.*,b.action_name,b.expected_feedback_revision,b.expires_at into v_source
    from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children r on r.id=b.child_id
    where b.handle_hash=p_handle_hash and r.org_id=p_org and r.chat_hash=p_chat_hash and r.message_id=p_message_id
      and r.status='accepted' and b.expires_at>clock_timestamp()
      and b.action_name in ('feedback_more_like_this','feedback_not_for_me','feedback_clear','show_updated_picks')
      and b.expected_feedback_revision=r.feedback_revision and r.brain_revision is not null
      and b.contact_id=r.contact_id and b.contact_revision=r.contact_revision and b.contact_purpose=r.contact_purpose;
  if not found then raise exception 'NOT_FOUND';end if;
  perform 1 from public.customers where org_id=p_org and id=v_source.customer_id and consented for update;
  if not found then raise exception 'CONSENT_REQUIRED';end if;
  if public.ambassadors_local_telegram_contact_resolve(p_org,v_source.customer_id,p_bot_digest,'proactive',v_source.contact_id,v_source.contact_revision) is null
    or not exists(select 1 from ambassadors_local_contacts.contacts where id=v_source.contact_id and purpose=v_source.contact_purpose
      and encode(public.digest(chat_id,'sha256'),'hex')=p_chat_hash) then raise exception 'CONSENT_REQUIRED';end if;
  return to_jsonb(v_source);
end $$;
create or replace function ambassadors_local_telegram_feedback.callback_fingerprint(p_org text,p_bot text,p_chat text,p_handle text,p_message text,p_callback text,p_update bigint)
returns text language plpgsql immutable security invoker set search_path=pg_catalog,public as $$ begin
  if p_callback is null or length(p_callback) not between 1 and 160 or p_update is null or p_update<0 then raise exception 'INVALID_INPUT';end if;
  return encode(public.digest(jsonb_build_array(p_org,p_bot,p_chat,p_handle,p_message,p_callback,p_update)::text,'sha256'),'hex');
end $$;
create or replace function public.ambassadors_local_telegram_feedback_apply(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_source jsonb;v_old ambassadors_local_telegram_feedback.callbacks%rowtype;v_link ambassadors_local_telegram_feedback.interactions%rowtype;
 v_fingerprint text;v_key text;v_value text;v_customer text;v_revision integer;v_brain bigint;v_memory uuid;v_before text;v_result jsonb;v_workspace jsonb;v_task public.agent_tasks%rowtype;
begin
  v_fingerprint:=ambassadors_local_telegram_feedback.callback_fingerprint(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id,p_callback_id,p_update_id);
  perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-callback:'||p_bot_digest||':'||p_callback_id,0));
  -- C10's command lock must precede the customer lock, including when called through this adapter.
  select r.customer_id into v_customer from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children r on r.id=b.child_id where b.handle_hash=p_handle_hash and r.org_id=p_org;
  v_key:='telegram-feedback-'||encode(public.digest(p_bot_digest||':'||p_callback_id,'sha256'),'hex');
  if v_customer is not null then perform pg_advisory_xact_lock(hashtextextended('recommendation-feedback:'||p_org||':'||v_customer||':'||v_key,0));end if;
  v_source:=ambassadors_local_telegram_feedback.source(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id);
  if v_source->>'action_name'='show_updated_picks' then raise exception 'INVALID_INPUT';end if;
  select * into v_old from ambassadors_local_telegram_feedback.callbacks where bot_digest=p_bot_digest and (callback_id=p_callback_id or update_id=p_update_id);
  if found then if v_old.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_old.result_json;end if;
  v_customer:=v_source->>'customer_id';
  insert into ambassadors_local_feedback.revisions(customer_id,org_id) values(v_customer,p_org) on conflict(customer_id) do nothing;
  select revision into v_revision from ambassadors_local_feedback.revisions where customer_id=v_customer and org_id=p_org for update;
  select brain_revision into v_brain from public.customer_agents where customer_id=v_customer and org_id=p_org and status='active' for update;
  if not found then raise exception 'CONFLICT';end if;
  select * into v_task from public.agent_tasks where id=(v_source->>'task_id')::uuid and org_id=p_org and customer_id=v_customer;
  if not found or v_task.state='canceled' then raise exception 'CONFLICT';end if;
  select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=v_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  if v_task.memory_consent_id is distinct from v_memory then raise exception 'CONFLICT';end if;
  select * into v_link from ambassadors_local_telegram_feedback.interactions where source_id=(v_source->>'id')::uuid for update;
  if found then
    if v_link.feedback_revision<>v_revision or v_link.brain_revision<>v_brain then raise exception 'CONFLICT';end if;
  elsif v_revision<>(v_source->>'feedback_revision')::integer or v_brain<>(v_source->>'brain_revision')::bigint
    or v_task.version<>(v_source->>'task_version')::integer or v_task.brain_revision<>v_brain then raise exception 'CONFLICT';end if;
  v_value:=case v_source->>'action_name' when 'feedback_more_like_this' then 'more_like_this' when 'feedback_not_for_me' then 'not_for_me' else 'clear' end;
  select value into v_before from ambassadors_local_feedback.votes where org_id=p_org and customer_id=v_customer and product_id=v_source->>'product_id';
  v_workspace:=public.ambassadors_local_recommendation_feedback_set(p_org,v_customer,v_source->>'product_id',v_value,v_revision,v_key);
  select brain_revision into v_brain from public.customer_agents where customer_id=v_customer and org_id=p_org;
  insert into ambassadors_local_telegram_feedback.interactions(source_id,org_id,customer_id,feedback_revision,brain_revision)
    values((v_source->>'id')::uuid,p_org,v_customer,(v_workspace->>'revision')::integer,v_brain)
    on conflict(source_id) do update set feedback_revision=excluded.feedback_revision,brain_revision=excluded.brain_revision,updated_at=clock_timestamp();
  v_result:=jsonb_build_object('customerId',v_customer,'productId',v_source->>'product_id','value',v_value,'revision',(v_workspace->>'revision')::integer,
    'changed',v_before is distinct from case when v_value='clear' then null else v_value end);
  insert into ambassadors_local_telegram_feedback.callbacks(bot_digest,callback_id,update_id,fingerprint,customer_id,source_id,result_json)
    values(p_bot_digest,p_callback_id,p_update_id,v_fingerprint,v_customer,(v_source->>'id')::uuid,v_result);
  return v_result;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_request(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_source jsonb;v_old ambassadors_local_telegram_feedback.callbacks%rowtype;r ambassadors_local_telegram_feedback.refreshes%rowtype;
 v_fingerprint text;v_revision integer;v_brain bigint;v_memory uuid;v_customer text;v_result jsonb;
begin
 v_fingerprint:=ambassadors_local_telegram_feedback.callback_fingerprint(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id,p_callback_id,p_update_id);
 perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-callback:'||p_bot_digest||':'||p_callback_id,0));
 v_source:=ambassadors_local_telegram_feedback.source(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id);
 if v_source->>'action_name'<>'show_updated_picks' then raise exception 'INVALID_INPUT';end if;
 select * into v_old from ambassadors_local_telegram_feedback.callbacks where bot_digest=p_bot_digest and (callback_id=p_callback_id or update_id=p_update_id);
 if found then if v_old.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_old.result_json;end if;
 v_customer:=v_source->>'customer_id';
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=v_customer and org_id=p_org),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where customer_id=v_customer and org_id=p_org and status='active' for update;
 if not found then raise exception 'CONFLICT';end if;
 select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=v_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 select * into r from ambassadors_local_telegram_feedback.refreshes where source_id=(v_source->>'id')::uuid and feedback_revision=v_revision and brain_revision=v_brain;
 if not found then
 insert into ambassadors_local_telegram_feedback.refreshes(org_id,customer_id,source_id,source_task_id,source_product_id,feedback_revision,brain_revision,memory_consent_id,bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
 values(p_org,v_customer,(v_source->>'id')::uuid,(v_source->>'task_id')::uuid,v_source->>'product_id',v_revision,v_brain,v_memory,p_bot_digest,
   (v_source->>'contact_id')::uuid,(v_source->>'contact_revision')::integer,v_source->>'contact_purpose',
   least((v_source->>'expires_at')::timestamptz,clock_timestamp()+interval '15 minutes')) on conflict(source_id,feedback_revision,brain_revision) do nothing returning * into r;
 perform public.ambassadors_emit_event(p_org,null,'telegram_feedback_refresh_queued','customer','ok','recommendations.refresh',null,null,
   'The customer requested refreshed recommendation cards.',jsonb_build_object('customerId',v_customer,'commandId',r.id));
 end if;
 v_result:=ambassadors_local_telegram_feedback.dto(r);
 insert into ambassadors_local_telegram_feedback.callbacks(bot_digest,callback_id,update_id,fingerprint,customer_id,source_id,refresh_id,result_json)
 values(p_bot_digest,p_callback_id,p_update_id,v_fingerprint,v_customer,r.source_id,r.id,v_result);
 return v_result;
end $$;
create or replace function ambassadors_local_telegram_feedback.policy(r ambassadors_local_telegram_feedback.refreshes)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_brain bigint;v_memory uuid;v_revision integer;v_task public.agent_tasks%rowtype;begin
 if r.expires_at is null or r.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;
 if not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=r.bot_digest) then return 'TRANSPORT_DISABLED';end if;
 if not exists(select 1 from public.customers where id=r.customer_id and org_id=r.org_id and consented) then return 'CONSENT_REQUIRED';end if;
 if public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,'proactive',r.contact_id,r.contact_revision) is null then return 'CONTACT_CHANGED';end if;
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=r.customer_id and org_id=r.org_id),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status='active';
 if v_brain is null or v_brain<>r.brain_revision or v_revision<>r.feedback_revision then return 'STALE_RECOMMENDATION';end if;
 select id into v_memory from public.agent_memory_consents where org_id=r.org_id and customer_id=r.customer_id and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 if r.memory_consent_id is distinct from v_memory then return 'STALE_RECOMMENDATION';end if;
 if r.task_id is not null then
   select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-task-'||r.id;
   if not found or v_task.state='canceled' or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id then return 'STALE_RECOMMENDATION';end if;
   if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and (v_task.version is distinct from r.task_version or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return 'STALE_RECOMMENDATION';end if;
 end if;
 return null;
end $$;
create or replace function ambassadors_local_telegram_feedback.ready_reasoning(r ambassadors_local_telegram_feedback.refreshes)
returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select rr.id from ambassadors_local_reasoning.receipts rr where rr.org_id=r.org_id and rr.customer_id=r.customer_id and rr.task_id=r.task_id
  and rr.task_version=r.task_version and rr.brain_revision=r.brain_revision and rr.idempotency_key='telegram-feedback-model-'||r.id
  and rr.status='ready' and rr.result_json is not null limit 1;
$$;
create or replace function ambassadors_local_telegram_feedback.delivery_proven(r ambassadors_local_telegram_feedback.refreshes)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
   and r.reasoning_receipt_id is not null and r.reasoning_receipt_id=ambassadors_local_telegram_feedback.ready_reasoning(r)
   and exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id
    and p.task_version=r.task_version and p.idempotency_key='telegram-feedback-send-'||r.id and p.message_id is not null
    and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
    and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id
        and c.task_id=r.task_id and c.task_version=r.task_version and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null
        and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
        and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision))),false);
$$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_ready uuid;v_parent uuid;v_reason text;begin
 if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 600 then raise exception 'INVALID_INPUT';end if;
 -- Reconcile old evidence before selecting new work. Late proof is historical truth even after policy changes.
 for r in select * from ambassadors_local_telegram_feedback.refreshes where (state='running' and lease_until<clock_timestamp()) or state='needs_attention'
   order by checked_at,created_at limit 20 for no key update skip locked loop
   if ambassadors_local_telegram_feedback.delivery_proven(r) then
     select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id;
     update ambassadors_local_telegram_feedback.refreshes set state='accepted',step='done',delivery_receipt_id=v_parent,reason_code=null,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif r.state='running' then
     v_ready:=ambassadors_local_telegram_feedback.ready_reasoning(r);
     v_reason:=ambassadors_local_telegram_feedback.policy(r);
     if coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and v_ready is null) then
       update ambassadors_local_telegram_feedback.refreshes set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     elsif v_reason is not null then
       update ambassadors_local_telegram_feedback.refreshes set state='skipped',step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     else
       update ambassadors_local_telegram_feedback.refreshes set state='queued',owner=null,lease_until=null,reasoning_receipt_id=coalesce(v_ready,reasoning_receipt_id),
         checkpoint=case when v_ready is null then checkpoint else checkpoint||jsonb_build_object('reasoningReceiptId',v_ready) end,
         version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     end if;
   elsif r.reason_code='PROVIDER_OUTCOME_UNKNOWN' and not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false)
     and ambassadors_local_telegram_feedback.ready_reasoning(r) is not null and ambassadors_local_telegram_feedback.policy(r) is null then
     v_ready:=ambassadors_local_telegram_feedback.ready_reasoning(r);
     update ambassadors_local_telegram_feedback.refreshes set state='queued',step='reasoning',reason_code=null,reasoning_receipt_id=v_ready,checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',v_ready),
       version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   else update ambassadors_local_telegram_feedback.refreshes set checked_at=clock_timestamp() where id=r.id;end if;
 end loop;
 select * into r from ambassadors_local_telegram_feedback.refreshes where state='queued' order by created_at,id limit 1 for no key update skip locked;
 if not found then return null;end if;
 update ambassadors_local_telegram_feedback.refreshes set state='running',step=case when step='queued' then 'preparing' else step end,
   owner=p_owner,fence=fence+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
end $$;
create or replace function ambassadors_local_telegram_feedback.owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_telegram_feedback.refreshes language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;begin
 select * into r from ambassadors_local_telegram_feedback.refreshes where id=p_id for no key update;
 if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until is null or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 return r;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_guard(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_reason text;begin
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);
 perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
 v_reason:=ambassadors_local_telegram_feedback.policy(r);
 if v_reason is not null then
   update ambassadors_local_telegram_feedback.refreshes set state=case when coalesce((checkpoint->>'modelStarted')::boolean,false) or coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'needs_attention' else 'skipped' end,
     step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 else update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=r.id returning * into r;end if;
 return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_checkpoint jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_guard jsonb;v_data jsonb;v_task public.agent_tasks%rowtype;v_ready uuid;v_required jsonb;v_key text;begin
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' or (p_checkpoint-array['taskId','taskVersion','reasoningReceiptId','deliveryReceiptId','requiredProductIds','modelStarted','deliveryStarted'])<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 v_guard:=public.ambassadors_local_telegram_feedback_refresh_guard(p_id,p_owner,p_fence);
 if v_guard->'command'->>'state'<>'running' then return v_guard;end if;
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);v_data:=r.checkpoint||p_checkpoint;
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
   select * into v_task from public.agent_tasks where id=(v_data->>'taskId')::uuid and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-task-'||r.id;
   if not found or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.state='canceled' then raise exception 'CONFLICT';end if;
   if v_data ? 'taskVersion' and (v_data->>'taskVersion')::integer<>v_task.version then raise exception 'CONFLICT';end if;
   r.task_id:=v_task.id;r.task_version:=v_task.version;v_data:=v_data||jsonb_build_object('taskVersion',v_task.version);
 end if;
 if coalesce((v_data->>'modelStarted')::boolean,false) then
   if v_task.id is null or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready' then raise exception 'CONFLICT';end if;
 end if;
 v_ready:=ambassadors_local_telegram_feedback.ready_reasoning(r);
 if v_data ? 'reasoningReceiptId' and (v_data->>'reasoningReceiptId')::uuid is distinct from v_ready then raise exception 'CONFLICT';end if;
 if coalesce((v_data->>'deliveryStarted')::boolean,false) then
   if v_ready is null or not(v_data ? 'reasoningReceiptId') then raise exception 'CONFLICT';end if;
   select jsonb_agg(x.value->>'productId' order by x.n) into v_required from ambassadors_local_reasoning.receipts rr,
     lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=v_ready and x.n<=3;
   if jsonb_typeof(v_required) is distinct from 'array' or jsonb_array_length(v_required) not between 1 and 3 or v_data->'requiredProductIds' is distinct from v_required then raise exception 'CONFLICT';end if;
 end if;
 if v_data ? 'deliveryReceiptId' and not exists(select 1 from ambassadors_local_telegram.receipts where id=(v_data->>'deliveryReceiptId')::uuid and org_id=r.org_id and customer_id=r.customer_id
   and task_id=r.task_id and task_version=r.task_version and idempotency_key='telegram-feedback-send-'||r.id and contact_id=r.contact_id and contact_revision=r.contact_revision and contact_purpose=r.contact_purpose) then raise exception 'CONFLICT';end if;
 update ambassadors_local_telegram_feedback.refreshes set checkpoint=v_data,task_id=r.task_id,task_version=r.task_version,
   reasoning_receipt_id=case when v_data ? 'reasoningReceiptId' then (v_data->>'reasoningReceiptId')::uuid else null end,
   delivery_receipt_id=case when v_data ? 'deliveryReceiptId' then (v_data->>'deliveryReceiptId')::uuid else null end,
   step=case when coalesce((v_data->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((v_data->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end,
   version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_finish(p_id uuid,p_owner uuid,p_fence bigint,p_state text,p_reason text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_state text;v_parent uuid;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);v_state:=p_state;
 if ambassadors_local_telegram_feedback.delivery_proven(r) then
   v_state:='accepted';select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id;
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_telegram_feedback.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_telegram_feedback.refreshes set state=v_state,step='done',reason_code=case when v_state='accepted' then null else p_reason end,
   delivery_receipt_id=coalesce(v_parent,delivery_receipt_id),owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_telegram_feedback.dto(r);
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_list(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where id=p_customer and org_id=p_org) then raise exception 'NOT_FOUND';end if;
 select jsonb_build_object('customerId',p_customer,'commands',coalesce(jsonb_agg(ambassadors_local_telegram_feedback.dto(r) order by r.created_at desc,r.id),'[]'::jsonb)) into v_result
   from (select * from ambassadors_local_telegram_feedback.refreshes where org_id=p_org and customer_id=p_customer order by created_at desc,id limit 20) r;
 return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_telegram_feedback from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_telegram_feedback to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_telegram_feedback_%' loop
   execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
