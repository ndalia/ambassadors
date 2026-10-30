-- Local merchant-reported purchase facts. No canonical commerce authority or provider calls.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Merchant order storage requires the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_merchant;
revoke all on schema ambassadors_local_merchant from public,anon,authenticated;
grant usage on schema ambassadors_local_merchant to service_role;
create table if not exists ambassadors_local_merchant.facts(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 external_order_id text not null,product_id text not null references public.products(id),product_name text not null,
 quantity integer not null check(quantity between 1 and 100),paid_total_cents integer not null check(paid_total_cents between 0 and 100000000),currency text not null check(currency='USD'),
 occurred_at timestamptz(3) not null,received_at timestamptz not null default clock_timestamp(),fingerprint text not null,unique(org_id,external_order_id)
);
create table if not exists ambassadors_local_merchant.events(
 id uuid primary key default gen_random_uuid(),org_id text not null,event_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 external_order_id text not null,purchase_fact_id uuid references ambassadors_local_merchant.facts(id) on delete cascade,
 fingerprint text not null,result_json jsonb not null,received_at timestamptz not null default clock_timestamp(),unique(org_id,event_id)
);
create table if not exists ambassadors_local_merchant.notifications(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 purchase_fact_id uuid not null references ambassadors_local_merchant.facts(id) on delete cascade,
 workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup')),
 feedback_revision integer not null,brain_revision bigint not null,memory_consent_id uuid,
 bot_digest text,contact_id uuid,contact_revision integer,contact_purpose text,expires_at timestamptz not null,
 state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
 step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
 version integer not null default 1,attempt integer not null default 0,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,
 checkpoint jsonb not null default '{}',owner uuid,fence bigint not null default 0,lease_until timestamptz,
 checked_at timestamptz not null default '-infinity',created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 unique(purchase_fact_id,workflow_id)
);
create table if not exists ambassadors_local_merchant.delays(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 purchase_fact_id uuid not null references ambassadors_local_merchant.facts(id) on delete cascade,notification_id uuid not null unique,
 occurred_at timestamptz(3) not null,received_at timestamptz not null,expires_at timestamptz not null,
 unique(org_id,purchase_fact_id),check(expires_at=occurred_at+interval '24 hours'),
 foreign key(notification_id) references ambassadors_local_merchant.notifications(id) on delete cascade deferrable initially deferred
);
create table if not exists ambassadors_local_merchant.delay_events(
 id uuid primary key,org_id text not null,event_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 external_order_id text not null,purchase_fact_id uuid not null references ambassadors_local_merchant.facts(id) on delete cascade,
 fingerprint text not null,result_json jsonb not null,received_at timestamptz not null,unique(org_id,event_id)
);
alter table ambassadors_local_merchant.notifications add column if not exists source_delay_id uuid references ambassadors_local_merchant.delays(id) on delete cascade;
alter table ambassadors_local_merchant.notifications drop constraint if exists notifications_workflow_id_check;
alter table ambassadors_local_merchant.notifications add constraint notifications_workflow_id_check check(workflow_id in ('purchase_confirmation','personalized_followup','shipment_delay_update'));
do $$ begin
 if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_merchant.notifications'::regclass and conname='merchant_notification_delay_source_check') then
  alter table ambassadors_local_merchant.notifications add constraint merchant_notification_delay_source_check check(
   (workflow_id='shipment_delay_update' and source_delay_id is not null and feedback_revision=0 and brain_revision=0 and memory_consent_id is null
    and task_id is null and task_version is null and reasoning_receipt_id is null)
   or (workflow_id in ('purchase_confirmation','personalized_followup') and source_delay_id is null));
 end if;
end $$;
create table if not exists ambassadors_local_merchant.reservations(
 id uuid primary key default gen_random_uuid(),notification_id uuid not null unique references ambassadors_local_merchant.notifications(id) on delete cascade,
 owner uuid not null,fence bigint not null,chat_hash text not null,fingerprint text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_merchant.evidence(
 reservation_id uuid not null references ambassadors_local_merchant.reservations(id) on delete cascade,
 status text not null check(status in ('accepted','failed','unknown')),message_id text,error_code text,created_at timestamptz not null default clock_timestamp(),
 primary key(reservation_id,status),check((status='accepted')=(message_id is not null))
);
create index if not exists merchant_notifications_due on ambassadors_local_merchant.notifications(state,created_at);
create or replace function ambassadors_local_merchant.freeze_notification_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if row(new.id,new.org_id,new.customer_id,new.purchase_fact_id,new.workflow_id,new.source_delay_id,new.feedback_revision,new.brain_revision,new.memory_consent_id,new.bot_digest,new.contact_id,new.contact_revision,new.contact_purpose,new.expires_at)
  is distinct from row(old.id,old.org_id,old.customer_id,old.purchase_fact_id,old.workflow_id,old.source_delay_id,old.feedback_revision,old.brain_revision,old.memory_consent_id,old.bot_digest,old.contact_id,old.contact_revision,old.contact_purpose,old.expires_at)
 then raise exception 'IMMUTABLE_MERCHANT_NOTIFICATION_SOURCE';end if;return new;
end $$;
drop trigger if exists merchant_notification_source_immutable on ambassadors_local_merchant.notifications;
create trigger merchant_notification_source_immutable before update on ambassadors_local_merchant.notifications for each row execute function ambassadors_local_merchant.freeze_notification_source();
do $$ declare t text;begin
 foreach t in array array['facts','events','delays','delay_events','notifications','reservations','evidence'] loop
  execute format('alter table ambassadors_local_merchant.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_merchant.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_merchant.%I to service_role',t);
  if t='notifications' then execute format('grant update on ambassadors_local_merchant.%I to service_role',t);
  else
   execute format('drop trigger if exists merchant_immutable on ambassadors_local_merchant.%I',t);
   execute format('create trigger merchant_immutable before update or delete on ambassadors_local_merchant.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
  end if;
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_merchant' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_merchant.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
create or replace function ambassadors_local_merchant.fact_dto(f ambassadors_local_merchant.facts) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',f.id,'customerId',f.customer_id,'externalOrderId',f.external_order_id,'productId',f.product_id,'productName',f.product_name,
 'quantity',f.quantity,'paidTotalCents',f.paid_total_cents,'currency',f.currency,'source','merchant_reported','occurredAt',f.occurred_at,'receivedAt',f.received_at);
$$;
create or replace function ambassadors_local_merchant.dto(r ambassadors_local_merchant.notifications) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',r.id,'customerId',r.customer_id,'purchaseFactId',r.purchase_fact_id,'sourceDelayId',r.source_delay_id,'workflowId',r.workflow_id,'state',r.state,'step',r.step,'version',r.version,'attempt',r.attempt,
 'reasonCode',r.reason_code,'taskId',r.task_id,'taskVersion',r.task_version,'reasoningReceiptId',r.reasoning_receipt_id,'deliveryReceiptId',r.delivery_receipt_id,'createdAt',r.created_at,'updatedAt',r.updated_at);
