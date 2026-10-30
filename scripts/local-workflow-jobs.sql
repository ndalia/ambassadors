-- Durable local purchase jobs. Installation is disabled and performs no backfill.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() is null or inet_server_port() is distinct from 54329 or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then
    raise exception 'Workflow jobs require the isolated loopback demo database';
  end if;
end $$;
create schema if not exists ambassadors_local_workflow_jobs;
revoke all on schema ambassadors_local_workflow_jobs from public,anon,authenticated;
grant usage on schema ambassadors_local_workflow_jobs to service_role;
create table if not exists ambassadors_local_workflow_jobs.config(id boolean primary key default true check(id),enabled boolean not null default false,bot_digest text);
alter table ambassadors_local_workflow_jobs.config add column if not exists bot_digest text;
insert into ambassadors_local_workflow_jobs.config(id,enabled) values(true,false) on conflict do nothing;
create table if not exists ambassadors_local_workflow_jobs.jobs(
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null,order_id uuid not null,source_receipt_id uuid not null,source_run_id uuid not null,
  workflow_id text not null check(workflow_id in ('purchase_confirmation','personalized_followup','shipment_recovery_offer','shipment_delay_update')),rule_revision integer not null,
  state text not null default 'queued' check(state in ('queued','running','accepted','skipped','failed','needs_attention','cancelled')),
  step text not null default 'queued' check(step in ('queued','preparing','reasoning','delivery','done')),
  version integer not null default 1,attempt integer not null default 0,fence bigint not null default 0,lease_owner uuid,lease_until timestamptz,
  model_started boolean not null default false,delivery_started boolean not null default false,effect_inflight boolean not null default false,
  contact_id uuid,contact_revision integer,contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive')),
  source_offer_id uuid,source_offer_version integer,
  checkpoint_data jsonb not null default '{}'::jsonb,reason_code text,reason text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  check((workflow_id='shipment_recovery_offer')=(source_offer_id is not null and source_offer_version is not null))
);
alter table ambassadors_local_workflow_jobs.jobs add column if not exists contact_id uuid;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists contact_revision integer;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists contact_purpose text;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_offer_id uuid;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_offer_version integer;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_case_id uuid references ambassadors_local_recovery.cases(id) on delete cascade;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists source_report_version integer;
alter table ambassadors_local_workflow_jobs.jobs add column if not exists recovery_checked_at timestamptz;
do $$ declare c text;definition text; begin
  alter table ambassadors_local_workflow_jobs.jobs drop constraint if exists jobs_workflow_id_check;
  alter table ambassadors_local_workflow_jobs.jobs drop constraint if exists jobs_org_id_source_receipt_id_workflow_id_key;
  for c,definition in select conname,pg_get_constraintdef(oid) from pg_constraint
    where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and contype='c' loop
    if definition like '%workflow_id%' and definition not like '%shipment_recovery_offer%' then
      execute format('alter table ambassadors_local_workflow_jobs.jobs drop constraint %I',c);
    end if;
  end loop;
  select conname into c from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and contype='u'
    and pg_get_constraintdef(oid)='UNIQUE (org_id, source_receipt_id, workflow_id)';
  if c is not null then execute format('alter table ambassadors_local_workflow_jobs.jobs drop constraint %I',c); end if;
  alter table ambassadors_local_workflow_jobs.jobs drop constraint if exists workflow_jobs_kind_check;
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_kind_check') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_kind_check check(workflow_id in ('purchase_confirmation','personalized_followup','shipment_recovery_offer','shipment_delay_update'));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_recovery_source_check') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_recovery_source_check check((workflow_id='shipment_recovery_offer')=(source_offer_id is not null and source_offer_version is not null));
  end if;
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_delay_source_check') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_delay_source_check check((workflow_id='shipment_delay_update' and source_case_id is not null and source_report_version is not distinct from 1) or (workflow_id<>'shipment_delay_update' and source_case_id is null and source_report_version is null));
  end if;
end $$;
create unique index if not exists workflow_jobs_delay_unique on ambassadors_local_workflow_jobs.jobs(org_id,source_case_id) where workflow_id='shipment_delay_update';
create unique index if not exists workflow_jobs_purchase_unique on ambassadors_local_workflow_jobs.jobs(org_id,source_receipt_id,workflow_id)
  where workflow_id in ('purchase_confirmation','personalized_followup');
create unique index if not exists workflow_jobs_recovery_unique on ambassadors_local_workflow_jobs.jobs(org_id,source_offer_id,source_offer_version)
  where workflow_id='shipment_recovery_offer';
create table if not exists ambassadors_local_workflow_jobs.dispatches(
  source_receipt_id uuid primary key references public.action_receipts(id) on delete cascade,
  org_id text not null,customer_id text not null,mode text not null check(mode in ('durable','legacy','blocked')),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists workflow_jobs_due on ambassadors_local_workflow_jobs.jobs(state,created_at);
create table if not exists ambassadors_local_workflow_jobs.events(
  id uuid primary key default gen_random_uuid(),job_id uuid not null references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
  type text not null,step text not null,summary text not null,created_at timestamptz not null default clock_timestamp()
);
create table if not exists ambassadors_local_workflow_jobs.recovery_deliveries(
  id uuid primary key default gen_random_uuid(),job_id uuid not null unique references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
  org_id text not null,customer_id text not null,offer_id uuid not null,offer_version integer not null,
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null check(contact_purpose='transactional_and_proactive'),
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),chat_hash text not null check(chat_hash ~ '^[a-f0-9]{64}$'),
  reservation_owner uuid,reservation_fence bigint,
  idempotency_key text not null,fingerprint text not null,status text not null check(status in ('sending','accepted','failed','unknown')),
  message_id text,provider_status text,error_code text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,offer_id,offer_version)
);
alter table ambassadors_local_workflow_jobs.recovery_deliveries add column if not exists reservation_owner uuid;
alter table ambassadors_local_workflow_jobs.recovery_deliveries add column if not exists reservation_fence bigint;
create table if not exists ambassadors_local_workflow_jobs.delay_deliveries(
  id uuid primary key default gen_random_uuid(),job_id uuid not null unique references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
  org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
  case_id uuid not null references ambassadors_local_recovery.cases(id) on delete cascade,report_version integer not null check(report_version=1),
  contact_id uuid not null,contact_revision integer not null,contact_purpose text not null check(contact_purpose in ('transactional','transactional_and_proactive')),
  bot_digest text not null check(bot_digest ~ '^[a-f0-9]{64}$'),chat_hash text not null check(chat_hash ~ '^[a-f0-9]{64}$'),
  reservation_owner uuid not null,reservation_fence bigint not null,idempotency_key text not null,fingerprint text not null,
  status text not null check(status in ('sending','accepted','failed','unknown')),message_id text,provider_status text,error_code text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),unique(org_id,case_id)
);
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_workflow_jobs.jobs'::regclass and conname='workflow_jobs_source_receipt_fk') then
    alter table ambassadors_local_workflow_jobs.jobs add constraint workflow_jobs_source_receipt_fk foreign key(source_receipt_id) references public.action_receipts(id) on delete cascade;
  end if;
  alter table ambassadors_local_workflow_jobs.events drop constraint if exists events_job_id_fkey;
  alter table ambassadors_local_workflow_jobs.events add constraint events_job_id_fkey foreign key(job_id) references ambassadors_local_workflow_jobs.jobs(id) on delete cascade;
