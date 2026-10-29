-- Local-only customer Telegram bindings. No messages, secrets, or destination migration.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Telegram contacts require the isolated loopback database'; end if;
end $$;
create schema if not exists ambassadors_local_contacts;
revoke all on schema ambassadors_local_contacts from public,anon,authenticated;
grant usage on schema ambassadors_local_contacts to service_role;
create table if not exists ambassadors_local_contacts.contacts(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),chat_id text not null,sender_id text,
  mode text not null check(mode in ('shared_demo','customer_linked')),status text not null check(status in ('active','revoked')),
  purpose text not null check(purpose in ('transactional','transactional_and_proactive')),revision integer not null check(revision>0),
  verified_at timestamptz,updated_at timestamptz not null default clock_timestamp(),unique(org_id,customer_id)
);
create unique index if not exists telegram_contact_private_owner on ambassadors_local_contacts.contacts(bot_digest,chat_id) where status='active' and mode='customer_linked';
create table if not exists ambassadors_local_contacts.challenges(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),challenge_hash text not null unique check(challenge_hash ~ '^[a-f0-9]{64}$'),
  browser_hash text not null check(browser_hash ~ '^[a-f0-9]{64}$'),purpose text not null check(purpose in ('transactional','transactional_and_proactive')),
  expected_contact_revision integer,issue_key text not null,state text not null default 'waiting_for_telegram' check(state in ('waiting_for_telegram','telegram_verified','confirmed','superseded')),
  expires_at timestamptz not null default clock_timestamp()+interval '10 minutes',chat_id text,sender_id text,verified_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),unique(org_id,customer_id,issue_key)
);
do $$ declare t text; begin
  foreach t in array array['contacts','challenges'] loop
    execute format('alter table ambassadors_local_contacts.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_contacts.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_contacts.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_contacts' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_contacts.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_contacts.customer(p_org text,p_actor text) returns void language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers where org_id=p_org and id=p_actor and consented) then raise exception 'UNAUTHORIZED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('telegram-contact:'||p_org||':'||p_actor,0));
end $$;
create or replace function ambassadors_local_contacts.dto(c ambassadors_local_contacts.contacts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',c.id,'mode',c.mode,'status',c.status,'purpose',c.purpose,'revision',c.revision,
    'recipientLabel',case when c.mode='shared_demo' then 'Workspace Telegram chat' else 'Your connected private Telegram chat' end,'verifiedAt',c.verified_at,'updatedAt',c.updated_at));
