-- Local-only visual shopping receipts and signed product-action bindings.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Shopping storage requires the isolated local demo database'; end if;
end $$;
create table if not exists ambassadors_local_telegram.children (
  id uuid primary key default gen_random_uuid(),parent_id uuid not null references ambassadors_local_telegram.receipts(id),
  org_id text not null,customer_id text not null,task_id uuid not null,task_version integer not null,product_id text not null,
  chat_hash text not null,idempotency_key text not null,fingerprint text not null,
  contact_id uuid,contact_revision integer,contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive')),
  status text not null default 'sending' check(status in ('sending','accepted','failed','unknown')),
  message_id text,provider_status text,error_code text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key),unique(parent_id,product_id)
);
alter table ambassadors_local_telegram.children add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.children add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.children add column if not exists contact_purpose text;
create table if not exists ambassadors_local_telegram.product_callbacks (
  handle_hash text primary key,child_id uuid not null references ambassadors_local_telegram.children(id),
  source_component_id text not null,action_name text not null check(action_name in ('explain_product','choose_product','more_options')),
  expires_at timestamptz not null,contact_id uuid,contact_revision integer,contact_purpose text
);
alter table ambassadors_local_telegram.product_callbacks add column if not exists contact_id uuid;
alter table ambassadors_local_telegram.product_callbacks add column if not exists contact_revision integer;
alter table ambassadors_local_telegram.product_callbacks add column if not exists contact_purpose text;
create table if not exists ambassadors_local_telegram.selections (
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null,task_id uuid not null,task_version integer not null,
  product_id text not null,price_cents integer not null,idempotency_key text not null,created_at timestamptz not null default clock_timestamp(),
  unique(org_id,idempotency_key)
);
do $$ declare t text; begin
  foreach t in array array['children','product_callbacks','selections'] loop
    execute format('alter table ambassadors_local_telegram.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_telegram.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_telegram.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_telegram' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_telegram.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;

create or replace function ambassadors_local_telegram.child_json(r ambassadors_local_telegram.children,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'parentReceiptId',r.parent_id,'taskId',r.task_id,'customerId',r.customer_id,
    'taskVersion',r.task_version,'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,
    'productId',r.product_id,'status',r.status,'messageId',r.message_id,'providerStatus',r.provider_status,
    'errorCode',r.error_code,'createdAt',r.created_at,'updatedAt',r.updated_at,'newlyReserved',p_new);
$$;
revoke all on function ambassadors_local_telegram.child_json(ambassadors_local_telegram.children,boolean) from public;
grant execute on function ambassadors_local_telegram.child_json(ambassadors_local_telegram.children,boolean) to service_role;

drop function if exists public.ambassadors_local_telegram_child_reserve(text,text,uuid,uuid,integer,text,text,text,text,jsonb);
create or replace function public.ambassadors_local_telegram_child_reserve(
  p_org text,p_actor text,p_task uuid,p_parent_id uuid,p_task_version integer,p_product_id text,p_key text,p_fingerprint text,p_chat_hash text,p_callbacks jsonb,
  p_bot_digest text default null,p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null
) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare parent ambassadors_local_telegram.receipts%rowtype;r ambassadors_local_telegram.children%rowtype;cb jsonb;t record;message_preference text;contact jsonb;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  select p.message_preference into message_preference from ambassadors_local_context.profiles p
    where p.org_id=p_org and p.customer_id=p_actor for update;
  if found and message_preference<>'proactive' then raise exception 'CONSENT_REQUIRED'; end if;
  if length(p_key) not between 8 and 160 or p_fingerprint !~ '^[a-f0-9]{64}$' or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_bot_digest !~ '^[a-f0-9]{64}$' or p_contact_id is null or p_contact_revision is null or p_contact_revision<1
    or p_contact_purpose is distinct from 'transactional_and_proactive'
    or jsonb_typeof(p_callbacks)<>'array' or jsonb_array_length(p_callbacks)>3 then raise exception 'INVALID_INPUT'; end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_actor,p_bot_digest,'proactive',p_contact_id,p_contact_revision);
  if contact is null or contact->>'purpose' is distinct from p_contact_purpose
    or encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat_hash then raise exception 'CONSENT_REQUIRED'; end if;
  select x.version,x.state,x.brain_revision,a.brain_revision as current_brain,c.consented,c.budget_cents into t from public.agent_tasks x
    join public.customer_agents a on a.id=x.customer_agent_id join public.customers c on c.id=x.customer_id and c.org_id=x.org_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,a,c;
  if not found or not t.consented then raise exception 'NOT_FOUND'; end if;
  select * into parent from ambassadors_local_telegram.receipts where id=p_parent_id and org_id=p_org and customer_id=p_actor and task_id=p_task for update;
  if not found or parent.chat_hash<>p_chat_hash or parent.task_version<>p_task_version
    or parent.contact_id is distinct from p_contact_id or parent.contact_revision is distinct from p_contact_revision or parent.contact_purpose is distinct from p_contact_purpose then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('telegram-child:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_telegram.children where org_id=p_org and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.parent_id<>p_parent_id or r.product_id<>p_product_id or r.fingerprint<>p_fingerprint or r.chat_hash<>p_chat_hash
      or r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
    return ambassadors_local_telegram.child_json(r,false);
  end if;
  if t.version<>p_task_version or t.state<>'input_required' or t.brain_revision<>t.current_brain or parent.status not in ('sending','accepted') then raise exception 'CONFLICT'; end if;
  if not exists(select 1 from ambassadors_local_reasoning.receipts rr,jsonb_array_elements(rr.result_json->'candidateRationales') item
    join public.products p on p.id=item->>'productId' and p.org_id=p_org
    where rr.org_id=p_org and rr.customer_id=p_actor and rr.task_id=p_task and rr.task_version=p_task_version and rr.status='ready'
      and item->>'productId'=p_product_id and (item->>'priceCents')::integer=p.price_cents and p.price_cents<=t.budget_cents
      and exists(select 1 from public.inventory i where i.org_id=p_org and i.product_id=p.id and i.qty>0)) then raise exception 'CONFLICT'; end if;
  if exists(select 1 from ambassadors_local_telegram.children where parent_id=p_parent_id and product_id=p_product_id) then raise exception 'CONFLICT'; end if;
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose)
    values(p_parent_id,p_org,p_actor,p_task,p_task_version,p_product_id,p_chat_hash,p_key,p_fingerprint,p_contact_id,p_contact_revision,p_contact_purpose) returning * into r;
  for cb in select value from jsonb_array_elements(p_callbacks) loop
    if cb->>'handleHash' !~ '^[a-f0-9]{64}$' or cb->>'actionName' not in ('explain_product','choose_product','more_options')
      or length(cb->>'sourceComponentId') not between 1 and 160 or (cb->>'expiresAt')::timestamptz<=clock_timestamp()
      or (cb->>'expiresAt')::timestamptz>clock_timestamp()+interval '1 hour' then raise exception 'INVALID_INPUT'; end if;
    insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose)
      values(cb->>'handleHash',r.id,cb->>'sourceComponentId',cb->>'actionName',(cb->>'expiresAt')::timestamptz,p_contact_id,p_contact_revision,p_contact_purpose);
  end loop;
  return ambassadors_local_telegram.child_json(r,true);