end $$;
do $$ declare t text; begin
  foreach t in array array['config','jobs','events','dispatches','recovery_deliveries','delay_deliveries'] loop
    execute format('alter table ambassadors_local_workflow_jobs.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_workflow_jobs.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_workflow_jobs.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_workflow_jobs' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_workflow_jobs.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function ambassadors_local_workflow_jobs.dto(j ambassadors_local_workflow_jobs.jobs)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object('id',j.id,'workflowId',j.workflow_id,'customerId',j.customer_id,'orderId',j.order_id,
    'sourceReceiptId',j.source_receipt_id,'sourceRunId',j.source_run_id,'ruleRevision',j.rule_revision,'state',j.state,'step',j.step,
    'sourceOfferId',j.source_offer_id,'sourceOfferVersion',j.source_offer_version,'sourceCaseId',j.source_case_id,'sourceReportVersion',j.source_report_version,
    'version',j.version,'attempt',j.attempt,'taskId',j.checkpoint_data->>'taskId','deliveryReceiptId',j.checkpoint_data->>'deliveryReceiptId',
    'reasonCode',j.reason_code,'reason',j.reason,
    'canRetry',j.state='failed' and not j.effect_inflight and not j.delivery_started and (not j.model_started or coalesce(j.checkpoint_data->>'reasoningReady'='true',false)),
    'canCancel',j.state in ('queued','running','failed','needs_attention'),'createdAt',j.created_at,'updatedAt',j.updated_at));
$$;
create or replace function ambassadors_local_workflow_jobs.event(j ambassadors_local_workflow_jobs.jobs,p_type text,p_summary text)
returns void language sql security invoker set search_path=pg_catalog as $$
  insert into ambassadors_local_workflow_jobs.events(job_id,type,step,summary) values(j.id,p_type,j.step,left(p_summary,240));
$$;
create or replace function ambassadors_local_workflow_jobs.context(j ambassadors_local_workflow_jobs.jobs)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('job',ambassadors_local_workflow_jobs.dto(j)||jsonb_strip_nulls(jsonb_build_object('contactId',j.contact_id,'contactRevision',j.contact_revision,'contactPurpose',j.contact_purpose)),'fence',j.fence,'leaseOwner',j.lease_owner,
    'leaseUntil',j.lease_until,'data',j.checkpoint_data,'modelStarted',j.model_started,'deliveryStarted',j.delivery_started,'effectInflight',j.effect_inflight);
$$;
-- Validate the immutable report, not a later offer/version or mutable catalog name.
create or replace function ambassadors_local_workflow_jobs.delay_source_valid(j ambassadors_local_workflow_jobs.jobs)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
  select j.workflow_id='shipment_delay_update' and j.source_report_version is not distinct from 1 and exists(
    select 1 from ambassadors_local_recovery.cases k
    join public.orders o on o.id=k.order_id and o.org_id=k.org_id and o.customer_id=k.customer_id and o.run_id=k.source_run_id
    join public.action_receipts a on a.id=k.source_receipt_id and a.org_id=k.org_id and a.order_id=o.id and a.run_id=o.run_id
    join public.agent_runs run on run.id=o.run_id and run.org_id=o.org_id and run.customer_id=o.customer_id
    where k.id=j.source_case_id and k.org_id=j.org_id and k.customer_id=j.customer_id and k.order_id=j.order_id
      and k.source_receipt_id=j.source_receipt_id and k.source_run_id=j.source_run_id and o.status='simulated_completed'
      and k.order_snapshot->>'orderId'=o.id::text and k.order_snapshot->>'receiptId'=a.id::text and k.order_snapshot->>'runId'=o.run_id::text
      and k.order_snapshot->>'productId'=o.product_id and k.order_snapshot->>'totalCents'=o.total_cents::text
      and (k.order_snapshot->>'purchasedAt')::timestamptz=o.created_at
      and a.dto->>'id'=a.id::text and a.dto->>'runId'=o.run_id::text and a.dto->>'productId'=o.product_id and a.dto->>'totalCents'=o.total_cents::text);
$$;
create or replace function ambassadors_local_workflow_jobs.enqueue_delay_report()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;c public.customers%rowtype;contact jsonb;bot text;enabled boolean;code text;pref text;
begin
  j.org_id:=new.org_id;j.customer_id:=new.customer_id;j.order_id:=new.order_id;j.source_receipt_id:=new.source_receipt_id;j.source_run_id:=new.source_run_id;
  j.workflow_id:='shipment_delay_update';j.source_case_id:=new.id;j.source_report_version:=1;
  if new.version<>1 or new.reported_by is distinct from 'operator_demo' or ambassadors_local_workflow_jobs.delay_source_valid(j) is not true
    or not exists(select 1 from public.orders o join public.products p on p.id=o.product_id and p.org_id=o.org_id
      where o.id=new.order_id and o.org_id=new.org_id and new.order_snapshot=jsonb_build_object('orderId',o.id,'receiptId',new.source_receipt_id,'runId',o.run_id,
        'productId',o.product_id,'productName',p.name,'totalCents',o.total_cents,'color',p.color,'purchasedAt',o.created_at))
    or coalesce(length(new.delay_evidence),0)<10 then raise exception 'CONFLICT';end if;
  select * into c from public.customers where org_id=new.org_id and id=new.customer_id for share;
  select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=new.org_id and customer_id=new.customer_id),'proactive') into pref;
  select cfg.bot_digest,cfg.enabled into bot,enabled from ambassadors_local_workflow_jobs.config cfg where id;
  contact:=case when bot ~ '^[a-f0-9]{64}$' then public.ambassadors_local_telegram_contact_resolve(new.org_id,new.customer_id,bot,'transactional') else null end;
  code:=case when not coalesce(enabled,false) then 'WORKFLOW_DISABLED' when not coalesce(c.consented,false) then 'CONSENT_WITHDRAWN'
    when pref='none' then 'CONTACT_POLICY' when contact is null then 'CONTACT_UNBOUND' else null end;
  insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,reason_code,reason,
    contact_id,contact_revision,contact_purpose,source_case_id,source_report_version,checkpoint_data)
    values(new.org_id,new.customer_id,new.order_id,new.source_receipt_id,new.source_run_id,'shipment_delay_update',1,
      case when code is null then 'queued' else 'skipped' end,case when code is null then 'queued' else 'done' end,code,
      case when code is null then null else 'The shipment-delay update was excluded by delivery policy when the delay was reported.' end,
      (contact->>'id')::uuid,(contact->>'revision')::integer,contact->>'purpose',new.id,1,
      jsonb_build_object('delayBotDigest',bot,'delay',jsonb_build_object('customerFirstName',coalesce(nullif(split_part(c.name,' ',1),''),'Customer'),
        'originalProductName',new.order_snapshot->>'productName')))
    returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,case when code is null then 'queued' else 'skipped' end,
    coalesce(j.reason,'A reported shipment delay queued an order update.'));
  return new;
