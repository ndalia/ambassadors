-- Reply-bound local Telegram intake. No provider, model, preference or commerce effects.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Customer replies require the isolated loopback database';end if;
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
create or replace function public.ambassadors_local_customer_reply_intake(p_bot_digest text,p_update_id bigint,p_chat_id text,p_sender_id text,p_message_id text,p_reply_message_id text,p_reply_from_bot boolean,p_private boolean,p_text text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_hash text;v_reason text;v_source jsonb;v_sources jsonb;v_contact ambassadors_local_contacts.contacts%rowtype;v_customer public.customers%rowtype;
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
    ) source;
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
revoke all on all functions in schema ambassadors_local_replies from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_replies to service_role;
do $$ declare f record;begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_customer_repl%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