$$;
create or replace function ambassadors_local_merchant.delay_dto(d ambassadors_local_merchant.delays)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',d.id,'customerId',d.customer_id,'purchaseFactId',d.purchase_fact_id,'externalOrderId',f.external_order_id,
  'productName',f.product_name,'occurredAt',d.occurred_at,'receivedAt',d.received_at,'expiresAt',d.expires_at,'notificationId',d.notification_id)
 from ambassadors_local_merchant.facts f where f.id=d.purchase_fact_id and f.org_id=d.org_id and f.customer_id=d.customer_id;
$$;
create or replace function ambassadors_local_merchant.claim_dto(r ambassadors_local_merchant.notifications,p_owner uuid) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('notification',ambassadors_local_merchant.dto(r),'owner',p_owner,'fence',r.fence,'leaseExpiresAt',r.lease_until,
 'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'botDigest',r.bot_digest,
 'taskKey','merchant-order-task-'||r.id,'reasoningKey','merchant-order-model-'||r.id,'deliveryKey','merchant-order-send-'||r.id,'checkpoint',r.checkpoint,
 'purchase',(select ambassadors_local_merchant.fact_dto(f) from ambassadors_local_merchant.facts f where f.id=r.purchase_fact_id),
 'delay',(select ambassadors_local_merchant.delay_dto(d) from ambassadors_local_merchant.delays d where d.id=r.source_delay_id and d.purchase_fact_id=r.purchase_fact_id and d.org_id=r.org_id and d.customer_id=r.customer_id));
