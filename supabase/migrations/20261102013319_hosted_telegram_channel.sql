-- Hosted Telegram uses shared CRM snapshots; it never reads customer-agent memory.
create schema if not exists ambassadors_hosted_telegram;
revoke all on schema ambassadors_hosted_telegram from public,anon,authenticated;
grant usage on schema ambassadors_hosted_telegram to service_role;
create table if not exists ambassadors_hosted_telegram.channel(id boolean primary key default true check(id),installed_at timestamptz not null default clock_timestamp());
insert into ambassadors_hosted_telegram.channel(id) values(true) on conflict do nothing;
create table if not exists ambassadors_hosted_telegram.inbox(
 id uuid primary key default gen_random_uuid(),bot_digest text not null,update_id bigint not null,payload jsonb not null,fingerprint text not null,
 state text not null default 'queued' check(state in ('queued','running','completed','unknown')),owner uuid,fence bigint not null default 0,lease_until timestamptz,
 result jsonb,created_at timestamptz not null default clock_timestamp(),unique(bot_digest,update_id));
create table if not exists ambassadors_hosted_telegram.outbox(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id),kind text not null check(kind in ('experience','order')),
 actor_id text not null,request_key text not null,request_fingerprint text not null,source_revision text not null,snapshot jsonb not null,
 contact_id uuid not null,contact_revision integer not null,contact_purpose text not null,bot_digest text not null,
 source_receipt_id uuid references public.action_receipts(id),state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention')),
 reason_code text,version integer not null default 1,attempt integer not null default 0,owner uuid,fence bigint not null default 0,lease_until timestamptz,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null default(clock_timestamp()+interval '15 minutes'),
 unique(org_id,actor_id,request_key),unique(source_receipt_id));
create table if not exists ambassadors_hosted_telegram.parts(
 id uuid primary key default gen_random_uuid(),outbox_id uuid not null references ambassadors_hosted_telegram.outbox(id),ordinal integer not null check(ordinal between 0 and 3),
 status text not null default 'queued' check(status in ('queued','sending','accepted','failed','unknown')),payload jsonb not null,message_id text,error_code text,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),unique(outbox_id,ordinal),
 check((status='accepted')=(message_id is not null)));
create index if not exists hosted_telegram_outbox_due on ambassadors_hosted_telegram.outbox(state,created_at);
create index if not exists hosted_telegram_inbox_due on ambassadors_hosted_telegram.inbox(state,created_at);
create or replace function ambassadors_hosted_telegram.source_revision(p_customer text) returns text language sql stable security invoker set search_path=pg_catalog as $$
 select encode(public.digest(jsonb_build_object('customer',to_jsonb(c),'profile',(select to_jsonb(x) from ambassadors_local_context.profiles x where x.customer_id=c.id),
 'products',(select jsonb_agg(to_jsonb(p) order by p.id) from public.products p where p.org_id=c.org_id),
 'inventory',(select jsonb_agg(to_jsonb(i) order by i.id) from public.inventory i where i.org_id=c.org_id),
 'purchases',(select jsonb_agg(to_jsonb(o) order by o.id) from public.orders o where o.customer_id=c.id and o.org_id=c.org_id),
 'merchantPurchases',(select jsonb_agg(to_jsonb(f) order by f.id) from ambassadors_local_merchant.facts f where f.customer_id=c.id and f.org_id=c.org_id),
 'feedback',(select jsonb_agg(to_jsonb(v) order by v.product_id) from ambassadors_local_feedback.votes v where v.customer_id=c.id and v.org_id=c.org_id))::text,'sha256'),'hex')
 from public.customers c where c.id=p_customer and c.org_id='northline';
