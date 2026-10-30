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
alter table ambassadors_local_telegram_feedback.refreshes add column if not exists origin text not null default 'feedback_refresh' check(origin in ('feedback_refresh','fresh_request'));
alter table ambassadors_local_telegram_feedback.refreshes add column if not exists source_handle_hash text;
do $$ declare c text;begin
 for c in select conname from pg_constraint where conrelid='ambassadors_local_telegram_feedback.refreshes'::regclass and contype='u'
  and pg_get_constraintdef(oid)='UNIQUE (source_id, feedback_revision, brain_revision)' loop
  execute format('alter table ambassadors_local_telegram_feedback.refreshes drop constraint %I',c);
 end loop;
 if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_telegram_feedback.refreshes'::regclass and conname='refresh_origin_source_check') then
  alter table ambassadors_local_telegram_feedback.refreshes add constraint refresh_origin_source_check check(
   (origin='feedback_refresh' and source_handle_hash is null) or (origin='fresh_request' and source_handle_hash is not null and source_handle_hash ~ '^[a-f0-9]{64}$'));
 end if;
end $$;
create unique index if not exists telegram_refresh_legacy_unique on ambassadors_local_telegram_feedback.refreshes(source_id,feedback_revision,brain_revision) where origin='feedback_refresh';
create unique index if not exists telegram_refresh_fresh_handle_unique on ambassadors_local_telegram_feedback.refreshes(bot_digest,source_handle_hash) where origin='fresh_request';
create table if not exists ambassadors_local_telegram_feedback.consumed_handles(
 bot_digest text not null,handle_hash text not null,org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 source_id uuid not null references ambassadors_local_telegram.children(id) on delete cascade,refresh_id uuid not null unique references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
 chat_hash text not null,message_id text not null,binding_json jsonb not null,created_at timestamptz not null default clock_timestamp(),primary key(bot_digest,handle_hash)
);
create table if not exists ambassadors_local_telegram_feedback.dispositions(
 id uuid primary key default gen_random_uuid(),command_id uuid not null unique references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
 org_id text not null,customer_id text not null references public.customers(id) on delete cascade,actor_id text not null check(actor_id='manager_demo'),
 original_reason_code text,original_step text not null check(original_step in ('queued','preparing','reasoning','delivery','done')),
 original_version integer not null check(original_version>0),created_at timestamptz not null default clock_timestamp()
);
create or replace function ambassadors_local_telegram_feedback.freeze_request_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if row(new.origin,new.source_handle_hash,new.expires_at) is distinct from row(old.origin,old.source_handle_hash,old.expires_at) then raise exception 'CONFLICT';end if;
 return new;
end $$;
drop trigger if exists telegram_refresh_source_immutable on ambassadors_local_telegram_feedback.refreshes;
create trigger telegram_refresh_source_immutable before update on ambassadors_local_telegram_feedback.refreshes for each row execute function ambassadors_local_telegram_feedback.freeze_request_source();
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
  foreach v_table in array array['interactions','refreshes','callbacks','consumed_handles','dispositions'] loop
    execute format('alter table ambassadors_local_telegram_feedback.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_telegram_feedback.%I from public,anon,authenticated',v_table);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram_feedback' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram_feedback.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
grant select,insert,update on ambassadors_local_telegram_feedback.interactions,ambassadors_local_telegram_feedback.refreshes to service_role;
grant select,insert on ambassadors_local_telegram_feedback.callbacks,ambassadors_local_telegram_feedback.consumed_handles,ambassadors_local_telegram_feedback.dispositions to service_role;
drop trigger if exists telegram_fresh_handle_immutable on ambassadors_local_telegram_feedback.consumed_handles;
create trigger telegram_fresh_handle_immutable before update on ambassadors_local_telegram_feedback.consumed_handles for each row execute function ambassadors_local_telegram_feedback.immutable_callback();
drop trigger if exists telegram_refresh_disposition_immutable on ambassadors_local_telegram_feedback.dispositions;
create trigger telegram_refresh_disposition_immutable before update on ambassadors_local_telegram_feedback.dispositions for each row execute function ambassadors_local_telegram_feedback.immutable_callback();
create or replace function ambassadors_local_telegram_feedback.disposition_dto(d ambassadors_local_telegram_feedback.dispositions)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',d.id,'commandId',d.command_id,'customerId',d.customer_id,'actorId',d.actor_id,
  'originalReasonCode',d.original_reason_code,'originalStep',d.original_step,'originalVersion',d.original_version,'createdAt',d.created_at);