$$;
create or replace function ambassadors_local_merchant.policy(r ambassadors_local_merchant.notifications) returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_brain bigint;v_memory uuid;v_revision integer;v_task public.agent_tasks%rowtype;v_contact jsonb;v_preference text;begin
 if r.workflow_id not in ('purchase_confirmation','personalized_followup','shipment_delay_update') then return 'WORKFLOW_DISABLED';end if;
 if r.workflow_id='shipment_delay_update' and not exists(select 1 from ambassadors_local_merchant.delays d join ambassadors_local_merchant.facts f on f.id=d.purchase_fact_id and f.org_id=d.org_id and f.customer_id=d.customer_id
  where d.id=r.source_delay_id and d.notification_id=r.id and d.org_id=r.org_id and d.customer_id=r.customer_id and d.purchase_fact_id=r.purchase_fact_id and d.expires_at=r.expires_at) then return 'STALE_RECOMMENDATION';end if;
 if r.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;
 if not exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=r.bot_digest) then return 'TRANSPORT_DISABLED';end if;
 if r.workflow_id in ('purchase_confirmation','personalized_followup') and not exists(select 1 from ambassadors_local_workflows.rules where id=r.workflow_id and enabled) then return 'WORKFLOW_DISABLED';end if;
 if not exists(select 1 from public.customers where id=r.customer_id and org_id=r.org_id and consented) then return 'CONSENT_REQUIRED';end if;
 select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=r.org_id and customer_id=r.customer_id),'proactive') into v_preference;
 if v_preference='none' then return 'MESSAGING_DISABLED';end if;
 if r.workflow_id='personalized_followup' and v_preference<>'proactive' then return 'PROMOTIONS_DISABLED';end if;
 v_contact:=public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,case when r.workflow_id in ('purchase_confirmation','shipment_delay_update') then 'transactional' else 'proactive' end,r.contact_id,r.contact_revision);
 if r.contact_id is null or v_contact is null or v_contact->>'purpose' is distinct from r.contact_purpose then return 'CONTACT_CHANGED';end if;
 if r.workflow_id in ('purchase_confirmation','shipment_delay_update') then return null;end if;
 select coalesce((select revision from ambassadors_local_feedback.revisions where customer_id=r.customer_id and org_id=r.org_id),0) into v_revision;
 select brain_revision into v_brain from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status='active';
 if coalesce(v_brain,0)<>r.brain_revision or v_revision<>r.feedback_revision or exists(select 1 from public.customer_agents where org_id=r.org_id and customer_id=r.customer_id and status<>'active') then return 'STALE_RECOMMENDATION';end if;
 select id into v_memory from public.agent_memory_consents where org_id=r.org_id and customer_id=r.customer_id and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
 if r.memory_consent_id is distinct from v_memory then return 'STALE_RECOMMENDATION';end if;
 if r.task_id is not null then
  select * into v_task from public.agent_tasks where id=r.task_id and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='merchant-order-task-'||r.id;
  if not found or v_task.state='canceled' or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id then return 'STALE_RECOMMENDATION';end if;
  if coalesce((r.checkpoint->>'modelStarted')::boolean,false) and (v_task.version is distinct from r.task_version or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready') then return 'STALE_RECOMMENDATION';end if;
 end if;return null;
end $$;
drop function if exists public.ambassadors_local_zapier_order_event(text,text,text,text,text,integer,integer,text,timestamptz);
create or replace function public.ambassadors_local_zapier_order_event(p_org text,p_event_id text,p_external_order_id text,p_customer text,p_product text,p_quantity integer,p_paid_total_cents integer,p_currency text,p_occurred_at timestamptz,p_transport_enabled boolean default null,p_bot_digest text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare f ambassadors_local_merchant.facts%rowtype;e ambassadors_local_merchant.events%rowtype;n ambassadors_local_merchant.notifications%rowtype;
 v_fingerprint text;v_order_fingerprint text;v_at timestamptz;v_now timestamptz:=clock_timestamp();v_event uuid:=gen_random_uuid();v_name text;v_status text;v_reason text;v_result jsonb;v_ids jsonb;
 v_brain bigint;v_feedback integer;v_memory uuid;v_bot text;v_contact jsonb;v_workflow text;v_transport_ready boolean;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id) or p_external_order_id is null or length(p_external_order_id) not between 1 and 160 or p_external_order_id<>trim(p_external_order_id)
  or p_customer is null or length(p_customer) not between 1 and 160 or p_product is null or length(p_product) not between 1 and 160
  or p_quantity is null or p_quantity not between 1 and 100 or p_paid_total_cents is null or p_paid_total_cents not between 0 and 100000000 or p_currency is distinct from 'USD'
  or p_occurred_at is null or not isfinite(p_occurred_at) then raise exception 'INVALID_INPUT';end if;
 v_at:=date_trunc('milliseconds',p_occurred_at);
 v_order_fingerprint:=encode(public.digest(jsonb_build_array(p_org,p_external_order_id,p_customer,p_product,p_quantity,p_paid_total_cents,p_currency,to_char(v_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text,'sha256'),'hex');
 v_fingerprint:=encode(public.digest(jsonb_build_array('zapier_order_events',p_event_id,v_order_fingerprint)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('merchant-event:'||p_org||':'||p_event_id,0));
 select * into e from ambassadors_local_merchant.events where org_id=p_org and event_id=p_event_id;
 if found then if e.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return e.result_json;end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-order:'||p_org||':'||p_external_order_id,0));
 perform 1 from public.customers where org_id=p_org and id=p_customer for update;if not found then raise exception 'NOT_FOUND';end if;
 select name into v_name from public.products where org_id=p_org and id=p_product;if not found then raise exception 'NOT_FOUND';end if;
 select * into f from ambassadors_local_merchant.facts where org_id=p_org and external_order_id=p_external_order_id;
 if found then
  if f.fingerprint<>v_order_fingerprint then v_status:='conflict';v_reason:='ORDER_SCOPE_CHANGED';f.id:=null;
  else v_status:='duplicate_order';end if;
 elsif v_at>v_now+interval '5 minutes' then v_status:='conflict';v_reason:='EVENT_TIME_IN_FUTURE';
 else
  insert into ambassadors_local_merchant.facts(org_id,customer_id,external_order_id,product_id,product_name,quantity,paid_total_cents,currency,occurred_at,received_at,fingerprint)
   values(p_org,p_customer,p_external_order_id,p_product,v_name,p_quantity,p_paid_total_cents,p_currency,v_at,v_now,v_order_fingerprint) returning * into f;
  update public.customer_agents set brain_revision=brain_revision+1 where org_id=p_org and customer_id=p_customer returning brain_revision into v_brain;v_brain:=coalesce(v_brain,0);
  select coalesce((select revision from ambassadors_local_feedback.revisions where org_id=p_org and customer_id=p_customer),0) into v_feedback;
  select id into v_memory from public.agent_memory_consents where org_id=p_org and customer_id=p_customer and purpose='recommendations' and revoked_at is null and expires_at>clock_timestamp() order by created_at desc,id desc limit 1;
  -- Runtime readiness is server-derived, never part of merchant event identity.
  -- A replay returns the original decisions even after transport is enabled later.
  v_transport_ready:=coalesce(p_transport_enabled and p_bot_digest~'^[a-f0-9]{64}$' and exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=p_bot_digest),false);
  v_bot:=case when v_transport_ready then p_bot_digest else null end;
  foreach v_workflow in array array['purchase_confirmation','personalized_followup'] loop
   v_contact:=case when v_bot~'^[a-f0-9]{64}$' then public.ambassadors_local_telegram_contact_resolve(p_org,p_customer,v_bot,case when v_workflow='purchase_confirmation' then 'transactional' else 'proactive' end) else null end;
   insert into ambassadors_local_merchant.notifications(org_id,customer_id,purchase_fact_id,workflow_id,feedback_revision,brain_revision,memory_consent_id,bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
    values(p_org,p_customer,f.id,v_workflow,v_feedback,v_brain,v_memory,v_bot,(v_contact->>'id')::uuid,(v_contact->>'revision')::integer,v_contact->>'purpose',v_at+interval '15 minutes') returning * into n;
   v_reason:=case when not v_transport_ready then 'TRANSPORT_DISABLED' else ambassadors_local_merchant.policy(n) end;
   if v_reason is not null then update ambassadors_local_merchant.notifications set state='skipped',step='done',reason_code=v_reason where id=n.id;end if;
  end loop;
  v_status:='recorded';v_reason:=null;
  perform public.ambassadors_emit_event(p_org,null,'merchant_purchase_recorded','system','ok','merchant_order.ingest',null,null,'A merchant-reported purchase entered customer history.',jsonb_build_object('customerId',p_customer,'purchaseFactId',f.id,'eventId',v_event));
 end if;
 select coalesce(jsonb_agg(id order by workflow_id),'[]'::jsonb) into v_ids from ambassadors_local_merchant.notifications where purchase_fact_id=f.id and customer_id=p_customer and workflow_id in ('purchase_confirmation','personalized_followup');
 v_result:=jsonb_build_object('id',v_event,'eventId',p_event_id,'externalOrderId',p_external_order_id,'customerId',p_customer,'status',v_status,'reason',v_reason,
  'purchaseFactId',f.id,'notificationIds',v_ids,'occurredAt',v_at,'receivedAt',v_now);
 insert into ambassadors_local_merchant.events(id,org_id,event_id,customer_id,external_order_id,purchase_fact_id,fingerprint,result_json,received_at)
 values(v_event,p_org,p_event_id,p_customer,p_external_order_id,f.id,v_fingerprint,v_result,v_now);return v_result;
end $$;
create or replace function public.ambassadors_local_zapier_shipment_delay_event(
 p_org text,p_event_id text,p_external_order_id text,p_occurred_at timestamptz,p_transport_enabled boolean default null,p_bot_digest text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare f ambassadors_local_merchant.facts%rowtype;d ambassadors_local_merchant.delays%rowtype;e ambassadors_local_merchant.delay_events%rowtype;
 n ambassadors_local_merchant.notifications%rowtype;v_at timestamptz;v_now timestamptz:=clock_timestamp();v_fingerprint text;v_event uuid:=gen_random_uuid();
 v_notification uuid:=gen_random_uuid();v_status text;v_reason text;v_result jsonb;v_ready boolean;v_bot text;v_contact jsonb;v_policy text;
begin
 if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED';end if;
 if p_event_id is null or length(p_event_id) not between 8 and 160 or p_event_id<>trim(p_event_id)
  or p_external_order_id is null or length(p_external_order_id) not between 1 and 160 or p_external_order_id<>trim(p_external_order_id)
  or p_occurred_at is null or not isfinite(p_occurred_at) then raise exception 'INVALID_INPUT';end if;
 v_at:=date_trunc('milliseconds',p_occurred_at);
 v_fingerprint:=encode(public.digest(jsonb_build_array('zapier_shipment_delay_events',p_org,p_event_id,p_external_order_id,
  to_char(v_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('merchant-delay-event:'||p_org||':'||p_event_id,0));
 select * into e from ambassadors_local_merchant.delay_events where org_id=p_org and event_id=p_event_id;
 if found then if e.fingerprint<>v_fingerprint then raise exception 'CONFLICT';end if;return e.result_json;end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-order:'||p_org||':'||p_external_order_id,0));
 select * into f from ambassadors_local_merchant.facts where org_id=p_org and external_order_id=p_external_order_id;
 if not found then return null;end if;
 perform 1 from public.customers where id=f.customer_id and org_id=p_org for update;
 if not found then raise exception 'NOT_FOUND';end if;
 select * into d from ambassadors_local_merchant.delays where org_id=p_org and purchase_fact_id=f.id;
 if found then
  if d.occurred_at=v_at then v_status:='duplicate_delay';else v_status:='conflict';v_reason:='DELAY_SCOPE_CHANGED';end if;
 elsif v_at>v_now+interval '5 minutes' then v_status:='conflict';v_reason:='EVENT_TIME_IN_FUTURE';
 elsif v_at<f.occurred_at then v_status:='conflict';v_reason:='DELAY_BEFORE_PURCHASE';
 else
  insert into ambassadors_local_merchant.delays(org_id,customer_id,purchase_fact_id,notification_id,occurred_at,received_at,expires_at)
   values(p_org,f.customer_id,f.id,v_notification,v_at,v_now,v_at+interval '24 hours') returning * into d;
  v_ready:=coalesce(p_transport_enabled and p_bot_digest~'^[a-f0-9]{64}$'
    and exists(select 1 from ambassadors_local_workflow_jobs.config where id and enabled and bot_digest=p_bot_digest),false);
  v_bot:=case when v_ready then p_bot_digest else null end;
  v_contact:=case when v_bot is not null then public.ambassadors_local_telegram_contact_resolve(p_org,f.customer_id,v_bot,'transactional') else null end;
  insert into ambassadors_local_merchant.notifications(id,org_id,customer_id,purchase_fact_id,workflow_id,source_delay_id,feedback_revision,brain_revision,memory_consent_id,
   bot_digest,contact_id,contact_revision,contact_purpose,expires_at)
   values(v_notification,p_org,f.customer_id,f.id,'shipment_delay_update',d.id,0,0,null,v_bot,(v_contact->>'id')::uuid,(v_contact->>'revision')::integer,v_contact->>'purpose',d.expires_at) returning * into n;
  v_policy:=case when d.expires_at<=clock_timestamp() then 'REQUEST_EXPIRED' when not v_ready then 'TRANSPORT_DISABLED' else ambassadors_local_merchant.policy(n) end;
  if v_policy is not null then update ambassadors_local_merchant.notifications set state='skipped',step='done',reason_code=v_policy where id=n.id;end if;
  v_status:='recorded';
 end if;
 v_result:=jsonb_build_object('id',v_event,'eventId',p_event_id,'externalOrderId',p_external_order_id,'customerId',f.customer_id,'purchaseFactId',f.id,
  'status',v_status,'reason',v_reason,'delayId',case when v_status<>'conflict' then d.id end,'notificationId',case when v_status<>'conflict' then d.notification_id end,
  'occurredAt',v_at,'receivedAt',v_now,'expiresAt',case when v_status<>'conflict' then d.expires_at end);
 insert into ambassadors_local_merchant.delay_events(id,org_id,event_id,customer_id,external_order_id,purchase_fact_id,fingerprint,result_json,received_at)
  values(v_event,p_org,p_event_id,f.customer_id,p_external_order_id,f.id,v_fingerprint,v_result,v_now);
 perform public.ambassadors_emit_event(p_org,null,'merchant_shipment_delay_ingested','system','ok','merchant_delay.ingest',null,null,
  'A merchant shipment-delay event received a persisted decision.',jsonb_build_object('customerId',f.customer_id,'purchaseFactId',f.id,'eventId',v_event,'status',v_status));
 return v_result;
end $$;
create or replace function public.ambassadors_local_merchant_order_history(p_org text,p_actor text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and p_actor<>p_customer) then raise exception 'UNAUTHORIZED';end if;
 if not exists(select 1 from public.customers where org_id=p_org and id=p_customer) then raise exception 'NOT_FOUND';end if;
 return coalesce((select jsonb_agg(ambassadors_local_merchant.fact_dto(f) order by f.occurred_at desc,f.id) from (select * from ambassadors_local_merchant.facts where org_id=p_org and customer_id=p_customer order by occurred_at desc,id limit 20) f),'[]'::jsonb);
end $$;
create or replace function public.ambassadors_local_merchant_order_source(p_org text,p_actor text,p_customer text) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 return jsonb_build_object('customerId',p_customer,'purchases',public.ambassadors_local_merchant_order_history(p_org,p_actor,p_customer),
  'receipts',coalesce((select jsonb_agg(e.result_json order by e.received_at desc,e.id) from (select * from ambassadors_local_merchant.events where org_id=p_org and customer_id=p_customer order by received_at desc,id limit 20)e),'[]'::jsonb),
  'notifications',coalesce((select jsonb_agg(ambassadors_local_merchant.dto(n) order by n.created_at desc,n.id) from (select * from ambassadors_local_merchant.notifications where org_id=p_org and customer_id=p_customer order by created_at desc,id limit 40)n),'[]'::jsonb),
  'shipmentDelays',jsonb_build_object('delays',coalesce((select jsonb_agg(ambassadors_local_merchant.delay_dto(d) order by d.received_at desc,d.id)
    from (select * from ambassadors_local_merchant.delays where org_id=p_org and customer_id=p_customer order by received_at desc,id limit 20)d),'[]'::jsonb),
   'receipts',coalesce((select jsonb_agg(e.result_json order by e.received_at desc,e.id)
    from (select * from ambassadors_local_merchant.delay_events where org_id=p_org and customer_id=p_customer order by received_at desc,id limit 20)e),'[]'::jsonb)));
end $$;
create or replace function ambassadors_local_merchant.ready_reasoning(r ambassadors_local_merchant.notifications)
returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select rr.id from ambassadors_local_reasoning.receipts rr where r.workflow_id='personalized_followup' and rr.org_id=r.org_id and rr.customer_id=r.customer_id and rr.task_id=r.task_id
  and rr.task_version=r.task_version and rr.brain_revision=r.brain_revision and rr.idempotency_key='merchant-order-model-'||r.id
  and rr.status='ready' and rr.result_json is not null limit 1;
$$;
create or replace function ambassadors_local_merchant.delivery_proven(r ambassadors_local_merchant.notifications)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select case when r.workflow_id in ('purchase_confirmation','shipment_delay_update') then exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='accepted') when r.workflow_id='personalized_followup' then coalesce(jsonb_typeof(r.checkpoint->'requiredProductIds')='array' and jsonb_array_length(r.checkpoint->'requiredProductIds') between 1 and 3
   and r.reasoning_receipt_id is not null and r.reasoning_receipt_id=ambassadors_local_merchant.ready_reasoning(r)
   and exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=r.org_id and p.customer_id=r.customer_id and p.task_id=r.task_id
    and p.task_version=r.task_version and p.idempotency_key='merchant-order-send-'||r.id and p.message_id is not null
    and p.contact_id=r.contact_id and p.contact_revision=r.contact_revision and p.contact_purpose=r.contact_purpose
    and not exists(select 1 from jsonb_array_elements_text(r.checkpoint->'requiredProductIds') required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=r.org_id and c.customer_id=r.customer_id
        and c.task_id=r.task_id and c.task_version=r.task_version and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null
        and c.contact_id=r.contact_id and c.contact_revision=r.contact_revision and c.contact_purpose=r.contact_purpose and c.chat_hash=p.chat_hash
        and c.feedback_revision=r.feedback_revision and c.brain_revision=r.brain_revision))),false) else false end;
$$;
create or replace function ambassadors_local_merchant.delivery_reference(r ambassadors_local_merchant.notifications) returns uuid language sql stable security invoker set search_path=pg_catalog as $$
 select case when r.workflow_id in ('purchase_confirmation','shipment_delay_update') then (select q.id from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='accepted')
 when r.workflow_id='personalized_followup' then (select id from ambassadors_local_telegram.receipts where org_id=r.org_id and customer_id=r.customer_id and idempotency_key='merchant-order-send-'||r.id) else null end;
$$;
create or replace function ambassadors_local_merchant.claim(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_ready uuid;v_parent uuid;v_reason text;begin
 if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 600 or p_lane is null or p_lane not in ('all','transactional','recommendation') then raise exception 'INVALID_INPUT';end if;
 -- Reconcile old evidence before selecting new work. Late proof is historical truth even after policy changes.
 for r in select * from ambassadors_local_merchant.notifications where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id='personalized_followup')) and ((state='running' and lease_until<clock_timestamp()) or state='needs_attention')
   order by checked_at,created_at limit 20 for no key update skip locked loop
   if ambassadors_local_merchant.delivery_proven(r) then
     v_parent:=ambassadors_local_merchant.delivery_reference(r);
     update ambassadors_local_merchant.notifications set state='accepted',step='done',delivery_receipt_id=v_parent,reason_code=null,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='failed') then
     update ambassadors_local_merchant.notifications set state='failed',step='done',reason_code='PROVIDER_REJECTED',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   elsif r.state='running' then
     v_ready:=ambassadors_local_merchant.ready_reasoning(r);
     v_reason:=ambassadors_local_merchant.policy(r);
     if coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and v_ready is null) then
       update ambassadors_local_merchant.notifications set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     elsif v_reason is not null then
       update ambassadors_local_merchant.notifications set state='skipped',step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     else
       update ambassadors_local_merchant.notifications set state='queued',owner=null,lease_until=null,reasoning_receipt_id=coalesce(v_ready,reasoning_receipt_id),
         checkpoint=case when v_ready is null then checkpoint else checkpoint||jsonb_build_object('reasoningReceiptId',v_ready) end,
         version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
     end if;
   elsif r.reason_code='PROVIDER_OUTCOME_UNKNOWN' and not coalesce((r.checkpoint->>'deliveryStarted')::boolean,false)
     and ambassadors_local_merchant.ready_reasoning(r) is not null and ambassadors_local_merchant.policy(r) is null then
     v_ready:=ambassadors_local_merchant.ready_reasoning(r);
     update ambassadors_local_merchant.notifications set state='queued',step='reasoning',reason_code=null,reasoning_receipt_id=v_ready,checkpoint=checkpoint||jsonb_build_object('reasoningReceiptId',v_ready),
       version=version+1,checked_at=clock_timestamp(),updated_at=clock_timestamp() where id=r.id;
   else update ambassadors_local_merchant.notifications set checked_at=clock_timestamp() where id=r.id;end if;
 end loop;
 select * into r from ambassadors_local_merchant.notifications where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id='personalized_followup')) and state='queued' order by created_at,id limit 1 for no key update skip locked;
 if not found then return null;end if;
 update ambassadors_local_merchant.notifications set state='running',step=case when step='queued' then 'preparing' else step end,
   owner=p_owner,fence=fence+1,attempt=attempt+1,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_merchant.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_merchant_order_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
 select ambassadors_local_merchant.claim(p_owner,p_lease_seconds,'all');