$$;
create or replace function ambassadors_hosted_telegram.experience_dto(o ambassadors_hosted_telegram.outbox) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',o.id,'customerId',o.customer_id,'customerName',o.snapshot->>'customerName','state',o.state,
 'step',case when o.state='queued' then 'queued' when o.state='running' then 'delivery' else 'done' end,'version',o.version,'attempt',o.attempt,
 'reasonCode',o.reason_code,'effectiveOutcome',case when o.state='accepted' then 'accepted' when o.state='failed' then 'failed' else null end,
 'taskId',null,'taskVersion',null,'reasoningReceiptId',null,'deliveryReceiptId',case when exists(select 1 from ambassadors_hosted_telegram.parts p where p.outbox_id=o.id and p.status='accepted') then o.id else null end,
 'createdAt',o.created_at,'updatedAt',o.updated_at,'expiresAt',o.expires_at);
$$;
create or replace function public.ambassadors_hosted_telegram_source(p_org text,p_actor text,p_customer text) returns text language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 return ambassadors_hosted_telegram.source_revision(p_customer);end $$;
create or replace function public.ambassadors_hosted_telegram_experience_enqueue(p_org text,p_actor text,p_customer text,p_key text,p_revision text,p_snapshot jsonb,p_bot_digest text) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
 declare o ambassadors_hosted_telegram.outbox%rowtype;c ambassadors_local_contacts.contacts%rowtype;fp text;pref text;begin
 if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_key is null or length(p_key) not between 8 and 160 or p_bot_digest !~ '^[a-f0-9]{64}$' or p_revision !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('hosted-telegram-command:'||p_actor||':'||p_key,0));
 fp:=encode(public.digest(jsonb_build_object('customerId',p_customer)::text,'sha256'),'hex');
 select * into o from ambassadors_hosted_telegram.outbox where org_id=p_org and actor_id=p_actor and request_key=p_key;
 if found then if o.request_fingerprint<>fp then raise exception 'CONFLICT';end if;return ambassadors_hosted_telegram.experience_dto(o);end if;
 perform pg_advisory_xact_lock(hashtextextended('hosted-telegram-customer:'||p_customer,0));
 if exists(select 1 from ambassadors_hosted_telegram.outbox where customer_id=p_customer and kind='experience' and state in ('queued','running','needs_attention')) then raise exception using message='CONFLICT',detail='An active or unresolved Telegram experience already exists.';end if;
 perform 1 from public.customers where id=p_customer and org_id=p_org and consented for share;if not found then raise exception 'CONSENT_REQUIRED';end if;
 select coalesce(message_preference,'proactive') into pref from ambassadors_local_context.profiles where customer_id=p_customer and org_id=p_org;
 if coalesce(pref,'proactive')<>'proactive' then raise exception 'CONSENT_REQUIRED';end if;
 select * into c from ambassadors_local_contacts.contacts where org_id=p_org and customer_id=p_customer and bot_digest=p_bot_digest and mode='customer_linked' and status='active' and verified_at is not null and purpose='transactional_and_proactive' for share;
 if not found then raise exception 'CONSENT_REQUIRED';end if;
 if ambassadors_hosted_telegram.source_revision(p_customer) is distinct from p_revision then raise exception 'CONFLICT';end if;
 if jsonb_typeof(p_snapshot)<>'object' or length(p_snapshot::text)>16384 or jsonb_typeof(p_snapshot->'parts')<>'array' or jsonb_array_length(p_snapshot->'parts') not between 2 and 4 then raise exception 'INVALID_INPUT';end if;
 insert into ambassadors_hosted_telegram.outbox(org_id,customer_id,kind,actor_id,request_key,request_fingerprint,source_revision,snapshot,contact_id,contact_revision,contact_purpose,bot_digest)
 values(p_org,p_customer,'experience',p_actor,p_key,fp,p_revision,p_snapshot,c.id,c.revision,c.purpose,p_bot_digest) returning * into o;
 insert into ambassadors_hosted_telegram.parts(outbox_id,ordinal,payload) select o.id,(e.ordinality-1)::integer,e.value from jsonb_array_elements(p_snapshot->'parts') with ordinality e;
 return ambassadors_hosted_telegram.experience_dto(o);end $$;
