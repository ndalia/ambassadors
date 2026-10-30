-- Reply-bound local Telegram intake. No provider, model, preference or commerce effects.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) then raise exception 'Customer replies require the isolated loopback database';end if;
end $$;
create schema if not exists ambassadors_local_replies;
revoke all on schema ambassadors_local_replies from public,anon,authenticated;
grant usage on schema ambassadors_local_replies to service_role;
create table if not exists ambassadors_local_replies.replies(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  bot_digest text not null,chat_hash text not null,message_id text not null,reply_message_id text not null,
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null,
  text text not null check(length(text) between 1 and 4096),source_kind text not null check(source_kind in ('recommendation','product_card','order_confirmation','recovery_offer')),
  source_id uuid not null,reference_id text,status text not null default 'open' check(status in ('open','reviewed','resolved')),version integer not null default 1,
  received_at timestamptz not null default clock_timestamp(),review_notes text,reviewed_by text,reviewed_at timestamptz,updated_at timestamptz not null default clock_timestamp(),
  unique(bot_digest,chat_hash,message_id)
);
create table if not exists ambassadors_local_replies.intake_receipts(
  bot_digest text not null,update_id bigint not null,chat_hash text not null,message_id text not null,
  disposition text not null check(disposition in ('accepted','ignored')),reply_id uuid references ambassadors_local_replies.replies(id) on delete cascade,
  reason text,created_at timestamptz not null default clock_timestamp(),primary key(bot_digest,update_id),unique(bot_digest,chat_hash,message_id)
);
create table if not exists ambassadors_local_replies.audit(
  id uuid primary key default gen_random_uuid(),reply_id uuid not null references ambassadors_local_replies.replies(id) on delete cascade,
  actor_id text not null,action text not null,version integer not null,notes text,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_replies.review_receipts(
  reply_id uuid not null references ambassadors_local_replies.replies(id) on delete cascade,
  org_id text not null,actor_id text not null,idempotency_key text not null,fingerprint text not null,response_json jsonb not null,
  created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,idempotency_key)
);
alter table ambassadors_local_replies.review_receipts add column if not exists reply_id uuid references ambassadors_local_replies.replies(id) on delete cascade;
alter table ambassadors_local_replies.review_receipts alter column reply_id set not null;
do $$ declare v_table text;begin
  foreach v_table in array array['replies','intake_receipts','audit','review_receipts'] loop
    execute format('alter table ambassadors_local_replies.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_replies.%I from public,anon,authenticated',v_table);
    execute format('grant select,insert on ambassadors_local_replies.%I to service_role',v_table);
    if v_table='replies' then execute format('grant update on ambassadors_local_replies.%I to service_role',v_table);end if;
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_replies' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_replies.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_replies.freeze_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if (to_jsonb(new)-array['status','version','review_notes','reviewed_by','reviewed_at','updated_at']) is distinct from
    (to_jsonb(old)-array['status','version','review_notes','reviewed_by','reviewed_at','updated_at']) then raise exception 'IMMUTABLE_CUSTOMER_REPLY';end if;
  if old.status='resolved' or new.status not in ('reviewed','resolved') or new.version<>old.version+1
    or new.reviewed_by is distinct from 'operator_demo' or new.reviewed_at is null or new.review_notes is null or length(trim(new.review_notes)) not between 10 and 2000 then raise exception 'CONFLICT';end if;
  return new;
end $$;
drop trigger if exists customer_reply_source_immutable on ambassadors_local_replies.replies;
create trigger customer_reply_source_immutable before update on ambassadors_local_replies.replies for each row execute function ambassadors_local_replies.freeze_source();
drop trigger if exists customer_reply_audit_immutable on ambassadors_local_replies.audit;
create trigger customer_reply_audit_immutable before update or delete on ambassadors_local_replies.audit for each row execute function public.ambassadors_reject_event_mutation();
drop trigger if exists customer_reply_receipt_immutable on ambassadors_local_replies.intake_receipts;
create trigger customer_reply_receipt_immutable before update or delete on ambassadors_local_replies.intake_receipts for each row execute function public.ambassadors_reject_event_mutation();
drop trigger if exists customer_reply_review_receipt_immutable on ambassadors_local_replies.review_receipts;
create trigger customer_reply_review_receipt_immutable before update or delete on ambassadors_local_replies.review_receipts for each row execute function public.ambassadors_reject_event_mutation();
create or replace function ambassadors_local_replies.dto(p ambassadors_local_replies.replies) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'customerId',p.customer_id,'customerName',(select name from public.customers where id=p.customer_id and org_id=p.org_id),
    'text',p.text,'source',jsonb_build_object('kind',p.source_kind,'id',p.source_id,'referenceId',p.reference_id),
    'status',p.status,'version',p.version,'receivedAt',p.received_at,'reviewNotes',p.review_notes,'reviewedBy',p.reviewed_by,'reviewedAt',p.reviewed_at);
