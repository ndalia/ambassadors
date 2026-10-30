-- Customer-only, source-bound Telegram permission reduction; no provider effects.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028'
    or inet_server_addr() is null or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet)
    or inet_server_port() is distinct from 54329 then raise exception 'Telegram preferences require the isolated loopback database'; end if;
end $$;
create schema if not exists ambassadors_local_telegram_preferences;
revoke all on schema ambassadors_local_telegram_preferences from public,anon,authenticated;
grant usage on schema ambassadors_local_telegram_preferences to service_role;
create table if not exists ambassadors_local_telegram_preferences.pauses(
  id uuid primary key default gen_random_uuid(),org_id text not null,bot_digest text not null,handle_hash text not null,
  customer_id text not null references public.customers(id) on delete cascade,child_id uuid not null references ambassadors_local_telegram.children(id),
  binding_json jsonb not null,message_id text not null,callback_id text not null,update_id bigint not null,
  previous_preference text not null check(previous_preference in ('proactive','transactional','none')),
  preference text not null check(preference in ('transactional','none')),changed boolean not null,
  previous_context_revision integer not null,context_revision integer not null,
  applied_at timestamptz not null default clock_timestamp(),unique(bot_digest,handle_hash)
);
alter table ambassadors_local_telegram_preferences.pauses enable row level security;
revoke all on ambassadors_local_telegram_preferences.pauses from public,anon,authenticated,service_role;
grant select,insert on ambassadors_local_telegram_preferences.pauses to service_role;
do $$ begin
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram_preferences' and tablename='pauses' and policyname='service_only') then
    create policy service_only on ambassadors_local_telegram_preferences.pauses for all to service_role using(true) with check(true);
  end if;
end $$;
create or replace function ambassadors_local_telegram_preferences.receipt(r ambassadors_local_telegram_preferences.pauses,p_replayed boolean)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'customerId',r.customer_id,'childReceiptId',r.child_id,
    'previousPreference',r.previous_preference,'preference',r.preference,'changed',r.changed,'replayed',p_replayed,
    'previousContextRevision',r.previous_context_revision,'contextRevision',r.context_revision,'appliedAt',r.applied_at);
$$;
create or replace function public.ambassadors_local_telegram_pause_resolve(p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  if p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_handle_hash is null or p_handle_hash !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT'; end if;
  select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'productId',r.product_id,
    'sourceComponentId',cb.source_component_id,'actionName',cb.action_name,'childReceiptId',r.id,'receiptId',r.parent_id,
    'expiresAt',cb.expires_at,'messageId',r.message_id) into result
    from ambassadors_local_telegram.product_callbacks cb
    join ambassadors_local_telegram.children r on r.id=cb.child_id
    join ambassadors_local_telegram.receipts parent on parent.id=r.parent_id and parent.org_id=r.org_id and parent.customer_id=r.customer_id
      and parent.task_id=r.task_id and parent.task_version=r.task_version and parent.chat_hash=r.chat_hash
      and parent.contact_id=r.contact_id and parent.contact_revision=r.contact_revision and parent.contact_purpose=r.contact_purpose
    join ambassadors_local_contacts.contacts contact on contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id
    join public.customers customer on customer.id=r.customer_id and customer.org_id=r.org_id
    where r.org_id=p_org and r.chat_hash=p_chat_hash and cb.handle_hash=p_handle_hash and cb.expires_at>clock_timestamp()
      and cb.action_name='pause_recommendations' and cb.source_component_id='pause-recommendations-0'
      and cb.contact_id=r.contact_id and cb.contact_revision=r.contact_revision and cb.contact_purpose=r.contact_purpose
      and r.status='accepted' and coalesce(length(r.message_id),0)>0 and customer.consented
      and contact.status='active' and contact.mode='customer_linked' and contact.verified_at is not null
      and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.bot_digest=p_bot_digest
      and contact.sender_id=contact.chat_id and contact.chat_id ~ '^[1-9][0-9]{0,15}$'
      and case when contact.chat_id ~ '^[1-9][0-9]{0,15}$' then contact.chat_id::numeric<=9007199254740991 else false end
      and encode(public.digest(contact.chat_id,'sha256'),'hex')=p_chat_hash;
  if result is null then raise exception 'NOT_FOUND'; end if;
  return result;