create or replace function public.ambassadors_hosted_telegram_experience_list(p_org text,p_actor text,p_customer text default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare rows jsonb;total integer;begin
 if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select count(*) into total from ambassadors_hosted_telegram.outbox o where o.org_id=p_org and o.kind='experience' and(p_customer is null or o.customer_id=p_customer);
 select coalesce(jsonb_agg(v.dto order by v.created_at desc),'[]'::jsonb) into rows from(select ambassadors_hosted_telegram.experience_dto(o) dto,o.created_at from ambassadors_hosted_telegram.outbox o where o.org_id=p_org and o.kind='experience' and(p_customer is null or o.customer_id=p_customer) order by o.created_at desc limit 50)v;
 return jsonb_build_object('customerId',p_customer,'commands',rows,'total',total,'limit',50);end $$;
create or replace function public.ambassadors_hosted_telegram_experience_get(p_org text,p_actor text,p_id uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare o ambassadors_hosted_telegram.outbox%rowtype;begin
 if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select * into o from ambassadors_hosted_telegram.outbox where org_id=p_org and id=p_id and kind='experience';if not found then raise exception 'NOT_FOUND';end if;return ambassadors_hosted_telegram.experience_dto(o);end $$;
create or replace function public.ambassadors_hosted_telegram_ingest(p_bot_digest text,p_update_id bigint,p_payload jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ declare r ambassadors_hosted_telegram.inbox%rowtype;fp text;begin
 if p_bot_digest !~ '^[a-f0-9]{64}$' or p_update_id is null or p_update_id<0 or p_update_id>9007199254740991 or jsonb_typeof(p_payload)<>'object' or length(p_payload::text)>32768 or(p_payload->>'update_id')::bigint is distinct from p_update_id then raise exception 'INVALID_INPUT';end if;
 fp:=encode(public.digest(p_payload::text,'sha256'),'hex');perform pg_advisory_xact_lock(hashtextextended('hosted-telegram-update:'||p_bot_digest||':'||p_update_id,0));
 select * into r from ambassadors_hosted_telegram.inbox where bot_digest=p_bot_digest and update_id=p_update_id;
 if found then if r.fingerprint<>fp then raise exception 'CONFLICT';end if;return jsonb_build_object('id',r.id,'disposition','duplicate');end if;
 insert into ambassadors_hosted_telegram.inbox(bot_digest,update_id,payload,fingerprint) values(p_bot_digest,p_update_id,p_payload,fp) returning * into r;
 return jsonb_build_object('id',r.id,'disposition','queued');end $$;
create or replace function public.ambassadors_hosted_telegram_inbox_claim(p_bot_digest text,p_owner uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare r ambassadors_hosted_telegram.inbox%rowtype;begin
 -- Inbox processing is provider-free, so an expired lease can safely replay canonical mutations.
 select * into r from ambassadors_hosted_telegram.inbox where bot_digest=p_bot_digest and(state='queued' or(state='running' and lease_until<clock_timestamp())) order by update_id for update skip locked limit 1;
 if not found then return null;end if;
 update ambassadors_hosted_telegram.inbox set state='running',owner=p_owner,fence=fence+1,lease_until=clock_timestamp()+interval '30 seconds' where id=r.id returning * into r;
 return jsonb_build_object('id',r.id,'owner',r.owner,'fence',r.fence,'payload',r.payload,'updateId',r.update_id,'botDigest',r.bot_digest);end $$;
create or replace function public.ambassadors_hosted_telegram_inbox_finish(p_id uuid,p_owner uuid,p_fence bigint,p_result jsonb) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare r ambassadors_hosted_telegram.inbox%rowtype;begin
 select * into r from ambassadors_hosted_telegram.inbox where id=p_id for update;
 if not found or r.owner is distinct from p_owner or r.fence<>p_fence then raise exception 'CONFLICT';end if;
 if r.state='completed' then return jsonb_build_object('id',r.id,'state',r.state);end if;
 if r.state<>'running' or r.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 update ambassadors_hosted_telegram.inbox set state='completed',result=p_result,lease_until=null where id=p_id;
 return jsonb_build_object('id',r.id,'state','completed');end $$;
create or replace function public.ambassadors_hosted_telegram_stop(p_bot_digest text,p_chat text,p_update_id bigint) returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$ declare c ambassadors_local_contacts.contacts%rowtype;begin
 select * into c from ambassadors_local_contacts.contacts where bot_digest=p_bot_digest and chat_id=p_chat and sender_id=p_chat and mode='customer_linked' and status='active' and verified_at is not null;
 if not found then return '{"applied":false}'::jsonb;end if;
 perform public.ambassadors_local_context_preference(c.org_id,c.customer_id,'none','hosted-telegram-stop-'||left(p_bot_digest,16)||'-'||p_update_id);return '{"applied":true}'::jsonb;end $$;
create or replace function public.ambassadors_hosted_telegram_receipts_enqueue(p_bot_digest text,p_origin text) returns integer language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r record;c ambassadors_local_contacts.contacts%rowtype;o ambassadors_hosted_telegram.outbox%rowtype;n integer:=0;payload jsonb;begin
 if p_bot_digest !~ '^[a-f0-9]{64}$' or p_origin !~ '^https://[A-Za-z0-9.-]+(:443)?$' then raise exception 'INVALID_INPUT';end if;
 if not exists(select 1 from ambassadors_local_workflows.rules where id='purchase_confirmation' and enabled) then return 0;end if;
 for r in select a.*,purchase.customer_id,purchase.product_id,purchase.quantity,purchase.total_cents,person.name customer_name,catalog.name product_name,catalog.beauty
 from public.action_receipts a join public.orders purchase on purchase.id=a.order_id and purchase.org_id=a.org_id
 join public.customers person on person.id=purchase.customer_id and person.org_id=purchase.org_id join public.products catalog on catalog.id=purchase.product_id and catalog.org_id=purchase.org_id
 where a.org_id='northline' and a.dto->>'status'='completed' and purchase.status='simulated_completed' and purchase.run_id=a.run_id
 and a.dto->>'productId'=purchase.product_id and(a.dto->>'totalCents')::integer=purchase.total_cents and person.consented and a.created_at>=(select installed_at from ambassadors_hosted_telegram.channel where id)
 and not exists(select 1 from ambassadors_hosted_telegram.outbox x where x.source_receipt_id=a.id)
 order by a.created_at limit 20 loop
 select * into c from ambassadors_local_contacts.contacts where org_id='northline' and customer_id=r.customer_id and bot_digest=p_bot_digest and mode='customer_linked' and status='active' and verified_at is not null;
 if not found or coalesce((select message_preference from ambassadors_local_context.profiles where customer_id=r.customer_id),'proactive')='none' then continue;end if;
 payload:=jsonb_build_object('method','sendMessage','text',format('Hi %s — your %s simulated order is confirmed: %s × %s, $%s total. No payment was taken. View your saved receipt in your private storefront.',split_part(r.customer_name,' ',1),case when r.beauty is not null then 'Dew Edit' else 'Ambassadors' end,r.quantity,r.product_name,to_char(r.total_cents/100.0,'FM999999990.00')),
 'url',p_origin||'/shop/'||r.customer_id,'label','View your order');
 insert into ambassadors_hosted_telegram.outbox(org_id,customer_id,kind,actor_id,request_key,request_fingerprint,source_revision,snapshot,contact_id,contact_revision,contact_purpose,bot_digest,source_receipt_id,expires_at)
 values('northline',r.customer_id,'order','brand_agent','receipt-'||r.id,r.id::text,r.id::text,jsonb_build_object('customerName',r.customer_name,'orderId',r.order_id,'receiptId',r.id,'ruleRevision',(select revision from ambassadors_local_workflows.rules where id='purchase_confirmation')),c.id,c.revision,c.purpose,p_bot_digest,r.id,clock_timestamp()+interval '24 hours') on conflict do nothing returning * into o;
 if found then insert into ambassadors_hosted_telegram.parts(outbox_id,ordinal,payload) values(o.id,0,payload);n:=n+1;end if;
 end loop;return n;end $$;
create or replace function ambassadors_hosted_telegram.permitted(o ambassadors_hosted_telegram.outbox) returns text language plpgsql security invoker set search_path=pg_catalog as $$
declare c ambassadors_local_contacts.contacts%rowtype;pref text;begin
 perform 1 from public.customers where id=o.customer_id and org_id=o.org_id and consented for share;if not found then return 'CONSENT_REQUIRED';end if;
 select * into c from ambassadors_local_contacts.contacts where id=o.contact_id and org_id=o.org_id for share;
 if not found or c.customer_id<>o.customer_id or c.bot_digest<>o.bot_digest or c.mode<>'customer_linked' or c.verified_at is null or c.status<>'active' or c.revision<>o.contact_revision or c.purpose<>o.contact_purpose then return 'CONTACT_CHANGED';end if;
 select coalesce(message_preference,'proactive') into pref from ambassadors_local_context.profiles where customer_id=o.customer_id and org_id=o.org_id;
 if pref='none' or(o.kind='experience' and(coalesce(pref,'proactive')<>'proactive' or c.purpose<>'transactional_and_proactive')) then return 'PROMOTIONS_DISABLED';end if;
 if o.kind='order' and not exists(select 1 from ambassadors_local_workflows.rules where id='purchase_confirmation' and enabled) then return 'TRANSPORT_DISABLED';end if;
 if o.kind='experience' and ambassadors_hosted_telegram.source_revision(o.customer_id) is distinct from o.source_revision then return 'STALE_RECOMMENDATION';end if;
 if o.expires_at<=clock_timestamp() then return 'REQUEST_EXPIRED';end if;return null;end $$;
create or replace function public.ambassadors_hosted_telegram_outbox_claim(p_bot_digest text,p_owner uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare o ambassadors_hosted_telegram.outbox%rowtype;why text;begin
 for o in select * from ambassadors_hosted_telegram.outbox where bot_digest=p_bot_digest and(state='queued' or(state='running' and lease_until<clock_timestamp())) order by case when kind='order' then 0 else 1 end,created_at for update skip locked limit 20 loop
 if exists(select 1 from ambassadors_hosted_telegram.parts where outbox_id=o.id and status in ('sending','unknown')) then
 update ambassadors_hosted_telegram.parts set status='unknown',error_code='PROVIDER_OUTCOME_UNKNOWN',updated_at=clock_timestamp() where outbox_id=o.id and status='sending';
 update ambassadors_hosted_telegram.outbox set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',lease_until=null,version=version+1,updated_at=clock_timestamp() where id=o.id;continue;end if;
 why:=ambassadors_hosted_telegram.permitted(o);
 if why is not null then update ambassadors_hosted_telegram.outbox set state='skipped',reason_code=why,lease_until=null,version=version+1,updated_at=clock_timestamp() where id=o.id;continue;end if;
 update ambassadors_hosted_telegram.outbox set state='running',owner=p_owner,fence=fence+1,lease_until=clock_timestamp()+interval '75 seconds',attempt=attempt+1,version=version+1,updated_at=clock_timestamp() where id=o.id returning * into o;
 return jsonb_build_object('id',o.id,'owner',o.owner,'fence',o.fence,'customerId',o.customer_id,'kind',o.kind,'contactId',o.contact_id,'contactRevision',o.contact_revision,'contactPurpose',o.contact_purpose,
 'parts',(select jsonb_agg(jsonb_build_object('id',p.id,'ordinal',p.ordinal,'status',p.status,'payload',p.payload) order by p.ordinal) from ambassadors_hosted_telegram.parts p where p.outbox_id=o.id));
 end loop;return null;end $$;
create or replace function public.ambassadors_hosted_telegram_part_start(p_id uuid,p_owner uuid,p_fence bigint,p_part uuid) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare o ambassadors_hosted_telegram.outbox%rowtype;p ambassadors_hosted_telegram.parts%rowtype;why text;chat text;begin
 select * into o from ambassadors_hosted_telegram.outbox where id=p_id for update;
 if not found or o.owner is distinct from p_owner or o.fence<>p_fence or o.state<>'running' or o.lease_until<=clock_timestamp() then raise exception 'CONFLICT';end if;
 select * into p from ambassadors_hosted_telegram.parts where id=p_part and outbox_id=o.id for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if p.status<>'queued' then return jsonb_build_object('send',false,'status',p.status);end if;
 why:=ambassadors_hosted_telegram.permitted(o);
 if why is not null then update ambassadors_hosted_telegram.outbox set state='skipped',reason_code=why,version=version+1,updated_at=clock_timestamp(),lease_until=null where id=o.id;return jsonb_build_object('send',false,'status','skipped');end if;
 select chat_id into chat from ambassadors_local_contacts.contacts where id=o.contact_id;
 update ambassadors_hosted_telegram.parts set status='sending',updated_at=clock_timestamp() where id=p.id;
 return jsonb_build_object('send',true,'chatId',chat,'payload',p.payload);end $$;
create or replace function public.ambassadors_hosted_telegram_part_settle(p_id uuid,p_owner uuid,p_fence bigint,p_part uuid,p_status text,p_message_id text,p_error text) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare o ambassadors_hosted_telegram.outbox%rowtype;p ambassadors_hosted_telegram.parts%rowtype;next_state text;begin
 if p_status not in ('accepted','failed','unknown') or(p_status='accepted') is distinct from(p_message_id is not null) or(p_message_id is not null and p_message_id !~ '^[1-9][0-9]{0,19}$')
 or p_error is distinct from (case p_status when 'failed' then 'PROVIDER_REJECTED' when 'unknown' then 'PROVIDER_OUTCOME_UNKNOWN' else null end) then raise exception 'INVALID_INPUT';end if;
 select * into o from ambassadors_hosted_telegram.outbox where id=p_id for update;
 if not found or o.owner is distinct from p_owner or o.fence<>p_fence then raise exception 'CONFLICT';end if;
 select * into p from ambassadors_hosted_telegram.parts where id=p_part and outbox_id=o.id for update;
 if not found then raise exception 'NOT_FOUND';end if;
 if p.status in ('accepted','failed','unknown') then
 if p.status<>p_status or p.message_id is distinct from p_message_id or p.error_code is distinct from p_error then raise exception 'CONFLICT';end if;
 return jsonb_build_object('id',o.id,'state',o.state);end if;
 if p.status<>'sending' then raise exception 'CONFLICT';end if;
 update ambassadors_hosted_telegram.parts set status=p_status,message_id=p_message_id,error_code=p_error,updated_at=clock_timestamp() where id=p.id;
 next_state:=case when p_status='unknown' then 'needs_attention' when p_status='failed' then 'failed' when not exists(select 1 from ambassadors_hosted_telegram.parts where outbox_id=o.id and status<>'accepted') then 'accepted' else 'running' end;
 update ambassadors_hosted_telegram.outbox set state=next_state,reason_code=case when next_state='needs_attention' then 'PROVIDER_OUTCOME_UNKNOWN' when next_state='failed' then 'DELIVERY_FAILED' else null end,
 version=version+1,updated_at=clock_timestamp(),lease_until=case when next_state='running' then lease_until else null end where id=o.id;
 return jsonb_build_object('id',o.id,'state',next_state);end $$;
create or replace function public.ambassadors_hosted_telegram_workflow_jobs(p_org text,p_actor text,p_customer text,p_order uuid default null) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ begin
 if p_org is distinct from 'northline' or p_actor is null or(p_actor not in ('operator_demo','manager_demo') and p_actor is distinct from p_customer) then raise exception 'UNAUTHORIZED';end if;
 return jsonb_build_object('jobs',coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'customerId',o.customer_id,'workflowId','purchase_confirmation','workflowName','Order update',
 'orderId',a.order_id,'sourceReceiptId',a.id,'sourceRunId',a.run_id,'ruleRevision',(o.snapshot->>'ruleRevision')::integer,'state',o.state,'step',case when o.state='queued' then 'queued' when o.state='running' then 'delivery' else 'done' end,
 'version',o.version,'attempt',o.attempt,'canRetry',false,'canCancel',false,'createdAt',o.created_at,'updatedAt',o.updated_at)) from ambassadors_hosted_telegram.outbox o join public.action_receipts a on a.id=o.source_receipt_id
 where o.org_id=p_org and(p_customer is null or o.customer_id=p_customer) and(p_order is null or a.order_id=p_order)),'[]'::jsonb));end $$;
create or replace function public.ambassadors_hosted_telegram_reply_sources(p_bot_digest text,p_chat_hash text,p_message_id text) returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select coalesce(jsonb_agg(jsonb_build_object('kind',case when o.kind='order' then 'order_confirmation' when p.ordinal=0 then 'recommendation' else 'product_card' end,'id',p.id,'reference_id',o.id::text,
 'customer_id',o.customer_id,'contact_id',o.contact_id,'contact_revision',o.contact_revision,'contact_purpose',o.contact_purpose)),'[]'::jsonb)
 from ambassadors_hosted_telegram.parts p join ambassadors_hosted_telegram.outbox o on o.id=p.outbox_id join ambassadors_local_contacts.contacts c on c.id=o.contact_id
 where o.bot_digest=p_bot_digest and encode(public.digest(c.chat_id,'sha256'),'hex')=p_chat_hash and p.message_id=p_message_id and p.status='accepted';
$$;

-- Preserve canonical reply validation and add only verified hosted message evidence.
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
    v_sources:=v_sources||public.ambassadors_hosted_telegram_reply_sources(p_bot_digest,v_hash,p_reply_message_id);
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
do $$ declare t text;f record;begin
 foreach t in array array['channel','inbox','outbox','parts'] loop
 execute format('alter table ambassadors_hosted_telegram.%I enable row level security',t);
 execute format('revoke all on ambassadors_hosted_telegram.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update on ambassadors_hosted_telegram.%I to service_role',t);
 if not exists(select 1 from pg_policies where schemaname='ambassadors_hosted_telegram' and tablename=t and policyname='service_only') then
 execute format('create policy service_only on ambassadors_hosted_telegram.%I for all to service_role using(true) with check(true)',t);end if;
 end loop;
 for f in select oid::regprocedure sig from pg_proc where pronamespace='ambassadors_hosted_telegram'::regnamespace or(pronamespace='public'::regnamespace and(proname like 'ambassadors_hosted_telegram_%' or proname='ambassadors_local_customer_reply_intake')) loop
 execute format('revoke all on function %s from public,anon,authenticated',f.sig);execute format('grant execute on function %s to service_role',f.sig);end loop;
end $$;
notify pgrst,'reload schema';
-- Exact receipt recovery precedes current transport/source gates.
create or replace function public.ambassadors_hosted_telegram_experience_replay(p_org text,p_actor text,p_customer text,p_key text) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare o ambassadors_hosted_telegram.outbox%rowtype;begin
 if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 select * into o from ambassadors_hosted_telegram.outbox where org_id=p_org and actor_id=p_actor and request_key=p_key and kind='experience';
 if not found then return null;end if;if o.customer_id is distinct from p_customer then raise exception 'CONFLICT';end if;return ambassadors_hosted_telegram.experience_dto(o);end $$;
create or replace function ambassadors_hosted_telegram.freeze_source() returns trigger language plpgsql security invoker set search_path=pg_catalog as $$ declare allowed text[];begin
 allowed:=case tg_table_name when 'outbox' then array['state','reason_code','version','attempt','owner','fence','lease_until','updated_at'] when 'parts' then array['status','message_id','error_code','updated_at'] else array['state','owner','fence','lease_until','result'] end;
 if (to_jsonb(new)-allowed) is distinct from(to_jsonb(old)-allowed) then raise exception 'CONFLICT';end if;return new;end $$;
do $$ declare binding record;existing pg_trigger%rowtype;begin
 for binding in select * from(values('freeze_hosted_telegram_inbox','inbox'),('freeze_hosted_telegram_outbox','outbox'),('freeze_hosted_telegram_part','parts')) names(trigger_name,table_name) loop
 select * into existing from pg_trigger where tgrelid=to_regclass('ambassadors_hosted_telegram.'||binding.table_name) and tgname=binding.trigger_name;
 if found then
 if existing.tgfoid is distinct from to_regprocedure('ambassadors_hosted_telegram.freeze_source()') or existing.tgtype<>19 or existing.tgenabled<>'O'
 or existing.tgisinternal or existing.tgqual is not null or existing.tgnargs<>0 or existing.tgattr::text<>'' then raise exception using message='CONFLICT',detail='Existing Telegram immutability trigger has an unexpected binding.';end if;
 else execute format('create trigger %I before update on ambassadors_hosted_telegram.%I for each row execute function ambassadors_hosted_telegram.freeze_source()',binding.trigger_name,binding.table_name);
 end if;end loop;
end $$;
create or replace function public.ambassadors_hosted_telegram_readiness() returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$ declare missing text[]:='{}';sig text;fn oid;r record;begin
 foreach sig in array array['channel','inbox','outbox','parts'] loop if to_regclass('ambassadors_hosted_telegram.'||sig) is null then missing:=array_append(missing,'table:'||sig);end if;end loop;
 foreach sig in array array[
 'ambassadors_hosted_telegram_ingest(text,bigint,jsonb)','ambassadors_hosted_telegram_inbox_claim(text,uuid)','ambassadors_hosted_telegram_inbox_finish(uuid,uuid,bigint,jsonb)',
 'ambassadors_hosted_telegram_outbox_claim(text,uuid)','ambassadors_hosted_telegram_part_start(uuid,uuid,bigint,uuid)','ambassadors_hosted_telegram_part_settle(uuid,uuid,bigint,uuid,text,text,text)',
 'ambassadors_hosted_telegram_source(text,text,text)','ambassadors_hosted_telegram_experience_enqueue(text,text,text,text,text,jsonb,text)',
 'ambassadors_hosted_telegram_experience_list(text,text,text)','ambassadors_hosted_telegram_experience_get(text,text,uuid)','ambassadors_hosted_telegram_experience_replay(text,text,text,text)',
 'ambassadors_hosted_telegram_receipts_enqueue(text,text)','ambassadors_hosted_telegram_workflow_jobs(text,text,text,uuid)','ambassadors_hosted_telegram_stop(text,text,bigint)','ambassadors_hosted_telegram_reply_sources(text,text,text)'] loop
 fn:=to_regprocedure('public.'||sig);if fn is null then missing:=array_append(missing,'rpc:'||sig);end if;end loop;
 for r in select p.oid,p.proname,p.prosecdef from pg_proc p where p.pronamespace='ambassadors_hosted_telegram'::regnamespace or(p.pronamespace='public'::regnamespace and p.proname like 'ambassadors_hosted_telegram_%') loop
 if r.prosecdef or has_function_privilege('anon',r.oid,'execute') or has_function_privilege('authenticated',r.oid,'execute') or not has_function_privilege('service_role',r.oid,'execute') then missing:=array_append(missing,'acl:'||r.proname);end if;end loop;
 for r in select c.oid,c.relname,c.relrowsecurity from pg_class c where c.relnamespace='ambassadors_hosted_telegram'::regnamespace and c.relkind='r' loop
 if not r.relrowsecurity or has_table_privilege('anon',r.oid,'select,insert,update,delete') or has_table_privilege('authenticated',r.oid,'select,insert,update,delete') or not has_table_privilege('service_role',r.oid,'select,insert,update') then missing:=array_append(missing,'table:'||r.relname);end if;end loop;
 return jsonb_build_object('ready',cardinality(missing)=0,'missing',to_jsonb(missing));end $$;
do $$ declare f record;begin for f in select oid::regprocedure sig from pg_proc where pronamespace='ambassadors_hosted_telegram'::regnamespace or(pronamespace='public'::regnamespace and proname like 'ambassadors_hosted_telegram_%') loop
 execute format('revoke all on function %s from public,anon,authenticated',f.sig);execute format('grant execute on function %s to service_role',f.sig);end loop;end $$;
notify pgrst,'reload schema';