$$;
-- Outgoing support turns stay private and independent of incoming review state.
alter table ambassadors_local_replies.replies drop constraint if exists replies_source_kind_check;
alter table ambassadors_local_replies.replies drop constraint if exists customer_reply_source_kind_check;
alter table ambassadors_local_replies.replies add constraint customer_reply_source_kind_check check(source_kind in ('recommendation','product_card','order_confirmation','recovery_offer','operator_reply','merchant_order_confirmation','shipment_delay_update','merchant_shipment_delay_update'));
create table if not exists ambassadors_local_replies.responses(
  id uuid primary key default gen_random_uuid(),org_id text not null,reply_id uuid not null unique references ambassadors_local_replies.replies(id) on delete cascade,
  customer_id text not null references public.customers(id) on delete cascade,text text not null check(length(text) between 1 and 4096 and length(trim(text))>0),
  created_by text not null check(created_by='operator_demo'),source_version integer not null,
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null check(contact_purpose in ('transactional','transactional_and_proactive')),
  bot_digest text not null,chat_hash text not null,reply_message_id text not null,
  status text not null default 'queued' check(status in ('queued','running','accepted','failed','skipped','needs_attention')),
  reason_code text,lease_owner uuid,lease_until timestamptz,fence bigint not null default 0,attempt integer not null default 0,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),accepted_at timestamptz,recovery_checked_at timestamptz
);
create table if not exists ambassadors_local_replies.response_commands(
  org_id text not null,actor_id text not null,key text not null,fingerprint text not null,
  response_id uuid not null references ambassadors_local_replies.responses(id) on delete cascade,response_json jsonb not null,
  primary key(org_id,actor_id,key)
);
create table if not exists ambassadors_local_replies.response_reservations(
  response_id uuid primary key references ambassadors_local_replies.responses(id) on delete cascade,
  owner uuid not null,fence bigint not null,fingerprint text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_replies.response_evidence(
  id uuid primary key default gen_random_uuid(),response_id uuid not null references ambassadors_local_replies.response_reservations(response_id) on delete cascade,
  status text not null check(status in ('accepted','failed','unknown')),message_id text,error_code text,created_at timestamptz not null default clock_timestamp(),
  unique(response_id,status),check((status='accepted')=(message_id is not null)),check(message_id is null or message_id ~ '^[1-9][0-9]{0,19}$')
);
create table if not exists ambassadors_local_replies.response_audit(
  id uuid primary key default gen_random_uuid(),response_id uuid not null references ambassadors_local_replies.responses(id) on delete cascade,
  action text not null,reason_code text,owner uuid,fence bigint not null,created_at timestamptz not null default clock_timestamp()
);
-- Investigation is a human fact, separate from provider evidence and worker state.
create table if not exists ambassadors_local_replies.response_reviews(
  response_id uuid primary key references ambassadors_local_replies.responses(id) on delete cascade,
  version integer not null default 1 check(version=1),actor_id text not null check(actor_id='manager_demo'),
  notes text not null check(length(trim(notes)) between 10 and 2000),created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_replies.response_review_commands(
  org_id text not null,actor_id text not null,key text not null,fingerprint text not null,
  response_id uuid not null references ambassadors_local_replies.responses(id) on delete cascade,response_json jsonb not null,
  created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,key)
);
create index if not exists operator_reply_queue on ambassadors_local_replies.responses(status,created_at);
do $$ declare v_table text;begin
  foreach v_table in array array['responses','response_commands','response_reservations','response_evidence','response_audit','response_reviews','response_review_commands'] loop
    execute format('alter table ambassadors_local_replies.%I enable row level security',v_table);
    execute format('revoke all on ambassadors_local_replies.%I from public,anon,authenticated',v_table);
    execute format('grant select,insert on ambassadors_local_replies.%I to service_role',v_table);
    if v_table='responses' then execute format('grant update on ambassadors_local_replies.%I to service_role',v_table);
    else
      execute format('drop trigger if exists operator_reply_immutable on ambassadors_local_replies.%I',v_table);
      execute format('create trigger operator_reply_immutable before update or delete on ambassadors_local_replies.%I for each row execute function public.ambassadors_reject_event_mutation()',v_table);
    end if;
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_replies' and tablename=v_table and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_replies.%I for all to service_role using(true) with check(true)',v_table);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_replies.freeze_response() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
  if (to_jsonb(new)-array['status','reason_code','lease_owner','lease_until','fence','attempt','updated_at','accepted_at','recovery_checked_at']) is distinct from
    (to_jsonb(old)-array['status','reason_code','lease_owner','lease_until','fence','attempt','updated_at','accepted_at','recovery_checked_at']) then raise exception 'IMMUTABLE_OPERATOR_REPLY';end if;
  return new;
end $$;
drop trigger if exists operator_reply_source_immutable on ambassadors_local_replies.responses;
create trigger operator_reply_source_immutable before update on ambassadors_local_replies.responses for each row execute function ambassadors_local_replies.freeze_response();