$$;
create or replace function public.ambassadors_local_merchant_order_claim_lane(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if p_lane is null or p_lane not in ('transactional','recommendation') then raise exception 'INVALID_INPUT';end if;
 return ambassadors_local_merchant.claim(p_owner,p_lease_seconds,p_lane);
end $$;
create or replace function ambassadors_local_merchant.owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_merchant.notifications language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_merchant.notifications%rowtype;begin
 select * into r from ambassadors_local_merchant.notifications where id=p_id for no key update;
 if not found or r.state<>'running' or r.owner is distinct from p_owner or r.fence is distinct from p_fence or r.lease_until is null or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 return r;
end $$;
create or replace function public.ambassadors_local_merchant_order_guard(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_reason text;begin
 r:=ambassadors_local_merchant.owned(p_id,p_owner,p_fence);
 if r.workflow_id not in ('purchase_confirmation','personalized_followup','shipment_delay_update') then raise exception 'INVALID_INPUT';end if;
 if r.workflow_id='shipment_delay_update' then
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if ambassadors_local_merchant.delivery_proven(r) then
   update ambassadors_local_merchant.notifications set state='accepted',step='done',delivery_receipt_id=ambassadors_local_merchant.delivery_reference(r),
    reason_code=null,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
   return ambassadors_local_merchant.claim_dto(r,p_owner);
  end if;
 end if;
 perform 1 from public.customers where id=r.customer_id and org_id=r.org_id for update;
 if r.workflow_id='shipment_delay_update' then
  perform 1 from ambassadors_local_context.profiles where org_id=r.org_id and customer_id=r.customer_id for share;
  perform 1 from ambassadors_local_workflow_jobs.config where id for share;
  perform 1 from ambassadors_local_contacts.contacts where id=r.contact_id for share;
 end if;
 v_reason:=ambassadors_local_merchant.policy(r);
 if v_reason is not null then
   update ambassadors_local_merchant.notifications set state=case when coalesce((checkpoint->>'modelStarted')::boolean,false) or coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'needs_attention' else 'skipped' end,
     step='done',reason_code=v_reason,owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 else update ambassadors_local_merchant.notifications set lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=r.id returning * into r;end if;
 return ambassadors_local_merchant.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_merchant_order_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_checkpoint jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_guard jsonb;v_data jsonb;v_task public.agent_tasks%rowtype;v_ready uuid;v_required jsonb;v_key text;begin
 if p_checkpoint is null or jsonb_typeof(p_checkpoint)<>'object' or (p_checkpoint-array['taskId','taskVersion','reasoningReceiptId','deliveryReceiptId','requiredProductIds','modelStarted','deliveryStarted'])<>'{}'::jsonb then raise exception 'INVALID_INPUT';end if;
 v_guard:=public.ambassadors_local_merchant_order_guard(p_id,p_owner,p_fence);
 if v_guard->'notification'->>'state'<>'running' then return v_guard;end if;
 r:=ambassadors_local_merchant.owned(p_id,p_owner,p_fence);if r.workflow_id<>'personalized_followup' then raise exception 'INVALID_INPUT';end if;v_data:=r.checkpoint||p_checkpoint;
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
   select * into v_task from public.agent_tasks where id=(v_data->>'taskId')::uuid and org_id=r.org_id and customer_id=r.customer_id and idempotency_key='merchant-order-task-'||r.id;
   if not found or v_task.brain_revision<>r.brain_revision or v_task.memory_consent_id is distinct from r.memory_consent_id or v_task.state='canceled' then raise exception 'CONFLICT';end if;
   if v_data ? 'taskVersion' and (v_data->>'taskVersion')::integer<>v_task.version then raise exception 'CONFLICT';end if;
   r.task_id:=v_task.id;r.task_version:=v_task.version;v_data:=v_data||jsonb_build_object('taskVersion',v_task.version);
 end if;
 if coalesce((v_data->>'modelStarted')::boolean,false) then
   if v_task.id is null or v_task.state<>'input_required' or v_task.checkpoint_json->>'step' is distinct from 'proposals_ready' then raise exception 'CONFLICT';end if;
 end if;
 v_ready:=ambassadors_local_merchant.ready_reasoning(r);
 if v_data ? 'reasoningReceiptId' and (v_data->>'reasoningReceiptId')::uuid is distinct from v_ready then raise exception 'CONFLICT';end if;
 if coalesce((v_data->>'deliveryStarted')::boolean,false) then
   if v_ready is null or not(v_data ? 'reasoningReceiptId') then raise exception 'CONFLICT';end if;
   select jsonb_agg(x.value->>'productId' order by x.n) into v_required from ambassadors_local_reasoning.receipts rr,
     lateral jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where rr.id=v_ready and x.n<=3;
   if jsonb_typeof(v_required) is distinct from 'array' or jsonb_array_length(v_required) not between 1 and 3 or v_data->'requiredProductIds' is distinct from v_required then raise exception 'CONFLICT';end if;
 end if;
 if v_data ? 'deliveryReceiptId' and not exists(select 1 from ambassadors_local_telegram.receipts where id=(v_data->>'deliveryReceiptId')::uuid and org_id=r.org_id and customer_id=r.customer_id
   and task_id=r.task_id and task_version=r.task_version and idempotency_key='merchant-order-send-'||r.id and contact_id=r.contact_id and contact_revision=r.contact_revision and contact_purpose=r.contact_purpose) then raise exception 'CONFLICT';end if;
 update ambassadors_local_merchant.notifications set checkpoint=v_data,task_id=r.task_id,task_version=r.task_version,
   reasoning_receipt_id=case when v_data ? 'reasoningReceiptId' then (v_data->>'reasoningReceiptId')::uuid else null end,
   delivery_receipt_id=case when v_data ? 'deliveryReceiptId' then (v_data->>'deliveryReceiptId')::uuid else null end,
   step=case when coalesce((v_data->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((v_data->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end,
   version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_merchant.claim_dto(r,p_owner);
end $$;
create or replace function public.ambassadors_local_merchant_order_finish(p_id uuid,p_owner uuid,p_fence bigint,p_state text,p_reason text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare r ambassadors_local_merchant.notifications%rowtype;v_state text;v_parent uuid;begin
 if p_state is null or p_state not in ('accepted','skipped','failed','needs_attention') or (p_reason is not null and p_reason not in ('CONSENT_REQUIRED','MESSAGING_DISABLED','PROMOTIONS_DISABLED','CONTACT_CHANGED','STALE_RECOMMENDATION','TRANSPORT_DISABLED','REQUEST_EXPIRED','WORKFLOW_DISABLED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN','REASONING_FAILED','DELIVERY_FAILED','NO_RECOMMENDATIONS','INTERNAL_ERROR')) then raise exception 'INVALID_INPUT';end if;
 r:=ambassadors_local_merchant.owned(p_id,p_owner,p_fence);v_state:=p_state;
 if ambassadors_local_merchant.delivery_proven(r) then
   v_state:='accepted';v_parent:=ambassadors_local_merchant.delivery_reference(r);
 elsif exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='failed') then v_state:='failed';
 elsif p_state='accepted' then raise exception 'CONFLICT';
 elsif coalesce((r.checkpoint->>'deliveryStarted')::boolean,false) or (coalesce((r.checkpoint->>'modelStarted')::boolean,false) and ambassadors_local_merchant.ready_reasoning(r) is null) then v_state:='needs_attention';end if;
 update ambassadors_local_merchant.notifications set state=v_state,step='done',reason_code=case when v_state='accepted' then null else p_reason end,
   delivery_receipt_id=coalesce(v_parent,delivery_receipt_id),owner=null,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=r.id returning * into r;
 return ambassadors_local_merchant.dto(r);
end $$;
create or replace function public.ambassadors_local_merchant_order_confirmation_reserve(p_id uuid,p_owner uuid,p_fence bigint)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_merchant.notifications%rowtype;q ambassadors_local_merchant.reservations%rowtype;v_guard jsonb;v_contact jsonb;v_new boolean:=false;begin
 v_guard:=public.ambassadors_local_merchant_order_guard(p_id,p_owner,p_fence);
 select * into r from ambassadors_local_merchant.notifications where id=p_id;
 if r.workflow_id not in ('purchase_confirmation','shipment_delay_update') then raise exception 'INVALID_INPUT';end if;
 select * into q from ambassadors_local_merchant.reservations where notification_id=p_id;
 if r.state='running' and q.id is null then
  v_contact:=public.ambassadors_local_telegram_contact_resolve(r.org_id,r.customer_id,r.bot_digest,'transactional',r.contact_id,r.contact_revision);
  if v_contact is null then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_merchant.reservations(notification_id,owner,fence,chat_hash,fingerprint)
   values(p_id,p_owner,p_fence,encode(public.digest(v_contact->>'chatId','sha256'),'hex'),encode(public.digest((case when r.workflow_id='shipment_delay_update' then jsonb_build_array(r.id,r.purchase_fact_id,r.customer_id,r.workflow_id,r.source_delay_id,r.expires_at,r.contact_id,r.contact_revision,r.contact_purpose,r.bot_digest,v_contact->>'chatId')
     else jsonb_build_array(r.id,r.purchase_fact_id,r.customer_id,r.contact_id,r.contact_revision,r.contact_purpose,r.bot_digest,v_contact->>'chatId') end)::text,'sha256'),'hex')) returning * into q;
  update ambassadors_local_merchant.notifications set checkpoint=checkpoint||'{"deliveryStarted":true}',step='delivery',version=version+1,updated_at=clock_timestamp() where id=p_id returning * into r;
  v_new:=true;
 end if;
 return ambassadors_local_merchant.claim_dto(r,p_owner)||jsonb_build_object('reservationId',q.id,'newlyReserved',v_new);
end $$;
create or replace function public.ambassadors_local_merchant_order_confirmation_settle(p_id uuid,p_owner uuid,p_fence bigint,p_reservation uuid,p_status text,p_message_id text,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare q ambassadors_local_merchant.reservations%rowtype;e ambassadors_local_merchant.evidence%rowtype;r ambassadors_local_merchant.notifications%rowtype;begin
 if p_status is null or p_status not in ('accepted','failed','unknown') or p_owner is null or p_fence is null or p_reservation is null then raise exception 'INVALID_INPUT';end if;
 if (p_status='accepted' and (p_message_id is null or p_message_id!~'^[1-9][0-9]{0,19}$' or p_error_code is not null))
  or (p_status<>'accepted' and (p_message_id is not null or p_error_code is null or p_error_code not in ('CONTACT_CHANGED','CONSENT_REQUIRED','TRANSPORT_DISABLED','WORKFLOW_DISABLED','REQUEST_EXPIRED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN'))) then raise exception 'INVALID_INPUT';end if;
 select * into r from ambassadors_local_merchant.notifications where id=p_id;
 if not found or r.workflow_id not in ('purchase_confirmation','shipment_delay_update') then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('merchant-confirmation-evidence:'||p_id::text,0));
 select * into q from ambassadors_local_merchant.reservations where id=p_reservation and notification_id=p_id;
 if not found or q.owner<>p_owner or q.fence<>p_fence then raise exception 'CONFLICT';end if;
 if exists(select 1 from ambassadors_local_merchant.evidence where reservation_id=q.id and status in ('accepted','failed') and status<>p_status) then raise exception 'CONFLICT';end if;
 select * into e from ambassadors_local_merchant.evidence where reservation_id=q.id and status=p_status;
 if found then if e.message_id is distinct from p_message_id or e.error_code is distinct from p_error_code then raise exception 'CONFLICT';end if;
 else insert into ambassadors_local_merchant.evidence(reservation_id,status,message_id,error_code) values(q.id,p_status,p_message_id,p_error_code);end if;
 -- Original owner evidence survives lease expiry. It never advances or renews the notification.
 select * into r from ambassadors_local_merchant.notifications where id=p_id;return ambassadors_local_merchant.dto(r);
end $$;
create or replace function public.ambassadors_local_merchant_order_reply_sources(p_bot_digest text,p_chat_hash text,p_message_id text)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('kind',case when n.workflow_id='shipment_delay_update' then 'merchant_shipment_delay_update' else 'merchant_order_confirmation' end,'id',q.id,'reference_id',case when n.workflow_id='shipment_delay_update' then n.source_delay_id::text else n.purchase_fact_id::text end,
 'customer_id',n.customer_id,'contact_id',n.contact_id,'contact_revision',n.contact_revision,'contact_purpose',n.contact_purpose)),'[]'::jsonb)
 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.notifications n on n.id=q.notification_id
 join ambassadors_local_merchant.evidence e on e.reservation_id=q.id and e.status='accepted'
 where n.org_id='northline' and n.workflow_id in ('purchase_confirmation','shipment_delay_update') and n.bot_digest=p_bot_digest and q.chat_hash=p_chat_hash and e.message_id=p_message_id;
$$;
revoke all on all functions in schema ambassadors_local_merchant from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_merchant to service_role;
do $$ declare f record;begin
 for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and (proname like 'ambassadors_local_merchant_order_%' or proname in ('ambassadors_local_zapier_order_event','ambassadors_local_zapier_shipment_delay_event')) loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