end $$;
drop trigger if exists ambassadors_enqueue_shipment_delay on ambassadors_local_recovery.cases;
create trigger ambassadors_enqueue_shipment_delay after insert on ambassadors_local_recovery.cases for each row execute function ambassadors_local_workflow_jobs.enqueue_delay_report();
create or replace function public.ambassadors_local_recovery_offer_enqueue(p_offer uuid,p_version integer)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o record;k record;c record;contact jsonb;bot_digest text;pref text;job ambassadors_local_workflow_jobs.jobs%rowtype;checkpoint jsonb;why text;state text;inserted boolean:=false;
begin
  if p_offer is null or p_version is null or p_version<1 then raise exception 'INVALID_INPUT'; end if;
  select offer_row.*,case_row.order_id,case_row.source_receipt_id,case_row.source_run_id,case_row.order_snapshot,case_row.current_offer_id
    into o from ambassadors_local_recovery.offers offer_row join ambassadors_local_recovery.cases case_row on case_row.id=offer_row.case_id and case_row.org_id=offer_row.org_id
    where offer_row.id=p_offer and offer_row.version=p_version and offer_row.status='approved' and case_row.current_offer_id=offer_row.id for share;
  if not found or not ambassadors_local_recovery.offer_eligible(p_offer,p_version) then raise exception 'CONFLICT'; end if;
  select customer_row.id,customer_row.name,customer_row.consented into c from public.customers customer_row where customer_row.id=o.customer_id and customer_row.org_id=o.org_id for share;
  if not found or not c.consented then raise exception 'CONSENT_REQUIRED'; end if;
  select coalesce((select x.message_preference from ambassadors_local_context.profiles x where x.org_id=o.org_id and x.customer_id=o.customer_id),'proactive') into pref;
  select cfg.bot_digest into bot_digest from ambassadors_local_workflow_jobs.config cfg where cfg.id;
  contact:=case when bot_digest ~ '^[a-f0-9]{64}$' and pref='proactive'
    then public.ambassadors_local_telegram_contact_resolve(o.org_id,o.customer_id,bot_digest,'proactive') else null end;
  if contact is not null and (contact->>'purpose' is distinct from 'transactional_and_proactive' or contact->>'status' is distinct from 'active') then contact:=null; end if;
  state:=case when contact is null then 'skipped' else 'queued' end;
  why:=case when contact is null then 'No current proactive Telegram contact was bound when the recovery offer was approved.' else null end;
  checkpoint:=jsonb_build_object('recovery',jsonb_build_object(
    'customerFirstName',coalesce(nullif(split_part(c.name,' ',1),''),'Customer'),
    'originalProductName',coalesce(o.order_snapshot->>'productName','your delayed item'),
    'offerProductId',o.product_snapshot->>'id','offerProductName',coalesce(o.product_snapshot->>'name','your approved match'),
    'priceCents',o.price_cents,'catalogPriceCents',o.catalog_price_cents,'expiresAt',o.expires_at));
  insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,reason_code,reason,
      contact_id,contact_revision,contact_purpose,source_offer_id,source_offer_version,checkpoint_data)
    values(o.org_id,o.customer_id,o.order_id,o.source_receipt_id,o.source_run_id,'shipment_recovery_offer',1,state,case when state='queued' then 'queued' else 'done' end,
      case when state='queued' then null else 'CONTACT_UNBOUND' end,why,(contact->>'id')::uuid,(contact->>'revision')::integer,contact->>'purpose',p_offer,p_version,checkpoint)
    on conflict do nothing returning * into job;
  inserted:=found;
  if not inserted then select * into job from ambassadors_local_workflow_jobs.jobs where org_id=o.org_id and source_offer_id=p_offer and source_offer_version=p_version for update; end if;
  if job.id is null then raise exception 'CONFLICT'; end if;
  if inserted then perform ambassadors_local_workflow_jobs.event(job,case when job.state='queued' then 'queued' else 'skipped' end,coalesce(job.reason,'Approved recovery offer queued for private Telegram delivery.')); end if;
  return job.id;
end $$;
create or replace function ambassadors_local_workflow_jobs.lock_owned(p_id uuid,p_owner uuid,p_fence bigint)
returns ambassadors_local_workflow_jobs.jobs language plpgsql security invoker set search_path=pg_catalog as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;
begin
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_id for update;
  if not found or j.state<>'running' or j.lease_owner is distinct from p_owner or j.fence<>p_fence or j.lease_until<=clock_timestamp() then
    raise exception using message='CONFLICT',detail='WORKFLOW_LEASE_LOST';
  end if;
  return j;
end $$;
create or replace function ambassadors_local_workflow_jobs.enqueue_receipt()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
declare o public.orders%rowtype;r record;j ambassadors_local_workflow_jobs.jobs%rowtype;consent boolean;pref text;code text;why text;contact jsonb;bot_digest text;intent text;
begin
  select * into o from public.orders where id=new.order_id and org_id=new.org_id;
  if not found or o.status<>'simulated_completed' or o.run_id<>new.run_id or new.dto->>'runId' is distinct from new.run_id::text
    or new.dto->>'id' is distinct from new.id::text or new.dto->>'productId' is distinct from o.product_id
    or (new.dto->>'totalCents')::integer is distinct from o.total_cents then
    raise exception 'Invalid completed receipt for workflow enqueue';
  end if;
  insert into ambassadors_local_workflow_jobs.dispatches(source_receipt_id,org_id,customer_id,mode)
    values(new.id,new.org_id,o.customer_id,case when coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then 'durable' else 'legacy' end) on conflict do nothing;
  if not exists(select 1 from ambassadors_local_workflow_jobs.dispatches where source_receipt_id=new.id and mode='durable') then return new; end if;
  -- Operator completion updates agent_runs after this insert; order/receipt bindings are authoritative here.
  select c.consented,coalesce(x.message_preference,'proactive') into consent,pref from public.customers c
    left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.id=o.customer_id and c.org_id=o.org_id;
  select c.bot_digest into bot_digest from ambassadors_local_workflow_jobs.config c where c.id;
  for r in select id,revision,enabled from ambassadors_local_workflows.rules where id in ('purchase_confirmation','personalized_followup') order by id loop
    intent:=case when r.id='personalized_followup' then 'proactive' else 'transactional' end;
    contact:=case when bot_digest ~ '^[a-f0-9]{64}$' then public.ambassadors_local_telegram_contact_resolve(new.org_id,o.customer_id,bot_digest,intent) else null end;
    code:=case when not coalesce(consent,false) then 'CONSENT_WITHDRAWN' when not r.enabled then 'WORKFLOW_DISABLED'
      when pref='none' or (r.id='personalized_followup' and pref<>'proactive') then 'CONTACT_POLICY'
      when contact is null then 'CONTACT_UNBOUND' else null end;
    why:=case code when 'CONSENT_WITHDRAWN' then 'Customer consent was unavailable when the purchase completed.'
      when 'WORKFLOW_DISABLED' then 'This workflow was disabled when the purchase completed.' when 'CONTACT_POLICY' then 'The contact preference excluded this workflow when the purchase completed.'
      when 'CONTACT_UNBOUND' then 'No current Telegram contact was bound when the purchase completed.' else null end;
    insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,reason_code,reason,contact_id,contact_revision,contact_purpose)
      values(new.org_id,o.customer_id,o.id,new.id,new.run_id,r.id,r.revision,case when code is null then 'queued' else 'skipped' end,
        case when code is null then 'queued' else 'done' end,code,why,(contact->>'id')::uuid,(contact->>'revision')::integer,contact->>'purpose') on conflict do nothing returning * into j;
    if found then perform ambassadors_local_workflow_jobs.event(j,case when code is null then 'queued' else 'skipped' end,coalesce(why,'Completed purchase queued this workflow.')); end if;
  end loop;
  return new;
end $$;
drop trigger if exists ambassadors_enqueue_purchase_workflows on public.action_receipts;
create trigger ambassadors_enqueue_purchase_workflows after insert on public.action_receipts for each row execute function ambassadors_local_workflow_jobs.enqueue_receipt();

-- Only exact saved provider outcomes are recoverable. No provider call occurs during reconciliation.
-- Historical model/card binding; current agent/contact policy must not erase accepted effects.
create or replace function ambassadors_local_workflow_jobs.model_proven(j ambassadors_local_workflow_jobs.jobs)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select case when j.workflow_id='personalized_followup' then exists(select 1 from ambassadors_local_reasoning.receipts rr
   where rr.id=(j.checkpoint_data->>'reasoningReceiptId')::uuid and rr.org_id=j.org_id and rr.customer_id=j.customer_id
     and rr.task_id=(j.checkpoint_data->>'taskId')::uuid and rr.task_version=(j.checkpoint_data->>'taskVersion')::integer
     and rr.idempotency_key='job-'||j.id::text||'-reasoning' and rr.status='ready' and rr.result_json is not null
     and jsonb_typeof(rr.result_json->'candidateRationales')='array'
     and jsonb_array_length(coalesce(j.checkpoint_data->'requiredProductIds','[]'::jsonb)) between 1 and 3
     and j.checkpoint_data->'requiredProductIds'=(select jsonb_agg(x.value->>'productId' order by x.n)
       from jsonb_array_elements(rr.result_json->'candidateRationales') with ordinality x(value,n) where x.n<=3)) else false end;