$$;
create or replace function public.ambassadors_local_telegram_contact_workspace(p_org text,p_actor text,p_browser_hash text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;l ambassadors_local_contacts.challenges%rowtype;result jsonb;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor;
  result:=jsonb_build_object('customerId',p_actor,'contact',case when c.id is null then null else ambassadors_local_contacts.dto(c) end);
  select * into l from ambassadors_local_contacts.challenges where org_id=p_org and customer_id=p_actor and browser_hash=p_browser_hash and expires_at>clock_timestamp()
    and state in ('waiting_for_telegram','telegram_verified') order by created_at desc limit 1;
  if found then result:=result||jsonb_build_object('pendingLink',jsonb_build_object('id',l.id,'state',l.state,'purpose',l.purpose,'expiresAt',l.expires_at)); end if;
  return result;
end $$;
create or replace function public.ambassadors_local_telegram_link_issue(p_org text,p_actor text,p_bot_digest text,p_browser_hash text,p_challenge_hash text,p_purpose text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;l ambassadors_local_contacts.challenges%rowtype;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  if p_bot_digest !~ '^[a-f0-9]{64}$' or p_browser_hash !~ '^[a-f0-9]{64}$' or p_challenge_hash !~ '^[a-f0-9]{64}$'
    or p_purpose not in ('transactional','transactional_and_proactive') or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  select * into l from ambassadors_local_contacts.challenges where org_id=p_org and customer_id=p_actor and issue_key=p_key;
  if found then
    if l.bot_digest<>p_bot_digest or l.browser_hash<>p_browser_hash or l.purpose<>p_purpose or l.expected_contact_revision is distinct from p_expected_revision then raise exception 'CONFLICT'; end if;
    raise exception using message='CONFLICT',detail=jsonb_build_object('reason','CREDENTIAL_ALREADY_ISSUED','receipt',jsonb_build_object('id',l.id,'customerId',l.customer_id,'expiresAt',l.expires_at))::text;
  end if;
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor for update;
  if c.revision is distinct from p_expected_revision then raise exception 'CONFLICT'; end if;
  update ambassadors_local_contacts.challenges set state='superseded' where org_id=p_org and customer_id=p_actor and state in ('waiting_for_telegram','telegram_verified');
  insert into ambassadors_local_contacts.challenges(org_id,customer_id,bot_digest,challenge_hash,browser_hash,purpose,expected_contact_revision,issue_key)
    values(p_org,p_actor,p_bot_digest,p_challenge_hash,p_browser_hash,p_purpose,p_expected_revision,p_key) returning * into l;
  return jsonb_build_object('customerId',p_actor,'id',l.id,'state',l.state,'expiresAt',l.expires_at);
end $$;
create or replace function public.ambassadors_local_telegram_link_proof(p_bot_digest text,p_challenge_hash text,p_chat_id text,p_sender_id text,p_private boolean)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare l ambassadors_local_contacts.challenges%rowtype;begin
  if p_private is distinct from true or p_chat_id is null or p_sender_id is null or p_chat_id<>p_sender_id or p_chat_id !~ '^[1-9][0-9]{0,19}$' then return '{"verified":false}'::jsonb; end if;
  select * into l from ambassadors_local_contacts.challenges where challenge_hash=p_challenge_hash and bot_digest=p_bot_digest;
  if not found then return '{"verified":false}'::jsonb; end if;
  perform ambassadors_local_contacts.customer(l.org_id,l.customer_id);
  select * into l from ambassadors_local_contacts.challenges where id=l.id for update;
  if l.expires_at<=clock_timestamp() or l.state not in ('waiting_for_telegram','telegram_verified') then return '{"verified":false}'::jsonb; end if;
  if l.state='telegram_verified' then return jsonb_build_object('verified',l.chat_id=p_chat_id and l.sender_id=p_sender_id); end if;
  update ambassadors_local_contacts.challenges set state='telegram_verified',chat_id=p_chat_id,sender_id=p_sender_id,verified_at=clock_timestamp() where id=l.id;
  return '{"verified":true}'::jsonb;
end $$;
create or replace function public.ambassadors_local_telegram_link_confirm(p_org text,p_actor text,p_id uuid,p_browser_hash text,p_expected_revision integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;l ambassadors_local_contacts.challenges%rowtype;request jsonb;replay jsonb;result jsonb;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  request:=jsonb_build_object('customerId',p_actor,'linkId',p_id,'browserHash',p_browser_hash,'expectedRevision',p_expected_revision);
  replay:=public.ambassadors_mutation_replay(p_org,'telegram_contact_confirm',p_key,request); if replay is not null then return replay; end if;
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor for update;
  select * into l from ambassadors_local_contacts.challenges where id=p_id and org_id=p_org and customer_id=p_actor and browser_hash=p_browser_hash for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if l.state<>'telegram_verified' or l.expires_at<=clock_timestamp() or c.revision is distinct from p_expected_revision or l.expected_contact_revision is distinct from p_expected_revision then raise exception 'CONFLICT'; end if;
  -- Serialize competing ownership claims even before a unique-index conflict can occur.
  perform pg_advisory_xact_lock(hashtextextended('telegram-chat:'||l.bot_digest||':'||l.chat_id,0));
  if exists(select 1 from ambassadors_local_contacts.contacts where bot_digest=l.bot_digest and chat_id=l.chat_id and mode='customer_linked' and status='active' and customer_id<>p_actor) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
    values(p_org,p_actor,l.bot_digest,l.chat_id,l.sender_id,'customer_linked','active',l.purpose,coalesce(c.revision,0)+1,l.verified_at)
    on conflict(org_id,customer_id) do update set bot_digest=excluded.bot_digest,chat_id=excluded.chat_id,sender_id=excluded.sender_id,mode=excluded.mode,status='active',purpose=excluded.purpose,
      revision=excluded.revision,verified_at=excluded.verified_at,updated_at=clock_timestamp();
  update ambassadors_local_contacts.challenges set state='confirmed' where id=l.id;
  result:=public.ambassadors_local_telegram_contact_workspace(p_org,p_actor,p_browser_hash);
  perform public.ambassadors_save_mutation(p_org,'telegram_contact_confirm',p_key,request,result); return result;
end $$;
create or replace function public.ambassadors_local_telegram_contact_change(p_org text,p_actor text,p_id uuid,p_action text,p_purpose text,p_expected_revision integer,p_key text,p_browser_hash text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;request jsonb;replay jsonb;result jsonb;begin
  perform ambassadors_local_contacts.customer(p_org,p_actor);
  if p_action not in ('revoke','purpose') or (p_action='purpose' and p_purpose not in ('transactional','transactional_and_proactive')) then raise exception 'INVALID_INPUT'; end if;
  request:=jsonb_build_object('customerId',p_actor,'contactId',p_id,'action',p_action,'purpose',p_purpose,'expectedRevision',p_expected_revision,'browserHash',p_browser_hash);
  replay:=public.ambassadors_mutation_replay(p_org,'telegram_contact_change',p_key,request); if replay is not null then return replay; end if;
  select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_actor and id=p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if c.revision<>p_expected_revision or c.status<>'active' then raise exception 'CONFLICT'; end if;
  update ambassadors_local_contacts.contacts set status=case when p_action='revoke' then 'revoked' else status end,purpose=case when p_action='purpose' then p_purpose else purpose end,
    revision=revision+1,updated_at=clock_timestamp() where id=c.id;
  update ambassadors_local_contacts.challenges set state='superseded' where org_id=p_org and customer_id=p_actor and state in ('waiting_for_telegram','telegram_verified');
  result:=public.ambassadors_local_telegram_contact_workspace(p_org,p_actor,p_browser_hash);
  perform public.ambassadors_save_mutation(p_org,'telegram_contact_change',p_key,request,result); return result;
end $$;
create or replace function public.ambassadors_local_telegram_contact_resolve(p_org text,p_customer text,p_bot_digest text,p_purpose text,p_contact_id uuid default null,p_revision integer default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c ambassadors_local_contacts.contacts%rowtype;pref text;begin
  if p_org is distinct from 'northline' or p_purpose not in ('transactional','proactive') then raise exception 'INVALID_INPUT'; end if;
  select x.* into c from ambassadors_local_contacts.contacts x join public.customers customer on customer.id=x.customer_id and customer.org_id=x.org_id
    where x.org_id=p_org and x.customer_id=p_customer and x.bot_digest=p_bot_digest and x.status='active' and customer.consented;
  if not found or (p_contact_id is not null and (c.id<>p_contact_id or c.revision is distinct from p_revision)) then return null; end if;
  select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive') into pref;
  if pref='none' or (p_purpose='proactive' and (pref<>'proactive' or c.purpose<>'transactional_and_proactive')) then return null; end if;
  return ambassadors_local_contacts.dto(c)||jsonb_build_object('customerId',p_customer,'botDigest',c.bot_digest,'chatId',c.chat_id);
end $$;
create or replace function public.ambassadors_local_telegram_contact_seed_demo(p_org text,p_bot_digest text,p_chat_id text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' or p_bot_digest !~ '^[a-f0-9]{64}$' or p_chat_id !~ '^[1-9][0-9]{0,19}$' then raise exception 'INVALID_INPUT'; end if;
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
    select p_org,id,p_bot_digest,p_chat_id,'shared_demo','active','transactional_and_proactive',1 from public.customers where org_id=p_org and id in ('maya','jordan','priya')
    on conflict(org_id,customer_id) do nothing;
end $$;
revoke all on all functions in schema ambassadors_local_contacts from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_contacts to service_role;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and (proname like 'ambassadors_local_telegram_contact_%' or proname like 'ambassadors_local_telegram_link_%') loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature); execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