end $$;

drop function if exists public.ambassadors_local_telegram_child_settle(text,text,uuid,uuid,text,text,text);
create or replace function public.ambassadors_local_telegram_child_settle(p_org text,p_actor text,p_task uuid,p_id uuid,p_status text,p_message_id text,p_error_code text,
  p_contact_id uuid default null,p_contact_revision integer default null,p_contact_purpose text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_telegram.children%rowtype;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('accepted','failed','unknown') or (p_status='accepted' and coalesce(length(p_message_id),0)=0) then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_telegram.children where id=p_id and org_id=p_org and customer_id=p_actor and task_id=p_task for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision or r.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT'; end if;
  if r.status='sending' then
    update ambassadors_local_telegram.children set status=p_status,message_id=p_message_id,provider_status=p_status,error_code=p_error_code,updated_at=clock_timestamp() where id=r.id returning * into r;
  end if;
  return ambassadors_local_telegram.child_json(r,false);
end $$;

create or replace function public.ambassadors_local_telegram_product_resolve_callback(p_org text,p_chat_hash text,p_handle_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  select jsonb_build_object('taskId',r.task_id,'customerId',r.customer_id,'taskVersion',r.task_version,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'productId',r.product_id,
    'sourceComponentId',c.source_component_id,'actionName',c.action_name,'childReceiptId',r.id,'receiptId',r.parent_id,
    'expiresAt',c.expires_at,'messageId',r.message_id) into result
    from ambassadors_local_telegram.product_callbacks c join ambassadors_local_telegram.children r on r.id=c.child_id
    where r.org_id=p_org and r.chat_hash=p_chat_hash and c.handle_hash=p_handle_hash and c.expires_at>clock_timestamp() and r.status='accepted' and r.message_id is not null
      and exists(select 1 from ambassadors_local_contacts.contacts contact join public.customers customer on customer.id=contact.customer_id and customer.org_id=contact.org_id
        where contact.id=r.contact_id and contact.org_id=r.org_id and contact.customer_id=r.customer_id and contact.status='active'
          and contact.revision=r.contact_revision and contact.purpose=r.contact_purpose and contact.purpose='transactional_and_proactive'
          and customer.consented and coalesce((select profile.message_preference from ambassadors_local_context.profiles profile
            where profile.org_id=contact.org_id and profile.customer_id=contact.customer_id),'proactive')='proactive'
          and encode(public.digest(contact.chat_id,'sha256'),'hex')=r.chat_hash);
  if result is null then raise exception 'NOT_FOUND'; end if;
  return result;
end $$;

create or replace function public.ambassadors_local_telegram_select_product(p_org text,p_actor text,p_task uuid,p_task_version integer,p_product_id text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare t record;r ambassadors_local_telegram.selections%rowtype;v_price integer;
begin
  if p_org is distinct from 'northline' or not exists(select 1 from public.customers c where c.org_id=p_org and c.id=p_actor) then raise exception 'UNAUTHORIZED'; end if;
  select x.version,x.state,x.brain_revision,a.brain_revision as current_brain,c.consented,c.budget_cents into t from public.agent_tasks x
    join public.customer_agents a on a.id=x.customer_agent_id join public.customers c on c.id=x.customer_id and c.org_id=x.org_id
    where x.id=p_task and x.org_id=p_org and x.customer_id=p_actor for update of x,a,c;
  if not found or not t.consented then raise exception 'NOT_FOUND'; end if;
  if t.version<>p_task_version or t.state<>'input_required' or t.brain_revision<>t.current_brain then raise exception 'CONFLICT'; end if;
  perform pg_advisory_xact_lock(hashtextextended('telegram-select:'||p_org||':'||p_key,0));
  select * into r from ambassadors_local_telegram.selections where org_id=p_org and idempotency_key=p_key;
  if found then
    if r.customer_id<>p_actor or r.task_id<>p_task or r.task_version<>p_task_version or r.product_id<>p_product_id then raise exception 'CONFLICT'; end if;
  else
    select p.price_cents into v_price from public.products p where p.org_id=p_org and p.id=p_product_id and p.price_cents<=t.budget_cents
      and exists(select 1 from public.inventory i where i.org_id=p_org and i.product_id=p.id and i.qty>0)
      and exists(select 1 from ambassadors_local_reasoning.receipts rr,jsonb_array_elements(rr.result_json->'candidateRationales') item
        where rr.org_id=p_org and rr.customer_id=p_actor and rr.task_id=p_task and rr.task_version=p_task_version and rr.status='ready'
          and item->>'productId'=p.id and (item->>'priceCents')::integer=p.price_cents);
    if not found then raise exception 'CONFLICT'; end if;
    insert into ambassadors_local_telegram.selections(org_id,customer_id,task_id,task_version,product_id,price_cents,idempotency_key)
      values(p_org,p_actor,p_task,p_task_version,p_product_id,v_price,p_key) returning * into r;
    perform public.ambassadors_emit_event(p_org,null,'product_selected','customer','ok','shopping.select',null,null,
      'A product was selected for separate purchase review; no order was created.',jsonb_build_object('selectionId',r.id,'taskId',p_task,'productId',p_product_id));
  end if;
  return jsonb_build_object('id',r.id,'taskId',r.task_id,'taskVersion',r.task_version,'customerId',r.customer_id,'productId',r.product_id,
    'priceCents',r.price_cents,'state','selected','purchaseApprovalRequired',true,'createdAt',r.created_at);
end $$;

do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_telegram_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