$$;
create or replace function ambassadors_local_workflow_jobs.delivery_proven(j ambassadors_local_workflow_jobs.jobs)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
  select case when j.workflow_id='purchase_confirmation' then exists(
    select 1 from ambassadors_local_workflows.deliveries d where d.org_id=j.org_id and d.customer_id=j.customer_id
      and d.receipt_id=j.source_receipt_id and d.workflow_id=j.workflow_id and d.status='accepted' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose)
  when j.workflow_id='shipment_recovery_offer' then exists(
    select 1 from ambassadors_local_workflow_jobs.recovery_deliveries d where d.org_id=j.org_id and d.customer_id=j.customer_id
      and d.job_id=j.id and d.offer_id=j.source_offer_id and d.offer_version=j.source_offer_version and d.status='accepted' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose)
  when j.workflow_id='shipment_delay_update' then exists(
    select 1 from ambassadors_local_workflow_jobs.delay_deliveries d where d.job_id=j.id and d.org_id=j.org_id and d.customer_id=j.customer_id
      and d.case_id=j.source_case_id and d.report_version=j.source_report_version and d.status='accepted' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose
      and d.bot_digest=j.checkpoint_data->>'delayBotDigest' and d.idempotency_key='job-'||j.id::text||'-shipment-delay')
  when j.workflow_id='personalized_followup' then ambassadors_local_workflow_jobs.model_proven(j) and exists(select 1 from ambassadors_local_telegram.receipts d where d.org_id=j.org_id and d.customer_id=j.customer_id
    and d.task_id=(j.checkpoint_data->>'taskId')::uuid and d.task_version=(j.checkpoint_data->>'taskVersion')::integer
    and d.idempotency_key='job-'||j.id::text||'-telegram' and d.message_id is not null
      and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose
    and d.status in ('sending','accepted','unknown')
    and jsonb_array_length(coalesce(j.checkpoint_data->'requiredProductIds','[]'::jsonb))>0
    and not exists(select 1 from jsonb_array_elements_text(j.checkpoint_data->'requiredProductIds') as required(product_id)
      where not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=d.id and c.org_id=j.org_id
        and c.customer_id=j.customer_id and c.task_id=d.task_id and c.task_version=d.task_version and c.chat_hash=d.chat_hash
        and c.contact_id=d.contact_id and c.contact_revision=d.contact_revision and c.contact_purpose=d.contact_purpose
      and c.product_id=required.product_id and c.status='accepted' and c.message_id is not null))) else false end;
$$;
create or replace function ambassadors_local_workflow_jobs.recovery_delivery_json(d ambassadors_local_workflow_jobs.recovery_deliveries,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',d.id,'jobId',d.job_id,'offerId',d.offer_id,'offerVersion',d.offer_version,
    'contactId',d.contact_id,'contactRevision',d.contact_revision,'contactPurpose',d.contact_purpose,'status',d.status,
    'messageId',d.message_id,'providerStatus',d.provider_status,'errorCode',d.error_code,'createdAt',d.created_at,'updatedAt',d.updated_at,'newlyReserved',p_new);
