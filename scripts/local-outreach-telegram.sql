-- Explicitly opted-in local Telegram demo. No hosted installation or raw message/contact storage.
begin;
do $$ begin
  if current_database() <> 'ambassadors_demo_20261028' then
    raise exception 'Refusing Telegram storage outside the isolated local demo database';
  end if;
end $$;

create schema if not exists ambassadors_local_telegram;
revoke all on schema ambassadors_local_telegram from public, anon, authenticated;
grant usage on schema ambassadors_local_telegram to service_role;
create table if not exists ambassadors_local_telegram.receipts (
  id uuid primary key default gen_random_uuid(), org_id text not null,
  customer_id text not null,
  task_id uuid not null, task_version integer not null check(task_version>=0),
  idempotency_key text not null, fingerprint text not null, chat_hash text not null,
  contact_id uuid, contact_revision integer, contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive')),
  status text not null default 'sending' check(status in ('sending','accepted','failed','unknown')),
  message_id text, provider_status text, error_code text,
  created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key), unique(org_id,customer_id,task_id,task_version)
);
alter table ambassadors_local_telegram.receipts add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.receipts add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.receipts add column if not exists contact_purpose text;
alter table ambassadors_local_telegram.receipts drop constraint if exists receipts_customer_id_check;
create table if not exists ambassadors_local_telegram.callbacks (
  handle_hash text primary key, receipt_id uuid not null references ambassadors_local_telegram.receipts(id),
  source_component_id text not null, action_name text not null check(action_name in ('resume_task','cancel_task')),
  expires_at timestamptz not null, contact_id uuid, contact_revision integer, contact_purpose text
);
alter table ambassadors_local_telegram.callbacks add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.callbacks add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.callbacks add column if not exists contact_purpose text;
create table if not exists ambassadors_local_telegram.offsets (bot_digest text primary key, update_offset bigint not null default 0);
alter table ambassadors_local_telegram.receipts enable row level security;
alter table ambassadors_local_telegram.callbacks enable row level security;
alter table ambassadors_local_telegram.offsets enable row level security;
revoke all on all tables in schema ambassadors_local_telegram from public,anon,authenticated;
grant select,insert,update on all tables in schema ambassadors_local_telegram to service_role;
do $$ declare t text; begin
  foreach t in array array['receipts','callbacks','offsets'] loop
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram.%I for all to service_role using (true) with check (true)',t);
    end if;
  end loop;
end $$;

create or replace function ambassadors_local_telegram.receipt_json(r ambassadors_local_telegram.receipts, p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,
    'status',r.status,'messageId',r.message_id,'providerStatus',r.provider_status,'errorCode',r.error_code,
    'createdAt',r.created_at,'updatedAt',r.updated_at,'newlyReserved',p_new);
$$;
revoke all on function ambassadors_local_telegram.receipt_json(ambassadors_local_telegram.receipts,boolean) from public;
grant execute on function ambassadors_local_telegram.receipt_json(ambassadors_local_telegram.receipts,boolean) to service_role;