create or replace function public.ambassadors_local_customer_reply_intake(p_bot_digest text,p_update_id bigint,p_chat_id text,p_sender_id text,p_message_id text,p_reply_message_id text,p_reply_from_bot boolean,p_private boolean,p_text text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_hash text;v_reason text;v_source jsonb;v_sources jsonb;v_extra jsonb;v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;
  v_receipt ambassadors_local_replies.intake_receipts%rowtype;v_reply ambassadors_local_replies.replies%rowtype;
begin
  -- Invalid envelopes are consumable but cannot retain raw text or acquire a customer identity.
  if p_bot_digest is null or p_bot_digest!~'^[a-f0-9]{64}$' or p_update_id is null or p_update_id<0
    or p_chat_id is null or p_chat_id!~'^-?[1-9][0-9]{0,19}$' or p_message_id is null or p_message_id!~'^[1-9][0-9]{0,19}$' then
    return jsonb_build_object('disposition','ignored','reason','INVALID_ENVELOPE');
  end if;
  v_hash:=encode(public.digest(p_chat_id,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('reply-update:'||p_bot_digest||':'||p_update_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('reply-message:'||p_bot_digest||':'||v_hash||':'||p_message_id,0));
  select * into v_receipt from ambassadors_local_replies.intake_receipts where bot_digest=p_bot_digest and (update_id=p_update_id or (chat_hash=v_hash and message_id=p_message_id)) order by created_at limit 1;
  if found then return jsonb_strip_nulls(jsonb_build_object('disposition','duplicate','replyId',v_receipt.reply_id,'reason',v_receipt.reason));end if;
  v_reason:=case when p_private is distinct from true or p_chat_id!~'^[1-9][0-9]{0,19}$' or p_sender_id is distinct from p_chat_id then 'PRIVATE_SENDER_REQUIRED'
    when p_reply_from_bot is distinct from true or p_reply_message_id is null or p_reply_message_id!~'^[1-9][0-9]{0,19}$' then 'BOT_REPLY_REQUIRED'
    when p_text is null or length(p_text) not between 1 and 4096 or length(trim(p_text))=0 then 'TEXT_REQUIRED'
    when p_text ~ '^/start([[:space:]@]|$)' then 'LINK_COMMAND' else null end;
  if v_reason is null then
    select coalesce(jsonb_agg(to_jsonb(source)),'[]'::jsonb) into v_sources from (
      -- A saved parent message_id is verified introduction acceptance, even if a later product card failed.
      select 'recommendation'::text as kind,r.id,r.task_id::text as reference_id,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_telegram.receipts r join ambassadors_local_contacts.contacts c on c.id=r.contact_id
        where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id and c.bot_digest=p_bot_digest
      union all
      select 'product_card',r.id,r.task_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_telegram.children r join ambassadors_local_contacts.contacts c on c.id=r.contact_id
        where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id and r.status='accepted' and c.bot_digest=p_bot_digest
      union all
      select 'order_confirmation',r.id,r.order_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_workflows.deliveries r where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id
          and r.workflow_id='purchase_confirmation' and r.status='accepted' and r.bot_digest=p_bot_digest
      union all
      select 'recovery_offer',r.id,r.offer_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_workflow_jobs.recovery_deliveries r where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id
          and r.status='accepted' and r.bot_digest=p_bot_digest
      union all
      select 'shipment_delay_update',r.id,r.case_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_workflow_jobs.delay_deliveries r where r.org_id='northline' and r.chat_hash=v_hash and r.message_id=p_reply_message_id
          and r.status='accepted' and r.bot_digest=p_bot_digest
      union all
      select 'operator_reply',r.id,r.reply_id::text,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose
        from ambassadors_local_replies.responses r join ambassadors_local_replies.response_evidence e on e.response_id=r.id and e.status='accepted'
        where r.org_id='northline' and r.chat_hash=v_hash and e.message_id=p_reply_message_id and r.bot_digest=p_bot_digest
    ) source;
    if to_regprocedure('public.ambassadors_local_merchant_order_reply_sources(text,text,text)') is not null then
      execute 'select public.ambassadors_local_merchant_order_reply_sources($1,$2,$3)' into v_extra using p_bot_digest,v_hash,p_reply_message_id;
      v_sources:=v_sources||coalesce(v_extra,'[]'::jsonb);
    end if;
    if jsonb_array_length(v_sources)<>1 then v_reason:=case when jsonb_array_length(v_sources)=0 then 'SOURCE_NOT_FOUND' else 'AMBIGUOUS_SOURCE' end;
    else
      v_source:=v_sources->0;
      select * into v_contact from ambassadors_local_contacts.contacts where id=(v_source->>'contact_id')::uuid and org_id='northline' for share;
      select * into v_customer from public.customers where id=v_source->>'customer_id' and org_id='northline' for share;
      if v_contact.id is null or v_customer.id is null or not v_customer.consented or v_contact.status<>'active'
        or v_contact.customer_id is distinct from v_customer.id or v_contact.bot_digest is distinct from p_bot_digest
        or encode(public.digest(v_contact.chat_id,'sha256'),'hex') is distinct from v_hash
        or v_contact.revision is distinct from (v_source->>'contact_revision')::integer or v_contact.purpose is distinct from v_source->>'contact_purpose'
        or (v_contact.mode='customer_linked' and (v_contact.verified_at is null or v_contact.sender_id is distinct from p_sender_id)) then v_reason:='CONTACT_NOT_CURRENT';end if;
    end if;
  end if;
  if v_reason is not null then
    insert into ambassadors_local_replies.intake_receipts(bot_digest,update_id,chat_hash,message_id,disposition,reason) values(p_bot_digest,p_update_id,v_hash,p_message_id,'ignored',v_reason);
    return jsonb_build_object('disposition','ignored','reason',v_reason);
  end if;
  insert into ambassadors_local_replies.replies(org_id,customer_id,bot_digest,chat_hash,message_id,reply_message_id,contact_id,contact_revision,contact_purpose,text,source_kind,source_id,reference_id)
    values('northline',v_customer.id,p_bot_digest,v_hash,p_message_id,p_reply_message_id,v_contact.id,v_contact.revision,v_contact.purpose,p_text,v_source->>'kind',(v_source->>'id')::uuid,v_source->>'reference_id') returning * into v_reply;
  insert into ambassadors_local_replies.intake_receipts(bot_digest,update_id,chat_hash,message_id,disposition,reply_id) values(p_bot_digest,p_update_id,v_hash,p_message_id,'accepted',v_reply.id);
  insert into ambassadors_local_replies.audit(reply_id,actor_id,action,version) values(v_reply.id,v_customer.id,'received',1);
  perform public.ambassadors_emit_event('northline',null,'customer_reply_received','customer','ok','customer_reply.intake',null,null,
    'A reply to a recorded Telegram message entered the operator inbox.',jsonb_build_object('replyId',v_reply.id,'customerId',v_customer.id,'sourceKind',v_reply.source_kind,'sourceId',v_reply.source_id));
  return jsonb_build_object('disposition','accepted','replyId',v_reply.id);
end $$;
create or replace function public.ambassadors_local_customer_replies_list(p_org text,p_actor text,p_customer text default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  return jsonb_build_object('replies',coalesce((select jsonb_agg(ambassadors_local_replies.dto(r) order by r.received_at desc,r.id) from ambassadors_local_replies.replies r
    where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer)),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_customer_reply_review(p_org text,p_actor text,p_reply uuid,p_status text,p_notes text,p_expected_version integer,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reply ambassadors_local_replies.replies%rowtype;v_request jsonb;v_result jsonb;v_fingerprint text;v_saved_fingerprint text;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_reply is null or p_status is null or p_status not in ('reviewed','resolved') or p_notes is null or length(trim(p_notes)) not between 10 and 2000
    or p_expected_version is null or p_expected_version<1 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('actor',p_actor,'replyId',p_reply,'status',p_status,'notes',p_notes,'expectedVersion',p_expected_version);
  v_fingerprint:=encode(public.digest(v_request::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('customer-reply-review:'||p_org||':'||p_actor||':'||p_key,0));
  select fingerprint,response_json into v_saved_fingerprint,v_result from ambassadors_local_replies.review_receipts where org_id=p_org and actor_id=p_actor and idempotency_key=p_key;
  if found then if v_saved_fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
  select * into v_reply from ambassadors_local_replies.replies where id=p_reply and org_id=p_org for update;if not found then raise exception 'NOT_FOUND';end if;
  if v_reply.version<>p_expected_version or v_reply.status='resolved' then raise exception 'CONFLICT';end if;
  update ambassadors_local_replies.replies set status=p_status,version=version+1,review_notes=trim(p_notes),reviewed_by=p_actor,reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=p_reply returning * into v_reply;
  insert into ambassadors_local_replies.audit(reply_id,actor_id,action,version,notes) values(p_reply,p_actor,p_status,v_reply.version,trim(p_notes));
  perform public.ambassadors_emit_event(p_org,null,'customer_reply_'||p_status,'operator','ok','customer_reply.review',null,null,
    'An operator recorded a customer-reply review.',jsonb_build_object('replyId',p_reply,'customerId',v_reply.customer_id,'version',v_reply.version));
  v_result:=ambassadors_local_replies.dto(v_reply);
  insert into ambassadors_local_replies.review_receipts(reply_id,org_id,actor_id,idempotency_key,fingerprint,response_json) values(p_reply,p_org,p_actor,p_key,v_fingerprint,v_result);
  return v_result;
end $$;
create or replace function ambassadors_local_replies.response_dto(p ambassadors_local_replies.responses) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',p.id,'replyId',p.reply_id,'customerId',p.customer_id,'text',p.text,'status',p.status,'createdBy',p.created_by,
    'createdAt',p.created_at,'updatedAt',p.updated_at,'acceptedAt',p.accepted_at,'reasonCode',p.reason_code);
$$;
create or replace function ambassadors_local_replies.response_context(p ambassadors_local_replies.responses) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('response',ambassadors_local_replies.response_dto(p),'owner',p.lease_owner,'fence',p.fence,
    'contactId',p.contact_id,'contactRevision',p.contact_revision,'contactPurpose',p.contact_purpose,'botDigest',p.bot_digest,
    'chatId',(select chat_id from ambassadors_local_contacts.contacts where id=p.contact_id),'replyMessageId',p.reply_message_id);
$$;
create or replace function ambassadors_local_replies.reply_send_policy(p ambassadors_local_replies.replies,p_bot_digest text) returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;v_preference text;v_config ambassadors_local_workflow_jobs.config%rowtype;begin
  if p.id is null or p.org_id<>'northline' then return 'SOURCE_UNAVAILABLE';end if;
  select * into v_config from ambassadors_local_workflow_jobs.config where id for share;
  if not coalesce(v_config.enabled,false) then return 'TRANSPORT_DISABLED';end if;
  if p_bot_digest is distinct from p.bot_digest or v_config.bot_digest is distinct from p.bot_digest then return 'CONTACT_CHANGED';end if;
  select * into v_contact from ambassadors_local_contacts.contacts where id=p.contact_id and org_id=p.org_id for share;
  select * into v_customer from public.customers where id=p.customer_id and org_id=p.org_id for share;
  if v_customer.id is null then return 'SOURCE_UNAVAILABLE';end if;
  if not v_customer.consented then return 'CONSENT_WITHDRAWN';end if;
  select message_preference into v_preference from ambassadors_local_context.profiles where customer_id=p.customer_id and org_id=p.org_id for share;
  if coalesce(v_preference,'proactive')='none' then return 'MESSAGING_DISABLED';end if;
  if v_contact.id is null or v_contact.status<>'active' or v_contact.customer_id is distinct from p.customer_id
    or v_contact.revision is distinct from p.contact_revision or v_contact.purpose is distinct from p.contact_purpose
    or v_contact.bot_digest is distinct from p.bot_digest or encode(public.digest(v_contact.chat_id,'sha256'),'hex') is distinct from p.chat_hash
    or v_contact.chat_id!~'^[1-9][0-9]{0,19}$'
    or (v_contact.mode='customer_linked' and (v_contact.verified_at is null or v_contact.sender_id is distinct from v_contact.chat_id)) then return 'CONTACT_CHANGED';end if;
  return null;
end $$;
create or replace function ambassadors_local_replies.response_policy(p ambassadors_local_replies.responses) returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reply ambassadors_local_replies.replies%rowtype;begin
  select * into v_reply from ambassadors_local_replies.replies where id=p.reply_id;
  if not found or row(p.org_id,p.customer_id,p.contact_id,p.contact_revision,p.contact_purpose,p.bot_digest,p.chat_hash,p.reply_message_id)
    is distinct from row(v_reply.org_id,v_reply.customer_id,v_reply.contact_id,v_reply.contact_revision,v_reply.contact_purpose,v_reply.bot_digest,v_reply.chat_hash,v_reply.message_id) then return 'SOURCE_UNAVAILABLE';end if;
  return ambassadors_local_replies.reply_send_policy(v_reply,p.bot_digest);
end $$;
create or replace function ambassadors_local_replies.response_event(p ambassadors_local_replies.responses,p_action text) returns void language plpgsql security invoker set search_path=pg_catalog,public as $$ begin
  insert into ambassadors_local_replies.response_audit(response_id,action,reason_code,owner,fence) values(p.id,p_action,p.reason_code,p.lease_owner,p.fence);
  perform public.ambassadors_emit_event(p.org_id,null,'operator_reply_'||p_action,case when p_action='queued' then 'operator' else 'brand_agent' end,
    case when p.status in ('failed','skipped','needs_attention') then 'blocked' else 'ok' end,'customer_reply.response',null,null,
    'An operator-authored Telegram response changed delivery state.',jsonb_build_object('responseId',p.id,'replyId',p.reply_id,'customerId',p.customer_id,'status',p.status,'reasonCode',p.reason_code));
end $$;
create or replace function public.ambassadors_local_customer_reply_response_get(p_org text,p_actor text,p_reply uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  -- One read snapshot; known provider evidence overrides only this public projection.
  -- response_dto/response_context continue to describe actual worker state.
  select jsonb_build_object('replyId',q.id,'replyVersion',q.version,'customerId',q.customer_id,
    'canRespond',permission.send_reason is null,'blockedReason',permission.send_reason,
    'response',case when r.id is null then null else ambassadors_local_replies.response_dto(r)||case when e.id is null then '{}'::jsonb else
      jsonb_build_object('status',e.status,'acceptedAt',case when e.status='accepted' then e.created_at else null end,
        'reasonCode',case when e.status='accepted' then null else e.error_code end,'updatedAt',greatest(r.updated_at,e.created_at)) end end,
    'review',jsonb_build_object('version',coalesce(v.version,0),'status',case when v.response_id is null then 'unreviewed' else 'acknowledged' end,
      'notes',v.notes,'reviewedBy',v.actor_id,'reviewedAt',v.created_at,'canAcknowledge',permission.review_reason is null,'blockedReason',permission.review_reason)) into v_result
  from ambassadors_local_replies.replies q
  left join ambassadors_local_replies.responses r on r.reply_id=q.id and r.org_id=q.org_id and r.customer_id=q.customer_id
  left join lateral(select ev.* from ambassadors_local_replies.response_evidence ev where ev.response_id=r.id and ev.status in ('accepted','failed')
    order by case ev.status when 'accepted' then 0 else 1 end limit 1) e on true
  left join ambassadors_local_replies.response_reviews v on v.response_id=r.id
  cross join lateral(select
    case when p_actor<>'operator_demo' then 'OPERATOR_REQUIRED' when r.id is not null then 'RESPONSE_EXISTS' else ambassadors_local_replies.reply_send_policy(q,q.bot_digest) end send_reason,
    case when p_actor<>'manager_demo' then 'MANAGER_REQUIRED' when e.id is not null or r.status in ('accepted','failed') then 'OUTCOME_KNOWN'
      when v.response_id is not null then 'ALREADY_ACKNOWLEDGED'
      when r.status='needs_attention' and exists(select 1 from ambassadors_local_replies.response_reservations rs where rs.response_id=r.id) then null else 'NOT_UNCERTAIN' end review_reason) permission
  where q.id=p_reply and q.org_id=p_org;
  if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_customer_reply_response_review(p_org text,p_actor text,p_reply uuid,p_expected_review_version integer,p_notes text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_id uuid;v_fingerprint text;v_saved text;v_result jsonb;v_notes text:=trim(p_notes);begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_reply is null or p_expected_review_version is null or p_expected_review_version<0 or v_notes is null or length(v_notes) not between 10 and 2000
    or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  v_fingerprint:=encode(public.digest(jsonb_build_object('replyId',p_reply,'expectedReviewVersion',p_expected_review_version,'notes',v_notes)::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-review-command:'||p_org||':'||p_actor||':'||p_key,0));
  select fingerprint,response_json into v_saved,v_result from ambassadors_local_replies.response_review_commands where org_id=p_org and actor_id=p_actor and key=p_key;
  if found then if v_saved<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
  select r.id into v_id from ambassadors_local_replies.responses r join ambassadors_local_replies.replies q on q.id=r.reply_id and q.org_id=r.org_id and q.customer_id=r.customer_id
    where r.reply_id=p_reply and r.org_id=p_org;
  if not found then raise exception 'NOT_FOUND';end if;
  -- This is the settlement lock, acquired before the row lock. No delivery or lease is changed.
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-evidence:'||v_id::text,0));
  select * into v_response from ambassadors_local_replies.responses where id=v_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if p_expected_review_version<>0 or v_response.status<>'needs_attention'
    or not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=v_id)
    or exists(select 1 from ambassadors_local_replies.response_evidence where response_id=v_id and status in ('accepted','failed'))
    or exists(select 1 from ambassadors_local_replies.response_reviews where response_id=v_id) then raise exception 'CONFLICT';end if;
  insert into ambassadors_local_replies.response_reviews(response_id,actor_id,notes) values(v_id,p_actor,v_notes);
  insert into ambassadors_local_replies.response_audit(response_id,action,reason_code,owner,fence) values(v_id,'investigation_acknowledged',v_response.reason_code,null,v_response.fence);
  perform public.ambassadors_emit_event(p_org,null,'operator_reply_investigation_acknowledged','manager','ok','customer_reply.response.review',null,null,
    'A Manager acknowledged investigation of an uncertain send.',jsonb_build_object('responseId',v_id,'replyId',p_reply,'customerId',v_response.customer_id,'reviewVersion',1));
  v_result:=public.ambassadors_local_customer_reply_response_get(p_org,p_actor,p_reply);
  insert into ambassadors_local_replies.response_review_commands(org_id,actor_id,key,fingerprint,response_id,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_id,v_result);
  return v_result;
end $$;
create or replace function public.ambassadors_local_customer_reply_response_enqueue(p_org text,p_actor text,p_reply uuid,p_expected_version integer,p_text text,p_key text,p_bot_digest text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reply ambassadors_local_replies.replies%rowtype;v_response ambassadors_local_replies.responses%rowtype;v_request jsonb;v_fingerprint text;v_saved text;v_result jsonb;v_reason text;begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED';end if;
  if p_reply is null or p_expected_version is null or p_expected_version<1 or p_text is null or length(p_text) not between 1 and 4096 or length(trim(p_text))=0
    or p_key is null or length(p_key) not between 8 and 160 or p_bot_digest is null or p_bot_digest!~'^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT';end if;
  v_request:=jsonb_build_object('replyId',p_reply,'expectedReplyVersion',p_expected_version,'text',p_text,'botDigest',p_bot_digest);
  v_fingerprint:=encode(public.digest(v_request::text,'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-command:'||p_org||':'||p_actor||':'||p_key,0));
  select fingerprint,response_json into v_saved,v_result from ambassadors_local_replies.response_commands where org_id=p_org and actor_id=p_actor and key=p_key;
  if found then if v_saved<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
  select * into v_reply from ambassadors_local_replies.replies where id=p_reply and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if v_reply.version<>p_expected_version or exists(select 1 from ambassadors_local_replies.responses where reply_id=p_reply) then raise exception 'CONFLICT';end if;
  v_reason:=ambassadors_local_replies.reply_send_policy(v_reply,p_bot_digest);
  if v_reason='TRANSPORT_DISABLED' then raise exception 'NOT_CONFIGURED';elsif v_reason is not null then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_replies.responses(org_id,reply_id,customer_id,text,created_by,source_version,contact_id,contact_revision,contact_purpose,bot_digest,chat_hash,reply_message_id)
    values(p_org,p_reply,v_reply.customer_id,p_text,p_actor,v_reply.version,v_reply.contact_id,v_reply.contact_revision,v_reply.contact_purpose,v_reply.bot_digest,v_reply.chat_hash,v_reply.message_id) returning * into v_response;
  v_result:=ambassadors_local_replies.response_dto(v_response);
  insert into ambassadors_local_replies.response_commands(org_id,actor_id,key,fingerprint,response_id,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_response.id,v_result);
  perform ambassadors_local_replies.response_event(v_response,'queued');return v_result;
end $$;
create or replace function public.ambassadors_local_customer_reply_response_claim(p_owner uuid,p_lease_seconds integer default 120) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_evidence ambassadors_local_replies.response_evidence%rowtype;v_reserved boolean;v_status text;v_reason text;begin
  if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 180 then raise exception 'INVALID_INPUT';end if;
  if not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then return null;end if;
  for v_response in select * from ambassadors_local_replies.responses where (status='running' and lease_until<=clock_timestamp()) or status='needs_attention'
    order by case when status='running' then 0 else 1 end,coalesce(recovery_checked_at,created_at),id for update skip locked limit 25 loop
    select * into v_evidence from ambassadors_local_replies.response_evidence where response_id=v_response.id order by case status when 'accepted' then 0 when 'failed' then 1 else 2 end limit 1;
    v_reserved:=exists(select 1 from ambassadors_local_replies.response_reservations where response_id=v_response.id);
    v_status:=case when v_evidence.status='accepted' then 'accepted' when v_evidence.status='failed' then 'failed' when v_reserved then 'needs_attention' else 'queued' end;
    v_reason:=case when v_evidence.status='accepted' then null when v_evidence.status='failed' then v_evidence.error_code when v_reserved then coalesce(v_evidence.error_code,'LEASE_EXPIRED_AFTER_RESERVATION') else 'LEASE_EXPIRED_BEFORE_SEND' end;
    if v_response.status='needs_attention' and v_status='needs_attention' then
      update ambassadors_local_replies.responses set recovery_checked_at=clock_timestamp() where id=v_response.id;continue;
    end if;
    update ambassadors_local_replies.responses set status=v_status,reason_code=v_reason,lease_owner=null,lease_until=null,fence=fence+1,
      accepted_at=case when v_status='accepted' then v_evidence.created_at else accepted_at end,updated_at=clock_timestamp(),recovery_checked_at=clock_timestamp() where id=v_response.id returning * into v_response;
    perform ambassadors_local_replies.response_event(v_response,'recovered');
  end loop;
  select * into v_response from ambassadors_local_replies.responses where status='queued' order by created_at,id for update skip locked limit 1;
  if not found then return null;end if;
  update ambassadors_local_replies.responses set status='running',lease_owner=p_owner,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
    fence=fence+1,attempt=attempt+1,updated_at=clock_timestamp(),reason_code=null where id=v_response.id returning * into v_response;
  perform ambassadors_local_replies.response_event(v_response,'claimed');return ambassadors_local_replies.response_context(v_response);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_guard(p_id uuid,p_owner uuid,p_fence bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_reason text;begin
  select * into v_response from ambassadors_local_replies.responses where id=p_id for update;
  if not found or p_owner is null or p_fence is null or v_response.lease_owner is distinct from p_owner or v_response.fence<>p_fence or v_response.lease_until is null or v_response.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
  if v_response.status<>'running' then return ambassadors_local_replies.response_context(v_response);end if;
  v_reason:=ambassadors_local_replies.response_policy(v_response);
  if v_reason is not null then
    update ambassadors_local_replies.responses set status=case when exists(select 1 from ambassadors_local_replies.response_reservations where response_id=p_id) then 'needs_attention' else 'skipped' end,
      reason_code=v_reason,updated_at=clock_timestamp() where id=p_id returning * into v_response;
    perform ambassadors_local_replies.response_event(v_response,'policy_blocked');
  end if;
  return ambassadors_local_replies.response_context(v_response);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_reserve(p_id uuid,p_owner uuid,p_fence bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_context jsonb;v_response ambassadors_local_replies.responses%rowtype;v_new boolean:=false;begin
  v_context:=public.ambassadors_local_customer_reply_response_guard(p_id,p_owner,p_fence);
  select * into v_response from ambassadors_local_replies.responses where id=p_id for update;
  if v_response.status='running' and not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=p_id) then
    insert into ambassadors_local_replies.response_reservations(response_id,owner,fence,fingerprint)
      values(p_id,p_owner,p_fence,encode(public.digest(jsonb_build_object('id',v_response.id,'replyId',v_response.reply_id,'customerId',v_response.customer_id,'text',v_response.text,
        'contactId',v_response.contact_id,'contactRevision',v_response.contact_revision,'contactPurpose',v_response.contact_purpose,'botDigest',v_response.bot_digest,'chatHash',v_response.chat_hash,'replyMessageId',v_response.reply_message_id)::text,'sha256'),'hex'));
    v_new:=true;perform ambassadors_local_replies.response_event(v_response,'reserved');
  end if;
  return ambassadors_local_replies.response_context(v_response)||jsonb_build_object('newlyReserved',v_new);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_settle(p_id uuid,p_owner uuid,p_fence bigint,p_status text,p_message_id text,p_error_code text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_reservation ambassadors_local_replies.response_reservations%rowtype;v_existing ambassadors_local_replies.response_evidence%rowtype;v_evidence ambassadors_local_replies.response_evidence%rowtype;begin
  if p_id is null or p_owner is null or p_fence is null or p_status is null or p_status not in ('accepted','failed','unknown') then raise exception 'INVALID_INPUT';end if;
  if (p_status='accepted' and (p_message_id is null or p_message_id!~'^[1-9][0-9]{0,19}$' or p_error_code is not null))
    or (p_status<>'accepted' and (p_message_id is not null or p_error_code is null or p_error_code not in ('CONTACT_CHANGED','CONSENT_WITHDRAWN','MESSAGING_DISABLED','TRANSPORT_DISABLED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN'))) then raise exception 'INVALID_INPUT';end if;
  perform pg_advisory_xact_lock(hashtextextended('operator-reply-evidence:'||p_id::text,0));
  select * into v_reservation from ambassadors_local_replies.response_reservations where response_id=p_id;
  if not found or v_reservation.owner<>p_owner or v_reservation.fence<>p_fence then raise exception 'CONFLICT';end if;
  select * into v_existing from ambassadors_local_replies.response_evidence where response_id=p_id order by case status when 'accepted' then 0 when 'failed' then 1 else 2 end limit 1;
  if found and v_existing.status in ('accepted','failed') and v_existing.status<>p_status then raise exception 'CONFLICT';end if;
  select * into v_evidence from ambassadors_local_replies.response_evidence where response_id=p_id and status=p_status;
  if found then
    if v_evidence.message_id is distinct from p_message_id or v_evidence.error_code is distinct from p_error_code then raise exception 'CONFLICT';end if;
  else
    insert into ambassadors_local_replies.response_evidence(response_id,status,message_id,error_code) values(p_id,p_status,p_message_id,p_error_code) returning * into v_evidence;
  end if;
  -- Append exact original-reservation evidence only. This never grants or advances a lease.
  return jsonb_build_object('status',v_evidence.status,'messageId',v_evidence.message_id);
end $$;
create or replace function public.ambassadors_local_customer_reply_response_finish(p_id uuid,p_owner uuid,p_fence bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_response ambassadors_local_replies.responses%rowtype;v_evidence ambassadors_local_replies.response_evidence%rowtype;begin
  select * into v_response from ambassadors_local_replies.responses where id=p_id for update;
  if not found or p_owner is null or p_fence is null or v_response.lease_owner is distinct from p_owner or v_response.fence<>p_fence
    or v_response.lease_until is null or v_response.lease_until<=clock_timestamp() or v_response.status not in ('running','needs_attention') then raise exception 'CONFLICT';end if;
  if not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=p_id) then raise exception 'CONFLICT';end if;
  select * into v_evidence from ambassadors_local_replies.response_evidence where response_id=p_id order by case status when 'accepted' then 0 when 'failed' then 1 else 2 end limit 1;
  update ambassadors_local_replies.responses set status=case when v_evidence.status='accepted' then 'accepted' when v_evidence.status='failed' then 'failed' else 'needs_attention' end,
    reason_code=case when v_evidence.status='accepted' then null else coalesce(v_evidence.error_code,'PROVIDER_OUTCOME_UNKNOWN') end,
    accepted_at=case when v_evidence.status='accepted' then v_evidence.created_at else null end,lease_owner=null,lease_until=null,updated_at=clock_timestamp() where id=p_id returning * into v_response;
  perform ambassadors_local_replies.response_event(v_response,'completed');return ambassadors_local_replies.response_dto(v_response);
end $$;

revoke all on all functions in schema ambassadors_local_replies from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_replies to service_role;
do $$ declare f record;begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_customer_repl%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