$$;
create or replace function public.ambassadors_local_recovery_offer_delivery_reserve(
  p_job uuid,p_owner uuid,p_fence bigint,p_offer uuid,p_offer_version integer,p_org text,p_actor text,p_key text,p_fingerprint text,
  p_chat_hash text,p_bot_digest text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.recovery_deliveries%rowtype;contact jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_offer is null
    or p_offer_version is null or p_offer_version<1 or p_key is null or length(p_key) not between 8 and 200 or p_fingerprint is null
    or length(p_fingerprint) not between 8 and 200 or p_chat_hash !~ '^[a-f0-9]{64}$' or p_bot_digest !~ '^[a-f0-9]{64}$'
    or p_contact_id is null or p_contact_revision is null or p_contact_revision<1 or p_contact_purpose is distinct from 'transactional_and_proactive' then
    raise exception 'INVALID_INPUT';
  end if;
  j:=ambassadors_local_workflow_jobs.lock_owned(p_job,p_owner,p_fence);
  if j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_recovery_offer' or j.source_offer_id is distinct from p_offer
    or j.source_offer_version is distinct from p_offer_version then raise exception 'CONFLICT'; end if;
  select * into d from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=j.id for update;
  if found then
    if d.offer_id is distinct from p_offer or d.offer_version is distinct from p_offer_version or d.contact_id is distinct from p_contact_id
      or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
      or d.chat_hash is distinct from p_chat_hash or d.bot_digest is distinct from p_bot_digest
      or d.idempotency_key is distinct from p_key or d.fingerprint is distinct from p_fingerprint then raise exception 'CONFLICT'; end if;
    return ambassadors_local_workflow_jobs.recovery_delivery_json(d,false);
  end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(p_org,p_actor,p_bot_digest,'proactive',p_contact_id,p_contact_revision);
  if contact is null or contact->>'purpose' is distinct from p_contact_purpose or contact->>'status' is distinct from 'active'
    or encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat_hash then raise exception 'CONSENT_REQUIRED'; end if;
  if not ambassadors_local_recovery.offer_eligible(p_offer,p_offer_version) then raise exception 'CONSENT_REQUIRED'; end if;
  insert into ambassadors_local_workflow_jobs.recovery_deliveries(job_id,org_id,customer_id,offer_id,offer_version,contact_id,contact_revision,contact_purpose,
      bot_digest,chat_hash,reservation_owner,reservation_fence,idempotency_key,fingerprint,status)
    values(j.id,p_org,p_actor,p_offer,p_offer_version,p_contact_id,p_contact_revision,p_contact_purpose,p_bot_digest,p_chat_hash,p_owner,p_fence,p_key,p_fingerprint,'sending') returning * into d;
  update ambassadors_local_workflow_jobs.jobs set delivery_started=true,effect_inflight=true,updated_at=clock_timestamp() where id=j.id;
  return ambassadors_local_workflow_jobs.recovery_delivery_json(d,true);
end $$;
create or replace function public.ambassadors_local_recovery_offer_delivery_settle(
  p_job uuid,p_owner uuid,p_fence bigint,p_org text,p_actor text,p_key text,p_fingerprint text,p_offer uuid,p_offer_version integer,
  p_contact_id uuid,p_contact_revision integer,p_contact_purpose text,p_status text,p_message_id text,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.recovery_deliveries%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_offer is null
    or p_offer_version is null or p_key is null or p_fingerprint is null or p_contact_id is null or p_contact_revision is null
    or p_contact_purpose is distinct from 'transactional_and_proactive' or p_status not in ('accepted','failed','unknown')
    or (p_status='accepted' and (p_message_id is null or length(p_message_id)=0)) then raise exception 'INVALID_INPUT'; end if;
  select * into d from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=p_job for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if d.org_id is distinct from p_org or d.customer_id is distinct from p_actor or d.offer_id is distinct from p_offer or d.offer_version is distinct from p_offer_version or d.contact_id is distinct from p_contact_id
    or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
    or d.idempotency_key is distinct from p_key or d.fingerprint is distinct from p_fingerprint
    or d.reservation_owner is distinct from p_owner or d.reservation_fence is distinct from p_fence then raise exception 'CONFLICT'; end if;
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_job for share;
  if not found or j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_recovery_offer' or j.source_offer_id is distinct from p_offer
    or j.source_offer_version is distinct from p_offer_version then raise exception 'CONFLICT'; end if;
  if d.status<>'sending' then return ambassadors_local_workflow_jobs.recovery_delivery_json(d,false); end if;
  update ambassadors_local_workflow_jobs.recovery_deliveries set status=p_status,message_id=coalesce(p_message_id,message_id),
    provider_status=p_status,error_code=p_error_code,updated_at=clock_timestamp() where id=d.id returning * into d;
  return ambassadors_local_workflow_jobs.recovery_delivery_json(d,false);
end $$;
create or replace function ambassadors_local_workflow_jobs.delay_policy(j ambassadors_local_workflow_jobs.jobs,p_bot text default null,p_chat text default null)
returns text language plpgsql security invoker set search_path=pg_catalog,public as $$
declare c public.customers%rowtype;contact jsonb;cfg ambassadors_local_workflow_jobs.config%rowtype;pref text;
begin
  select * into c from public.customers where id=j.customer_id and org_id=j.org_id for share;
  select message_preference into pref from ambassadors_local_context.profiles where org_id=j.org_id and customer_id=j.customer_id for share;
  select * into cfg from ambassadors_local_workflow_jobs.config where id for share;
  perform 1 from ambassadors_local_contacts.contacts where id=j.contact_id for share;
  if not coalesce(cfg.enabled,false) then return 'The durable worker is disabled.';end if;
  if c.id is null or not c.consented then return 'Customer profile consent is unavailable.';end if;
  if coalesce(pref,'proactive')='none' then return 'The customer disabled order updates.';end if;
  if cfg.bot_digest is distinct from j.checkpoint_data->>'delayBotDigest' or (p_bot is not null and cfg.bot_digest is distinct from p_bot) then return 'The Telegram bot configuration changed.';end if;
  contact:=public.ambassadors_local_telegram_contact_resolve(j.org_id,j.customer_id,cfg.bot_digest,'transactional',j.contact_id,j.contact_revision);
  if j.contact_id is null or contact is null or contact->>'purpose' is distinct from j.contact_purpose
    or (p_chat is not null and encode(public.digest(contact->>'chatId','sha256'),'hex') is distinct from p_chat)
    then return 'The Telegram contact changed or is no longer eligible.';end if;
  if ambassadors_local_workflow_jobs.delay_source_valid(j) is not true
    or j.checkpoint_data->'delay'->>'originalProductName' is distinct from (select order_snapshot->>'productName' from ambassadors_local_recovery.cases where id=j.source_case_id)
    then return 'The original shipment-delay report is unavailable.';end if;
  return null;
end $$;
create or replace function ambassadors_local_workflow_jobs.delay_delivery_json(d ambassadors_local_workflow_jobs.delay_deliveries,p_new boolean default false)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',d.id,'jobId',d.job_id,'caseId',d.case_id,'reportVersion',d.report_version,
    'contactId',d.contact_id,'contactRevision',d.contact_revision,'contactPurpose',d.contact_purpose,'status',d.status,
    'messageId',d.message_id,'providerStatus',d.provider_status,'errorCode',d.error_code,'createdAt',d.created_at,'updatedAt',d.updated_at,'newlyReserved',p_new);
$$;
create or replace function public.ambassadors_local_shipment_delay_delivery_reserve(
  p_job uuid,p_owner uuid,p_fence bigint,p_case uuid,p_report_version integer,p_org text,p_actor text,p_key text,p_fingerprint text,
  p_chat_hash text,p_bot_digest text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.delay_deliveries%rowtype;why text;
begin
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_case is null
    or p_report_version is distinct from 1 or p_key is distinct from 'job-'||p_job::text||'-shipment-delay'
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' or p_chat_hash is null or p_chat_hash !~ '^[a-f0-9]{64}$'
    or p_bot_digest is null or p_bot_digest !~ '^[a-f0-9]{64}$' or p_contact_id is null or p_contact_revision is null or p_contact_revision<1
    or p_contact_purpose is null or p_contact_purpose not in ('transactional','transactional_and_proactive') then raise exception 'INVALID_INPUT';end if;
  j:=ambassadors_local_workflow_jobs.lock_owned(p_job,p_owner,p_fence);
  if j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_delay_update' or j.source_case_id is distinct from p_case
    or j.source_report_version is distinct from p_report_version or j.contact_id is distinct from p_contact_id or j.contact_revision is distinct from p_contact_revision
    or j.contact_purpose is distinct from p_contact_purpose then raise exception 'CONFLICT';end if;
  select * into d from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id for update;
  if found then
    if d.case_id is distinct from p_case or d.report_version is distinct from p_report_version or d.org_id<>p_org or d.customer_id<>p_actor
      or d.contact_id is distinct from p_contact_id or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
      or d.bot_digest is distinct from p_bot_digest or d.chat_hash is distinct from p_chat_hash or d.idempotency_key is distinct from p_key
      or d.fingerprint is distinct from p_fingerprint then raise exception 'CONFLICT';end if;
    return ambassadors_local_workflow_jobs.delay_delivery_json(d,false);
  end if;
  why:=ambassadors_local_workflow_jobs.delay_policy(j,p_bot_digest,p_chat_hash);
  if why is not null then raise exception 'CONSENT_REQUIRED';end if;
  insert into ambassadors_local_workflow_jobs.delay_deliveries(job_id,org_id,customer_id,case_id,report_version,contact_id,contact_revision,contact_purpose,
    bot_digest,chat_hash,reservation_owner,reservation_fence,idempotency_key,fingerprint,status)
    values(j.id,p_org,p_actor,p_case,1,p_contact_id,p_contact_revision,p_contact_purpose,p_bot_digest,p_chat_hash,p_owner,p_fence,p_key,p_fingerprint,'sending') returning * into d;
  update ambassadors_local_workflow_jobs.jobs set delivery_started=true,effect_inflight=true,updated_at=clock_timestamp() where id=j.id;
  return ambassadors_local_workflow_jobs.delay_delivery_json(d,true);
end $$;
create or replace function public.ambassadors_local_shipment_delay_delivery_settle(
  p_job uuid,p_owner uuid,p_fence bigint,p_case uuid,p_report_version integer,p_org text,p_actor text,p_key text,p_fingerprint text,
  p_chat_hash text,p_bot_digest text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text,p_status text,p_message_id text,p_error_code text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;d ambassadors_local_workflow_jobs.delay_deliveries%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor is null or p_job is null or p_owner is null or p_fence is null or p_case is null
    or p_report_version is distinct from 1 or p_key is null or p_fingerprint is null or p_chat_hash is null or p_bot_digest is null
    or p_contact_id is null or p_contact_revision is null or p_contact_purpose is null
    or p_status is null or p_status not in ('accepted','failed','unknown')
    or (p_status='accepted' and (p_message_id is null or p_message_id !~ '^[1-9][0-9]{0,19}$'))
    or (p_status<>'accepted' and p_message_id is not null) then raise exception 'INVALID_INPUT';end if;
  -- Preserve reservation evidence after cancellation/lease loss, in the same job->delivery lock order.
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_job for share;
  if not found or j.org_id<>p_org or j.customer_id<>p_actor or j.workflow_id<>'shipment_delay_update' or j.source_case_id is distinct from p_case
    or j.source_report_version is distinct from p_report_version then raise exception 'CONFLICT';end if;
  select * into d from ambassadors_local_workflow_jobs.delay_deliveries where job_id=p_job for update;
  if not found then raise exception 'NOT_FOUND';end if;
  if d.org_id<>p_org or d.customer_id<>p_actor or d.case_id is distinct from p_case or d.report_version is distinct from p_report_version
    or d.contact_id is distinct from p_contact_id or d.contact_revision is distinct from p_contact_revision or d.contact_purpose is distinct from p_contact_purpose
    or d.bot_digest is distinct from p_bot_digest or d.chat_hash is distinct from p_chat_hash or d.idempotency_key is distinct from p_key or d.fingerprint is distinct from p_fingerprint
    or d.reservation_owner is distinct from p_owner or d.reservation_fence is distinct from p_fence then raise exception 'CONFLICT';end if;
  if d.status<>'sending' then
    if d.status is distinct from p_status or d.message_id is distinct from p_message_id or d.error_code is distinct from p_error_code then raise exception 'CONFLICT';end if;
    return ambassadors_local_workflow_jobs.delay_delivery_json(d,false);
  end if;
  update ambassadors_local_workflow_jobs.delay_deliveries set status=p_status,message_id=p_message_id,provider_status=p_status,error_code=p_error_code,
    updated_at=clock_timestamp() where id=d.id returning * into d;
  return ambassadors_local_workflow_jobs.delay_delivery_json(d,false);
end $$;
create or replace function ambassadors_local_workflow_jobs.claim(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;ambiguous boolean;rr ambassadors_local_reasoning.receipts%rowtype;linked uuid;data jsonb;proven boolean;
begin
  if p_owner is null or p_lease_seconds is null or p_lease_seconds not between 30 and 180 or p_lane is null or p_lane not in ('all','transactional','recommendation') then raise exception 'INVALID_INPUT'; end if;
  if not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then return null; end if;
  for j in select * from ambassadors_local_workflow_jobs.jobs where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id in ('personalized_followup','shipment_recovery_offer'))) and state='queued' and (contact_id is null or contact_revision is null or contact_purpose is null) for update skip locked loop
    update ambassadors_local_workflow_jobs.jobs set state='skipped',step='done',reason_code='CONTACT_UNBOUND',reason='This queued workflow has no durable Telegram contact binding.',version=version+1,updated_at=clock_timestamp() where id=j.id returning * into j;
    perform ambassadors_local_workflow_jobs.event(j,'skipped',j.reason);
  end loop;
  for j in select * from ambassadors_local_workflow_jobs.jobs where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id in ('personalized_followup','shipment_recovery_offer'))) and ((state='running' and lease_until<=clock_timestamp())
    or (state='needs_attention' and reason_code='EXPIRED_PROVIDER_STEP')) order by (state='running') desc,recovery_checked_at nulls first,created_at for update skip locked limit 25 loop
    data:=j.checkpoint_data;proven:=ambassadors_local_workflow_jobs.delivery_proven(j);
    if j.state='running' then perform ambassadors_local_workflow_jobs.event(j,'lease_expired','Worker lease expired.'); end if;
    if proven then
      if j.workflow_id='purchase_confirmation' then
        select id into linked from ambassadors_local_workflows.deliveries where org_id=j.org_id and customer_id=j.customer_id and receipt_id=j.source_receipt_id and workflow_id=j.workflow_id and status='accepted';
        data:=data||jsonb_build_object('workflowReceiptId',linked,'deliveryReceiptId',linked);
      elsif j.workflow_id='shipment_recovery_offer' then
        select id into linked from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=j.id and offer_id=j.source_offer_id and offer_version=j.source_offer_version and status='accepted';
        data:=data||jsonb_build_object('deliveryReceiptId',linked);
      elsif j.workflow_id='shipment_delay_update' then
        select id into linked from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id and case_id=j.source_case_id and report_version=j.source_report_version and status='accepted';
        data:=data||jsonb_build_object('deliveryReceiptId',linked);
      elsif j.workflow_id='personalized_followup' then
        select id into linked from ambassadors_local_telegram.receipts where org_id=j.org_id and customer_id=j.customer_id and task_id=(data->>'taskId')::uuid
          and task_version=(data->>'taskVersion')::integer and idempotency_key='job-'||j.id::text||'-telegram';
        data:=data||jsonb_build_object('deliveryReceiptId',linked);
      end if;
    elsif j.workflow_id='personalized_followup' and j.model_started and not j.delivery_started then
      select r.* into rr from ambassadors_local_reasoning.receipts r join public.agent_tasks t on t.id=r.task_id and t.org_id=r.org_id and t.customer_id=r.customer_id
        join public.customer_agents a on a.id=t.customer_agent_id join public.customers c on c.id=r.customer_id and c.org_id=r.org_id
        where r.org_id=j.org_id and r.customer_id=j.customer_id and r.task_id=(data->>'taskId')::uuid and r.task_version=(data->>'taskVersion')::integer
          and r.idempotency_key='job-'||j.id::text||'-reasoning' and r.status='ready' and r.result_json is not null
          and r.fingerprint ~ '^[a-f0-9]{64}$' and t.version=r.task_version and t.brain_revision=r.brain_revision and a.brain_revision=r.brain_revision
          and a.status='active' and c.consented and t.state='input_required' and t.checkpoint_json->>'step'='proposals_ready';
      if found then data:=data||jsonb_build_object('reasoningReceiptId',rr.id,'reasoningReady',true); end if;
    end if;
    ambiguous:=not proven and (j.delivery_started or (j.model_started and not coalesce((data->>'reasoningReady')::boolean,false)));
    if j.state='needs_attention' and ambiguous then
      update ambassadors_local_workflow_jobs.jobs set recovery_checked_at=clock_timestamp() where id=j.id;
      continue;
    end if;
    update ambassadors_local_workflow_jobs.jobs set state=case when proven then 'accepted' when ambiguous then 'needs_attention' else 'queued' end,
      step=case when proven then 'done' else step end,checkpoint_data=data,effect_inflight=ambiguous,recovery_checked_at=clock_timestamp(),
      fence=fence+1,version=version+1,lease_owner=null,lease_until=null,updated_at=clock_timestamp(),
      reason_code=case when proven then 'SAVED_DELIVERY_RECOVERED' when ambiguous then 'EXPIRED_PROVIDER_STEP' else 'LOCAL_STEP_RESUMABLE' end,
      reason=case when proven then 'Saved provider receipts verify every required message.' when ambiguous then 'A provider step may have executed; automatic replay is blocked.' else 'Saved checkpoints can resume without repeating verified provider work.' end
      where id=j.id returning * into j;
    perform ambassadors_local_workflow_jobs.event(j,case when proven then 'accepted' when ambiguous then 'needs_attention' else 'queued' end,j.reason);
  end loop;
  select * into j from ambassadors_local_workflow_jobs.jobs where (p_lane='all' or (p_lane='transactional' and workflow_id in ('purchase_confirmation','shipment_delay_update')) or (p_lane='recommendation' and workflow_id in ('personalized_followup','shipment_recovery_offer'))) and state='queued' order by case workflow_id when 'purchase_confirmation' then 0 else 1 end,created_at,id for update skip locked limit 1;
  if not found then return null; end if;
  update ambassadors_local_workflow_jobs.jobs set state='running',lease_owner=p_owner,lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),
    fence=fence+1,version=version+1,attempt=attempt+1,updated_at=clock_timestamp(),reason_code=null,reason=null where id=j.id returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,'claimed','Worker claimed the next durable checkpoint.');
  return ambassadors_local_workflow_jobs.context(j);