end $$;
create or replace function public.ambassadors_local_telegram_pause_apply(
  p_org text,p_bot_digest text,p_chat_hash text,p_handle_hash text,p_message_id text,p_callback_id text,p_update_id bigint
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare binding jsonb;fresh jsonb;customer text;key text;r ambassadors_local_telegram_preferences.pauses%rowtype;
  before_preference text;after_preference text;before_revision integer;after_revision integer;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT'; end if;
  if p_message_id is null or p_message_id !~ '^[1-9][0-9]{0,19}$' or p_callback_id is null or length(p_callback_id) not between 1 and 128
    or p_update_id is null or p_update_id<0 or p_update_id>9007199254740991 then raise exception 'INVALID_INPUT'; end if;
  binding:=public.ambassadors_local_telegram_pause_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  customer:=binding->>'customerId';key:='telegram-pause:'||p_bot_digest||':'||p_handle_hash;
  perform pg_advisory_xact_lock(hashtextextended('telegram-pause:'||p_bot_digest||':'||p_handle_hash,0));
  -- Match the canonical setter's lock before acquiring its customer row.
  perform pg_advisory_xact_lock(hashtextextended('context:'||p_org||':'||customer||':'||key,0));
  perform 1 from public.customers where org_id=p_org and id=customer for update;
  perform 1 from ambassadors_local_contacts.contacts where id=(binding->>'contactId')::uuid for share;
  fresh:=public.ambassadors_local_telegram_pause_resolve(p_org,p_bot_digest,p_chat_hash,p_handle_hash);
  if fresh is distinct from binding or fresh->>'messageId' is distinct from p_message_id then raise exception 'CONFLICT'; end if;
  select * into r from ambassadors_local_telegram_preferences.pauses where bot_digest=p_bot_digest and handle_hash=p_handle_hash;
  if found then
    if r.org_id<>p_org or r.customer_id<>customer or r.binding_json is distinct from fresh or r.message_id<>p_message_id then raise exception 'CONFLICT'; end if;
    return ambassadors_local_telegram_preferences.receipt(r,true);
  end if;
  select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=customer),'proactive'),
    coalesce((select revision from ambassadors_local_context.profiles where org_id=p_org and customer_id=customer),0)
    into before_preference,before_revision;
  after_preference:=case when before_preference='proactive' then 'transactional' else before_preference end;
  if before_preference='proactive' then perform public.ambassadors_local_context_preference(p_org,customer,'transactional',key); end if;
  select coalesce((select revision from ambassadors_local_context.profiles where org_id=p_org and customer_id=customer),0) into after_revision;
  insert into ambassadors_local_telegram_preferences.pauses(org_id,bot_digest,handle_hash,customer_id,child_id,binding_json,message_id,callback_id,update_id,
    previous_preference,preference,changed,previous_context_revision,context_revision)
    values(p_org,p_bot_digest,p_handle_hash,customer,(fresh->>'childReceiptId')::uuid,fresh,p_message_id,p_callback_id,p_update_id,
      before_preference,after_preference,before_preference<>after_preference,before_revision,after_revision) returning * into r;
  return ambassadors_local_telegram_preferences.receipt(r,false);
end $$;
revoke all on function ambassadors_local_telegram_preferences.receipt(ambassadors_local_telegram_preferences.pauses,boolean) from public,anon,authenticated;
grant execute on function ambassadors_local_telegram_preferences.receipt(ambassadors_local_telegram_preferences.pauses,boolean) to service_role;
revoke all on function public.ambassadors_local_telegram_pause_resolve(text,text,text,text),public.ambassadors_local_telegram_pause_apply(text,text,text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.ambassadors_local_telegram_pause_resolve(text,text,text,text),public.ambassadors_local_telegram_pause_apply(text,text,text,text,text,text,bigint) to service_role;
notify pgrst,'reload schema';
commit;