$$;
create or replace function ambassadors_local_telegram_feedback.dto(r ambassadors_local_telegram_feedback.refreshes)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'sourceTaskId',r.source_task_id,'sourceProductId',r.source_product_id,'sourceReceiptId',r.source_id,
  'feedbackRevision',r.feedback_revision,'brainRevision',r.brain_revision,'origin',r.origin,'expiresAt',r.expires_at,
  'disposition',(select ambassadors_local_telegram_feedback.disposition_dto(d) from ambassadors_local_telegram_feedback.dispositions d where d.command_id=r.id),'state',r.state,'step',r.step,'version',r.version,'reasonCode',r.reason_code,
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
 select * into r from ambassadors_local_telegram_feedback.refreshes where source_id=(v_source->>'id')::uuid and feedback_revision=v_revision and brain_revision=v_brain and origin='feedback_refresh';
 if not found then
 insert into ambassadors_local_telegram_feedback.refreshes(org_id,customer_id,source_id,source_task_id,source_product_id,feedback_revision,brain_revision,memory_consent_id,bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
 values(p_org,v_customer,(v_source->>'id')::uuid,(v_source->>'task_id')::uuid,v_source->>'product_id',v_revision,v_brain,v_memory,p_bot_digest,
   (v_source->>'contact_id')::uuid,(v_source->>'contact_revision')::integer,v_source->>'contact_purpose',
   least((v_source->>'expires_at')::timestamptz,clock_timestamp()+interval '15 minutes')) on conflict(source_id,feedback_revision,brain_revision) where origin='feedback_refresh' do nothing returning * into r;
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
 if r.origin='fresh_request' and exists(select 1 from ambassadors_local_telegram_feedback.dispositions where command_id=r.id) then return 'REQUEST_RELEASED';end if;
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
   elsif exists(select 1 from ambassadors_local_telegram_feedback.dispositions where command_id=r.id) then
     update ambassadors_local_telegram_feedback.refreshes set checked_at=clock_timestamp() where id=r.id;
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
 select * into r from ambassadors_local_telegram_feedback.refreshes where state='queued' and not exists(select 1 from ambassadors_local_telegram_feedback.dispositions d where d.command_id=refreshes.id) order by created_at,id limit 1 for no key update skip locked;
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
 if r.origin='fresh_request' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if ambassadors_local_telegram_feedback.delivery_proven(r) then
   update ambassadors_local_telegram_feedback.refreshes set state='accepted',step='done',delivery_receipt_id=(select id from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id),
    reason_code=null,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
   return ambassadors_local_telegram_feedback.claim_dto(r,p_owner);
  end if;
 end if;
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
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;v_state text;v_parent uuid;v_reason text;v_policy text;v_prior_work boolean;v_task public.agent_tasks%rowtype;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR','REQUEST_RELEASED')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_telegram_feedback.owned(p_id,p_owner,p_fence);v_state:=p_state;v_reason:=p_reason;
 if ambassadors_local_telegram_feedback.delivery_proven(r) then
   v_state:='accepted';select id into v_parent from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='telegram-feedback-send-'||r.id;
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif p_state='skipped' and p_reason='NO_RECOMMENDATIONS' then
   if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
   -- Canonical task mutations take the customer lock first; no task lock is needed here.
   perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
   v_policy:=ambassadors_local_telegram_feedback.policy(r);
   v_prior_work:=r.step in ('reasoning','delivery') or coalesce(r.reason_code='PROVIDER_OUTCOME_UNKNOWN',false)
     or (r.checkpoint ? 'modelStarted' and r.checkpoint->'modelStarted' is distinct from 'false'::jsonb)
     or (r.checkpoint ? 'deliveryStarted' and r.checkpoint->'deliveryStarted' is distinct from 'false'::jsonb)
     or r.reasoning_receipt_id is not null or r.delivery_receipt_id is not null
     or r.checkpoint ?| array['reasoningReceiptId','deliveryReceiptId','requiredProductIds']
     or exists(select 1 from ambassadors_local_reasoning.receipts q where q.org_id=r.org_id
       and (q.idempotency_key='telegram-feedback-model-'||r.id or (q.customer_id=r.customer_id and q.task_id=r.task_id)))
     or exists(select 1 from ambassadors_local_telegram.receipts q where q.org_id=r.org_id
       and (q.idempotency_key='telegram-feedback-send-'||r.id or (q.customer_id=r.customer_id and q.task_id=r.task_id)))
     or exists(select 1 from ambassadors_local_telegram.children c join ambassadors_local_telegram.receipts q on q.id=c.parent_id
       where c.org_id=r.org_id and ((c.customer_id=r.customer_id and c.task_id=r.task_id)
         or (q.org_id=r.org_id and q.idempotency_key='telegram-feedback-send-'||r.id)));
   if v_policy is not null then
     v_reason:=v_policy;v_state:=case when v_prior_work then 'needs_attention' else 'skipped' end;
   else
     if v_prior_work then raise exception 'CONFLICT';end if;
     select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id
       and idempotency_key='telegram-feedback-task-'||r.id;
     if not found or v_task.version is distinct from r.task_version or v_task.brain_revision is distinct from r.brain_revision
       or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.kind<>'prepare_recommendations'
       or r.checkpoint->>'taskId' is distinct from v_task.id::text or r.checkpoint->>'taskVersion' is distinct from v_task.version::text
       or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready'
       or jsonb_typeof(v_task.checkpoint_json#>'{proposals,proposals}') is distinct from 'array' then raise exception 'CONFLICT';end if;
     if jsonb_array_length(v_task.checkpoint_json#>'{proposals,proposals}')<>0 then raise exception 'CONFLICT';end if;
   end if;
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_telegram_feedback.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_telegram_feedback.refreshes set state=v_state,step='done',reason_code=case when v_state='accepted' then null else v_reason end,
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
create or replace function public.ambassadors_local_telegram_feedback_fresh_resolve(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
  or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT';end if;
 select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
  'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'productId',r.product_id,
  'sourceComponentId',cb.source_component_id,'actionName',cb.action_name,'childReceiptId',r.id,'receiptId',r.parent_id,'expiresAt',cb.expires_at,'messageId',r.message_id) into result
 from ambassadors_local_telegram.product_callbacks cb join ambassadors_local_telegram.children r on r.id=cb.child_id
 join ambassadors_local_telegram.receipts parent on parent.id=r.parent_id and parent.org_id=r.org_id and parent.customer_id=r.customer_id
  and parent.task_id=r.task_id and parent.task_version=r.task_version and parent.chat_hash=r.chat_hash
  and parent.contact_id=r.contact_id and parent.contact_revision=r.contact_revision and parent.contact_purpose=r.contact_purpose
 join ambassadors_local_contacts.contacts contact on contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id
 join public.customers customer on customer.id=r.customer_id and customer.org_id=r.org_id
 where r.org_id=p_org and r.chat_hash=p_chat_hash and cb.handle_hash=p_handle_hash and cb.expires_at>clock_timestamp()
  and cb.action_name='request_fresh_recommendations' and cb.source_component_id='fresh-recommendations-0' and cb.expected_feedback_revision is null
  and cb.contact_id=r.contact_id and cb.contact_revision=r.contact_revision and cb.contact_purpose=r.contact_purpose
  and r.status='accepted' and coalesce(length(r.message_id),0)>0
  and contact.status='active' and contact.mode='customer_linked' and contact.verified_at is not null
  and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.purpose='transactional_and_proactive'
  and contact.bot_digest=p_bot_digest and contact.sender_id=contact.chat_id and contact.chat_id ~ '^[1-9][0-9]{0,15}$'
  and case when contact.chat_id ~ '^[1-9][0-9]{0,15}$' then contact.chat_id::numeric<=9007199254740991 else false end
  and encode(public.digest(contact.chat_id,'sha256'),'hex')=p_chat_hash;
 if result is null then raise exception 'NOT_FOUND';end if;return result;
end $$;
create or replace function public.ambassadors_local_telegram_feedback_fresh_request(
 p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_old ambassadors_local_telegram_feedback.callbacks%rowtype;h ambassadors_local_telegram_feedback.consumed_handles%rowtype;
 r ambassadors_local_telegram_feedback.refreshes%rowtype;binding jsonb;fresh jsonb;v_fingerprint text;v_customer text;v_result jsonb;
 v_agent public.customer_agents%rowtype;v_revision integer;v_memory uuid;v_now timestamptz;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
  or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' or p_message_id is null or p_message_id !~ '^[1-9][0-9]{0,19}$'
  or p_callback_id is null or length(p_callback_id) not between 1 and 128 or p_update_id is null or p_update_id<0 or p_update_id>9007199254740991 then raise exception 'INVALID_INPUT';end if;
 v_fingerprint:=ambassadors_local_telegram_feedback.callback_fingerprint(p_org,p_bot_digest,p_chat_hash,p_handle_hash,p_message_id,p_callback_id,p_update_id);
 perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-callback:'||p_bot_digest||':'||p_callback_id,0));
 perform pg_advisory_xact_lock(hashtextextended('telegram-feedback-update:'||p_bot_digest||':'||p_update_id::text,0));
 select * into v_old from ambassadors_local_telegram_feedback.callbacks where bot_digest=p_bot_digest and (callback_id=p_callback_id or update_id=p_update_id);
 if found then if v_old.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_old.result_json;end if;
 perform pg_advisory_xact_lock(hashtextextended('telegram-fresh-handle:'||p_bot_digest||':'||p_handle_hash,0));
 select * into h from ambassadors_local_telegram_feedback.consumed_handles where bot_digest=p_bot_digest and handle_hash=p_handle_hash;
 if found then
  if h.org_id<>p_org or h.chat_hash<>p_chat_hash or h.message_id<>p_message_id then raise exception 'CONFLICT';end if;
  select * into r from ambassadors_local_telegram_feedback.refreshes where id=h.refresh_id and org_id=h.org_id and customer_id=h.customer_id
   and source_id=h.source_id and origin='fresh_request' and source_handle_hash=p_handle_hash and bot_digest=p_bot_digest;
  if not found then raise exception 'CONFLICT';end if;
  v_result:=jsonb_build_object('outcome','already_requested','customerId',h.customer_id,'childReceiptId',h.source_id,'command',ambassadors_local_telegram_feedback.dto(r));
 else
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  binding:=public.ambassadors_local_telegram_feedback_fresh_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  if binding->>'messageId' is distinct from p_message_id then raise exception 'CONFLICT';end if;v_customer:=binding->>'customerId';
  perform 1 from public.customers where org_id=p_org and id=v_customer for update;
  perform 1 from ambassadors_local_contacts.contacts where id=(binding->>'contactId')::uuid for share;
  select * into v_agent from public.customer_agents where org_id=p_org and customer_id=v_customer and status='active' for share;
  if not found then raise exception 'CONSENT_REQUIRED';end if;
  v_now:=clock_timestamp();
  fresh:=public.ambassadors_local_telegram_feedback_fresh_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  if fresh is distinct from binding then raise exception 'CONFLICT';end if;
  if not exists(select 1 from public.customers where org_id=p_org and id=v_customer and consented)
   or public.ambassadors_local_telegram_contact_resolve(p_org,v_customer,p_bot_digest,'proactive',(fresh->>'contactId')::uuid,(fresh->>'contactRevision')::integer) is null then raise exception 'CONSENT_REQUIRED';end if;
  if exists(select 1 from ambassadors_local_telegram_feedback.refreshes pending where pending.org_id=p_org and pending.customer_id=v_customer and pending.origin='fresh_request'
    and pending.state in ('queued','running','needs_attention') and not exists(select 1 from ambassadors_local_telegram_feedback.dispositions d where d.command_id=pending.id)) then
   v_result:=jsonb_build_object('outcome','request_in_progress','customerId',v_customer,'childReceiptId',(fresh->>'childReceiptId')::uuid,'command',null);
  else
   select coalesce((select revision from ambassadors_local_feedback.revisions where org_id=p_org and customer_id=v_customer),0) into v_revision;
   select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=v_customer and customer_agent_id=v_agent.id
    and purpose='recommendations' and revoked_at is null and expires_at>v_now order by created_at desc,id desc limit 1;
   insert into ambassadors_local_telegram_feedback.refreshes(org_id,customer_id,source_id,source_task_id,source_product_id,feedback_revision,brain_revision,memory_consent_id,
    bot_digest,contact_id,contact_revision,contact_purpose,expires_at,origin,source_handle_hash)
    values(p_org,v_customer,(fresh->>'childReceiptId')::uuid,(fresh->>'taskId')::uuid,fresh->>'productId',v_revision,v_agent.brain_revision,v_memory,
     p_bot_digest,(fresh->>'contactId')::uuid,(fresh->>'contactRevision')::integer,fresh->>'contactPurpose',least((fresh->>'expiresAt')::timestamptz,v_now+interval '15 minutes'),'fresh_request',p_handle_hash) returning * into r;
   insert into ambassadors_local_telegram_feedback.consumed_handles(bot_digest,handle_hash,org_id,customer_id,source_id,refresh_id,chat_hash,message_id,binding_json)
    values(p_bot_digest,p_handle_hash,p_org,v_customer,r.source_id,r.id,p_chat_hash,p_message_id,fresh);
   v_result:=jsonb_build_object('outcome','requested','customerId',v_customer,'childReceiptId',r.source_id,'command',ambassadors_local_telegram_feedback.dto(r));
   perform public.ambassadors_emit_event(p_org,null,'telegram_fresh_request_queued','customer','ok','recommendations.fresh_request',null,null,
    'The customer requested one fresh recommendation experience.',jsonb_build_object('customerId',v_customer,'commandId',r.id));
  end if;
 end if;
 insert into ambassadors_local_telegram_feedback.callbacks(bot_digest,callback_id,update_id,fingerprint,customer_id,source_id,refresh_id,result_json)
  values(p_bot_digest,p_callback_id,p_update_id,v_fingerprint,v_result->>'customerId',(v_result->>'childReceiptId')::uuid,(v_result->'command'->>'id')::uuid,v_result);
 return v_result;
exception when unique_violation then raise exception 'CONFLICT';
end $$;
create or replace function public.ambassadors_local_telegram_feedback_refresh_release(
 p_org text,p_actor text,p_customer text,p_id uuid,p_expected_version integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;d ambassadors_local_telegram_feedback.dispositions%rowtype;v_request jsonb;v_result jsonb;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_customer is null or p_id is null or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 v_request:=jsonb_build_object('actorId',p_actor,'customerId',p_customer,'commandId',p_id,'expectedVersion',p_expected_version);
 v_result:=public.ambassadors_mutation_replay(p_org,'telegram_fresh_request_release',p_key,v_request);if v_result is not null then return v_result;end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
 select * into r from ambassadors_local_telegram_feedback.refreshes where id=p_id and org_id=p_org and customer_id=p_customer for no key update;
 if not found then raise exception 'NOT_FOUND';end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org for update;
 if r.origin<>'fresh_request' or r.state<>'needs_attention' or r.version<>p_expected_version
  or (r.lease_until is not null and r.lease_until>clock_timestamp()) or exists(select 1 from ambassadors_local_telegram_feedback.dispositions where command_id=r.id)
  or ambassadors_local_telegram_feedback.delivery_proven(r) then raise exception 'CONFLICT';end if;
 insert into ambassadors_local_telegram_feedback.dispositions(command_id,org_id,customer_id,actor_id,original_reason_code,original_step,original_version)
  values(r.id,p_org,p_customer,p_actor,r.reason_code,r.step,r.version) returning * into d;
 update ambassadors_local_telegram_feedback.refreshes set version=version+1,fence=fence+1,owner=null,lease_until=null,updated_at=clock_timestamp() where id=r.id returning * into r;
 v_result:=jsonb_build_object('command',ambassadors_local_telegram_feedback.dto(r),'disposition',ambassadors_local_telegram_feedback.disposition_dto(d));
 perform public.ambassadors_save_mutation(p_org,'telegram_fresh_request_release',p_key,v_request,v_result);
 perform public.ambassadors_emit_event(p_org,null,'telegram_fresh_request_released','manager','ok','recommendations.release',null,null,
  'A manager allowed another customer request without retrying the earlier uncertain work.',jsonb_build_object('customerId',p_customer,'commandId',r.id,'dispositionId',d.id));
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