end $$;
create or replace function public.ambassadors_local_workflow_jobs_claim(p_owner uuid,p_lease_seconds integer default 120)
returns jsonb language sql security invoker set search_path=pg_catalog,public as $$
 select ambassadors_local_workflow_jobs.claim(p_owner,p_lease_seconds,'all');
$$;
create or replace function public.ambassadors_local_workflow_jobs_claim_lane(p_owner uuid,p_lease_seconds integer,p_lane text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if p_lane is null or p_lane not in ('transactional','recommendation') then raise exception 'INVALID_INPUT';end if;
 return ambassadors_local_workflow_jobs.claim(p_owner,p_lease_seconds,p_lane);
end $$;
create or replace function public.ambassadors_local_workflow_job_guard(p_id uuid,p_owner uuid,p_fence bigint,p_effect text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;c public.customers%rowtype;r ambassadors_local_workflows.rules%rowtype;pref text;why text;linked uuid;contact jsonb;bot_digest text;intent text;
begin
  j:=ambassadors_local_workflow_jobs.lock_owned(p_id,p_owner,p_fence);
  if p_effect is not null and p_effect not in ('policy','model','delivery') then raise exception 'INVALID_INPUT'; end if;
  if j.workflow_id not in ('purchase_confirmation','personalized_followup','shipment_recovery_offer','shipment_delay_update') then raise exception 'CONFLICT';end if;
  if j.workflow_id='shipment_delay_update' and p_effect is not null then
    if current_setting('transaction_isolation')<>'read committed' then raise exception 'CONFLICT';end if;
    if p_effect='model' then raise exception 'INVALID_INPUT';end if;
    if ambassadors_local_workflow_jobs.delivery_proven(j) then
      select id into linked from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id and status='accepted';
      update ambassadors_local_workflow_jobs.jobs set state='accepted',step='done',effect_inflight=false,version=version+1,fence=fence+1,
        checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked),lease_owner=null,lease_until=null,
        reason_code='SAVED_DELIVERY_RECOVERED',reason='Saved provider evidence verifies the shipment-delay update.',updated_at=clock_timestamp() where id=j.id returning * into j;
      perform ambassadors_local_workflow_jobs.event(j,'accepted',j.reason);return ambassadors_local_workflow_jobs.context(j);
    end if;
    if exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id
      and not(status='sending' and reservation_owner=p_owner and reservation_fence=p_fence)) then
      update ambassadors_local_workflow_jobs.jobs set state='needs_attention',effect_inflight=true,version=version+1,fence=fence+1,lease_owner=null,lease_until=null,
        reason_code='EXPIRED_PROVIDER_STEP',reason='An existing delivery reservation cannot be automatically resent.',updated_at=clock_timestamp() where id=j.id returning * into j;
      perform ambassadors_local_workflow_jobs.event(j,'needs_attention',j.reason);return ambassadors_local_workflow_jobs.context(j);
    end if;
  end if;
  if p_effect is not null then
    select * into c from public.customers where id=j.customer_id and org_id=j.org_id for share;
    select message_preference into pref from ambassadors_local_context.profiles where org_id=j.org_id and customer_id=j.customer_id for share;
    select cfg.bot_digest into bot_digest from ambassadors_local_workflow_jobs.config cfg where cfg.id;
    intent:=case when j.workflow_id in ('personalized_followup','shipment_recovery_offer') then 'proactive' else 'transactional' end;
    contact:=case when bot_digest ~ '^[a-f0-9]{64}$' and j.contact_id is not null then public.ambassadors_local_telegram_contact_resolve(j.org_id,j.customer_id,bot_digest,intent,j.contact_id,j.contact_revision) else null end;
    pref:=coalesce(pref,'proactive');
    if j.workflow_id='shipment_delay_update' then
      why:=ambassadors_local_workflow_jobs.delay_policy(j);
    elsif j.workflow_id='shipment_recovery_offer' then
      why:=case when not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then 'The durable worker is disabled.'
        when c.id is null or not c.consented then 'Customer profile consent is unavailable.'
        when pref='none' or pref<>'proactive' then 'The customer has disabled proactive messages.'
        when j.contact_id is null or j.contact_revision is null then 'The recovery offer has no durable Telegram contact binding.'
        when contact is null or contact->>'purpose' is distinct from 'transactional_and_proactive' then 'The Telegram contact changed or is no longer eligible.'
        when not exists(select 1 from ambassadors_local_recovery.offers o join ambassadors_local_recovery.cases k on k.id=o.case_id and k.org_id=o.org_id
          where o.id=j.source_offer_id and o.version=j.source_offer_version and o.status='approved' and k.current_offer_id=o.id and o.expires_at>clock_timestamp()
            and ambassadors_local_recovery.offer_eligible(o.id,o.version)) then 'The approved recovery offer changed, expired, or is no longer eligible.' else null end;
    else
      select * into r from ambassadors_local_workflows.rules where id=j.workflow_id for share;
      why:=case when not coalesce((select enabled from ambassadors_local_workflow_jobs.config where id),false) then 'The durable worker is disabled.'
        when c.id is null or not c.consented then 'Customer profile consent is unavailable.' when r.id is null or not r.enabled then 'The workflow is disabled.'
        when pref='none' or (j.workflow_id='personalized_followup' and pref<>'proactive') then 'The customer permits transactional messages only.'
        when j.contact_id is null or j.contact_revision is null then 'The workflow has no durable Telegram contact binding.'
        when contact is null or contact->>'purpose' is distinct from j.contact_purpose then 'The Telegram contact changed or is no longer eligible.'
        when not exists(select 1 from public.action_receipts a join public.orders o on o.id=a.order_id and o.org_id=a.org_id
          where a.id=j.source_receipt_id and a.org_id=j.org_id and o.id=j.order_id and o.customer_id=j.customer_id and o.status='simulated_completed') then 'The source purchase is unavailable.' else null end;
    end if;
    if why is not null then
      update ambassadors_local_workflow_jobs.jobs set state='skipped',reason_code=case when j.workflow_id='shipment_recovery_offer'
        and why not in ('The durable worker is disabled.','Customer profile consent is unavailable.') then 'RECOVERY_OFFER_STALE' else 'POLICY_BLOCKED' end,reason=why,version=version+1,
        fence=fence+1,lease_owner=null,lease_until=null,updated_at=clock_timestamp() where id=j.id returning * into j;
      perform ambassadors_local_workflow_jobs.event(j,'skipped',why);
      return ambassadors_local_workflow_jobs.context(j);
    end if;
    update ambassadors_local_workflow_jobs.jobs set effect_inflight=effect_inflight or p_effect in ('model','delivery'),model_started=model_started or p_effect='model',delivery_started=delivery_started or p_effect='delivery',
      rule_revision=case when j.workflow_id in ('shipment_recovery_offer','shipment_delay_update') then 1 else r.revision end,lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp() where id=j.id returning * into j;
    if p_effect='delivery' then
      if j.workflow_id='purchase_confirmation' then
        select id into linked from ambassadors_local_workflows.deliveries where org_id=j.org_id and customer_id=j.customer_id and receipt_id=j.source_receipt_id and workflow_id=j.workflow_id;
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('workflowReceiptId',linked,'deliveryReceiptId',linked) where id=j.id returning * into j; end if;
      elsif j.workflow_id='shipment_recovery_offer' then
        select id into linked from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=j.id and offer_id=j.source_offer_id and offer_version=j.source_offer_version;
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked) where id=j.id returning * into j; end if;
      elsif j.workflow_id='shipment_delay_update' then
        select id into linked from ambassadors_local_workflow_jobs.delay_deliveries where job_id=j.id and case_id=j.source_case_id and report_version=j.source_report_version;
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked) where id=j.id returning * into j;end if;
      elsif j.workflow_id='personalized_followup' then
        select id into linked from ambassadors_local_telegram.receipts where org_id=j.org_id and customer_id=j.customer_id and task_id=(j.checkpoint_data->>'taskId')::uuid and idempotency_key='job-'||j.id::text||'-telegram';
        if found then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=checkpoint_data||jsonb_build_object('deliveryReceiptId',linked) where id=j.id returning * into j; end if;
      end if;
    end if;
  else
    update ambassadors_local_workflow_jobs.jobs set lease_until=clock_timestamp()+interval '120 seconds' where id=j.id returning * into j;
  end if;
  return ambassadors_local_workflow_jobs.context(j);