drop function if exists public.ambassadors_local_telegram_reserve(text,text,uuid,integer,text,text,text,jsonb);
create or replace function public.ambassadors_local_telegram_reserve(
  p_org text,p_actor text,p_task uuid,p_task_version integer,p_key text,p_fingerprint text,p_chat_hash text,p_callbacks jsonb,
  p_bot_digest text default null,p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype; cb jsonb; task_row record; message_preference text;contact jsonb;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  perform 1 from public.customers where org_id=p_org and id=p_actor for update;
  select p.message_preference into message_preference from ambassadors_local_context.profiles p
    where p.org_id=p_org and p.customer_id=p_actor for update;
  if found and message_preference<>'proactive' then raise exception 'CONSENT_REQUIRED'; end if;
  if p_task_version is null or p_task_version<0 or length(p_key) not between 8 and 160 or p_key<>trim(p_key)
    or p_fingerprint !~ '^[a-f0-9]{64}$' or p_chat_hash !~ '^[a-f0-9]{64}$' or p_bot_digest !~ '^[a-f0-9]{64}$'
    or p_contact_id is null or p_contact_revision is null or p_contact_revision<1 or p_contact_purpose is distinct from 'transactional_and_proactive'
    or jsonb_typeof(p_callbacks)<>'array' or jsonb_array_length(p_callbacks)>2 then raise exception 'INVALID_INPUT'; end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_actor,p_bot_digest,'proactive',p_contact_id,p_contact_revision);
  if contact is null or contact->>'purpose' is distinct from p_contact_purpose
    or encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat_hash then raise exception 'CONSENT_REQUIRED'; end if;
  select t.*,a.status as agent_status,a.brain_revision as current_brain,c.consented into task_row
    from public.agent_tasks t join public.customer_agents a on a.id=t.customer_agent_id
    join public.customers c on c.id=t.customer_id and c.org_id=t.org_id
    where t.id=p_task and t.org_id=p_org and t.customer_id=p_actor for update of t,a,c;
  if not found or not task_row.consented or task_row.agent_status<>'active' then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('local-telegram:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.task_version<>p_task_version or r.fingerprint<>p_fingerprint or r.chat_hash<>p_chat_hash
      or r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
    if r.status='sending' and r.contact_id is null then raise exception 'CONFLICT'; end if;
    return ambassadors_local_telegram.receipt_json(r,false);
  end if;
  if task_row.version<>p_task_version or task_row.state='canceled' or task_row.brain_revision<>task_row.current_brain then raise exception 'CONFLICT'; end if;
  if exists(select 1 from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and task_version=p_task_version) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose)
    values(p_org,p_actor,p_task,p_task_version,p_key,p_fingerprint,p_chat_hash,p_contact_id,p_contact_revision,p_contact_purpose) returning * into r;
  for cb in select value from jsonb_array_elements(p_callbacks) loop
    if cb->>'handleHash' !~ '^[a-f0-9]{64}$' or cb->>'actionName' not in ('resume_task','cancel_task')
      or cb->>'sourceComponentId' <> (case when cb->>'actionName'='resume_task' then 'resume-task' else 'cancel-task' end)
      or (cb->>'expiresAt')::timestamptz<=clock_timestamp() or (cb->>'expiresAt')::timestamptz>clock_timestamp()+interval '1 hour'
      or (cb->>'actionName'='resume_task' and task_row.state='input_required') then raise exception 'INVALID_INPUT'; end if;
    insert into ambassadors_local_telegram.callbacks(handle_hash,receipt_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose)
      values(cb->>'handleHash',r.id,cb->>'sourceComponentId',cb->>'actionName',(cb->>'expiresAt')::timestamptz,p_contact_id,p_contact_revision,p_contact_purpose);
  end loop;
  perform public.ambassadors_emit_event(p_org,null,'telegram_send_reserved','customer','ok','telegram.send',null,null,
    'A local Telegram message was reserved.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'taskVersion',p_task_version));
  return ambassadors_local_telegram.receipt_json(r,true);
end $$;

drop function if exists public.ambassadors_local_telegram_settle(text,text,uuid,text,text,text,text,text);
create or replace function public.ambassadors_local_telegram_settle(
  p_org text,p_actor text,p_task uuid,p_key text,p_fingerprint text,p_status text,p_message_id text,p_error_code text,
  p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('accepted','failed','unknown') or (p_status='accepted' and coalesce(length(p_message_id),0)=0)
    or coalesce(length(p_message_id),0)>128 or coalesce(length(p_error_code),0)>80 then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and idempotency_key=p_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.fingerprint<>p_fingerprint then raise exception 'CONFLICT'; end if;
  if r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
  if r.status<>'sending' then return ambassadors_local_telegram.receipt_json(r,false); end if;
  update ambassadors_local_telegram.receipts set status=p_status,provider_status=p_status,message_id=coalesce(p_message_id,message_id),error_code=p_error_code,updated_at=clock_timestamp() where id=r.id returning * into r;
  perform public.ambassadors_emit_event(p_org,null,'telegram_send_'||p_status,'customer','ok','telegram.send',null,null,
    'The local Telegram attempt has a persisted provider outcome.',jsonb_build_object('receiptId',r.id,'taskId',p_task,'status',p_status));
  return ambassadors_local_telegram.receipt_json(r,false);
end $$;
create or replace function public.ambassadors_local_telegram_note_intro(p_org text,p_actor text,p_task uuid,p_key text,p_fingerprint text,p_message_id text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or p_message_id is null or length(p_message_id)>128 then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and idempotency_key=p_key for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.fingerprint<>p_fingerprint or (r.message_id is not null and r.message_id<>p_message_id) then raise exception 'CONFLICT'; end if;
  update ambassadors_local_telegram.receipts set message_id=p_message_id,provider_status='intro_accepted',updated_at=clock_timestamp() where id=r.id and status='sending';
end $$;

create or replace function public.ambassadors_local_telegram_get(p_org text,p_actor text,p_task uuid,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.receipts%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  select * into r from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=p_actor and task_id=p_task and id=p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return ambassadors_local_telegram.receipt_json(r,false);
end $$;

create or replace function public.ambassadors_local_telegram_resolve_callback(p_org text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,
    'sourceComponentId',c.source_component_id,'actionName',c.action_name,'receiptId',r.id,'expiresAt',c.expires_at,'messageId',r.message_id)
    into result from ambassadors_local_telegram.callbacks c join ambassadors_local_telegram.receipts r on r.id=c.receipt_id
    where r.org_id=p_org and r.chat_hash=p_chat_hash and c.handle_hash=p_handle_hash and c.expires_at>clock_timestamp()
      and r.status='accepted' and r.message_id is not null
      and exists(select 1 from ambassadors_local_contacts.contacts contact join public.customers customer on customer.id=contact.customer_id and customer.org_id=contact.org_id
        where contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id and contact.status='active'
          and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.purpose='transactional_and_proactive'
          and customer.consented and coalesce((select profile.message_preference from ambassadors_local_context.profiles profile
            where profile.org_id=contact.org_id and profile.customer_id=contact.customer_id),'proactive')='proactive'
          and encode(public.digest(contact.chat_id,'sha256'),'hex')=r.chat_hash);
  if result is null then raise exception 'NOT_FOUND'; end if;
  return result;
end $$;

create or replace function public.ambassadors_local_telegram_get_offset(p_bot_digest text)
returns bigint language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_bot_digest !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  return coalesce((select update_offset from ambassadors_local_telegram.offsets where bot_digest=p_bot_digest),0);
end $$;
create or replace function public.ambassadors_local_telegram_set_offset(p_bot_digest text,p_offset bigint)
returns bigint language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result bigint;
begin
  if p_bot_digest !~ '^[a-f0-9]{64}$' or p_offset is null or p_offset<0 then raise exception 'INVALID_INPUT'; end if;
  insert into ambassadors_local_telegram.offsets(bot_digest,update_offset) values(p_bot_digest,p_offset)
    on conflict(bot_digest) do update set update_offset=greatest(ambassadors_local_telegram.offsets.update_offset,excluded.update_offset)
    returning update_offset into result;
  return result;
end $$;

do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_telegram_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