end $$;

create or replace function public.ambassadors_local_workflow_job_checkpoint(p_id uuid,p_owner uuid,p_fence bigint,p_step text,p_data jsonb default '{}'::jsonb,p_state text default null,p_reason_code text default null,p_reason text default null)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;data jsonb;k text;terminal text;
begin
  j:=ambassadors_local_workflow_jobs.lock_owned(p_id,p_owner,p_fence);
  if p_step not in ('preparing','reasoning','delivery','done') or coalesce(length(p_reason),0)>240 or coalesce(length(p_reason_code),0)>80
    or p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>4096 then raise exception 'INVALID_INPUT'; end if;
  for k in select jsonb_object_keys(p_data) loop
    if k not in ('taskId','taskVersion','reasoningReceiptId','reasoningReady','deliveryReceiptId','requiredCardCount','requiredProductIds','workflowReceiptId') then raise exception 'INVALID_INPUT'; end if;
  end loop;
  if j.workflow_id='shipment_delay_update' and (p_step='reasoning' or exists(select 1 from jsonb_object_keys(p_data) k where k<>'deliveryReceiptId')) then raise exception 'INVALID_INPUT';end if;
  data:=j.checkpoint_data||p_data;terminal:=p_state;
  if coalesce((data->>'reasoningReady')::boolean,false) and not exists(select 1 from ambassadors_local_reasoning.receipts rr
    where rr.id=(data->>'reasoningReceiptId')::uuid and rr.task_id=(data->>'taskId')::uuid and rr.task_version=(data->>'taskVersion')::integer and rr.customer_id=j.customer_id and rr.org_id=j.org_id and rr.idempotency_key='job-'||j.id::text||'-reasoning' and rr.status='ready') then raise exception 'CONFLICT'; end if;
  if data ? 'requiredProductIds' then
    if jsonb_typeof(data->'requiredProductIds') is distinct from 'array' then raise exception 'INVALID_INPUT';end if;
    j.checkpoint_data:=data;
    if j.workflow_id='personalized_followup' and not ambassadors_local_workflow_jobs.model_proven(j) then raise exception 'CONFLICT';end if;
  end if;
  if terminal='accepted' then
    j.checkpoint_data:=data;
    if not ambassadors_local_workflow_jobs.delivery_proven(j) then raise exception 'CONFLICT'; end if;
  end if;
  if terminal is not null and terminal not in ('accepted','skipped','failed','needs_attention') then raise exception 'INVALID_INPUT'; end if;
  if terminal='failed' and (j.effect_inflight or j.delivery_started or (j.model_started and not coalesce((data->>'reasoningReady')::boolean,false))) then terminal:='needs_attention'; end if;
  update ambassadors_local_workflow_jobs.jobs set checkpoint_data=data,step=p_step,state=coalesce(terminal,state),version=version+1,
    effect_inflight=case when terminal is not null or coalesce((data->>'reasoningReady')::boolean,false) then false else effect_inflight end,
    reason_code=p_reason_code,reason=p_reason,lease_owner=case when terminal is null then lease_owner else null end,
    lease_until=case when terminal is null then clock_timestamp()+interval '120 seconds' else null end,updated_at=clock_timestamp() where id=j.id returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,coalesce(terminal,'checkpoint'),coalesce(p_reason,case when terminal is null then 'A durable checkpoint was saved.' else 'The workflow reached a verified outcome.' end));
  return ambassadors_local_workflow_jobs.context(j);
end $$;

create or replace function public.ambassadors_local_workflow_jobs_list(p_org text,p_actor text,p_customer text default null,p_order uuid default null,p_state text default null,p_limit integer default 50)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and (p_customer is null or p_actor<>p_customer)) then raise exception 'UNAUTHORIZED'; end if;
  if p_limit not between 1 and 100 then raise exception 'INVALID_INPUT'; end if;
  return jsonb_build_object('jobs',coalesce((select jsonb_agg(ambassadors_local_workflow_jobs.dto(j) order by j.created_at desc,j.id) from (
    select * from ambassadors_local_workflow_jobs.jobs where org_id=p_org and (p_customer is null or customer_id=p_customer) and (p_order is null or order_id=p_order)
      and (p_state is null or state=p_state) order by created_at desc,id limit p_limit) j),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_workflow_job_detail(p_org text,p_actor text,p_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;
begin
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_id and org_id=p_org;
  if not found or p_org is distinct from 'northline' or p_actor is null or (p_actor not in ('operator_demo','manager_demo') and p_actor is distinct from j.customer_id) then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object('job',ambassadors_local_workflow_jobs.dto(j),'events',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'type',e.type,'step',e.step,'timestamp',e.created_at,'summary',e.summary) order by e.created_at,e.id)
    from ambassadors_local_workflow_jobs.events e where job_id=j.id),'[]'::jsonb));
end $$;
create or replace function public.ambassadors_local_workflow_job_control(p_org text,p_actor text,p_id uuid,p_action text,p_expected_version integer,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;request jsonb;replay jsonb;result jsonb;safe boolean;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_action not in ('retry','cancel') or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  request:=jsonb_build_object('jobId',p_id,'action',p_action,'expectedVersion',p_expected_version);
  replay:=public.ambassadors_mutation_replay(p_org,'workflow_job_control',p_key,request);
  if replay is not null then return replay; end if;
  select * into j from ambassadors_local_workflow_jobs.jobs where id=p_id and org_id=p_org for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if j.version<>p_expected_version then raise exception 'CONFLICT'; end if;
  safe:=j.state='failed' and not j.effect_inflight and not j.delivery_started and (not j.model_started or coalesce((j.checkpoint_data->>'reasoningReady')::boolean,false));
  if p_action='retry' and not safe then raise exception using message='APPROVAL_REQUIRED',detail='This provider outcome cannot be safely retried.'; end if;
  if p_action='cancel' and j.state not in ('queued','running','failed','needs_attention') then raise exception 'CONFLICT'; end if;
  update ambassadors_local_workflow_jobs.jobs set state=case when p_action='retry' then 'queued' else 'cancelled' end,version=version+1,fence=fence+1,
    lease_owner=null,lease_until=null,reason_code=case when p_action='retry' then null when delivery_started or effect_inflight then 'CANCELLED_AFTER_EFFECT_START' else 'MANAGER_CANCELLED' end,
    reason=case when p_action='retry' then null when delivery_started or effect_inflight then 'Future effects are stopped; an earlier provider call may already have executed.' else 'Manager cancelled future execution.' end,
    updated_at=clock_timestamp() where id=j.id returning * into j;
  perform ambassadors_local_workflow_jobs.event(j,case when p_action='retry' then 'retried' else 'cancelled' end,coalesce(j.reason,'Manager retried a server-proven safe local step.'));
  result:=public.ambassadors_local_workflow_job_detail(p_org,p_actor,p_id);
  perform public.ambassadors_save_mutation(p_org,'workflow_job_control',p_key,request,result);
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_job_dispatch(p_org text,p_actor text,p_receipt uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare customer text;choice text;enabled boolean;existing jsonb;
begin
  select o.customer_id into customer from public.action_receipts a join public.orders o on o.id=a.order_id and o.org_id=a.org_id
    where a.id=p_receipt and a.org_id=p_org and o.status='simulated_completed';
  if not found or p_org is distinct from 'northline' or p_actor is distinct from customer then raise exception 'NOT_FOUND'; end if;
  select c.enabled into enabled from ambassadors_local_workflow_jobs.config c where id;
  select coalesce(jsonb_agg(ambassadors_local_workflow_jobs.dto(j) order by j.workflow_id),'[]'::jsonb) into existing
    from ambassadors_local_workflow_jobs.jobs j where j.org_id=p_org and j.customer_id=customer and j.source_receipt_id=p_receipt and j.workflow_id in ('purchase_confirmation','personalized_followup');
  -- Pre-install receipts are not backfilled. An enabled installation records the gap for review.
  insert into ambassadors_local_workflow_jobs.dispatches(source_receipt_id,org_id,customer_id,mode)
    values(p_receipt,p_org,customer,case when jsonb_array_length(existing)>0 then 'durable' when enabled then 'blocked' else 'legacy' end) on conflict do nothing;
  select mode into choice from ambassadors_local_workflow_jobs.dispatches where source_receipt_id=p_receipt;
  return jsonb_build_object('mode',case when jsonb_array_length(existing)>0 then 'durable' else choice end,'enabled',coalesce(enabled,false),'jobs',existing);
end $$;
revoke all on all functions in schema ambassadors_local_workflow_jobs from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_workflow_jobs to service_role;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and
      (proname like 'ambassadors_local_shipment_delay_delivery_%' or proname like 'ambassadors_local_workflow_job_%' or proname like 'ambassadors_local_workflow_jobs_%' or proname like 'ambassadors_local_recovery_offer_%') loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
