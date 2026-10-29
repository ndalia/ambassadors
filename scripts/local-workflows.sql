begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Workflow storage requires the isolated local demo database'; end if;
end $$;
create schema if not exists ambassadors_local_workflows;
revoke all on schema ambassadors_local_workflows from public,anon,authenticated;
grant usage on schema ambassadors_local_workflows to service_role;
create table if not exists ambassadors_local_workflows.rules (
  id text primary key check(id in ('purchase_confirmation','personalized_followup')),
  name text not null,description text not null,contact_policy text not null,
  enabled boolean not null default true,revision integer not null default 1,updated_at timestamptz not null default clock_timestamp()
);
insert into ambassadors_local_workflows.rules(id,name,description,contact_policy) values
  ('purchase_confirmation','Purchase confirmation','Send an order receipt after a completed purchase.','transactional_or_proactive'),
  ('personalized_followup','Personalized follow-up','Prepare model-backed recommendations after a completed purchase.','proactive_only')
on conflict(id) do nothing;
update ambassadors_local_workflows.rules set description='Send an order receipt after a completed purchase.' where id='purchase_confirmation';
create table if not exists ambassadors_local_workflows.deliveries (
  id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null,workflow_id text not null references ambassadors_local_workflows.rules(id),
  receipt_id uuid not null,order_id uuid not null,chat_hash text not null,
  status text not null check(status in ('sending','accepted','failed','unknown','skipped')),reason text,
  result_json jsonb,message_id text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
  unique(org_id,workflow_id,receipt_id)
);
alter table ambassadors_local_workflows.deliveries add column if not exists contact_id uuid;
alter table ambassadors_local_workflows.deliveries add column if not exists contact_revision integer;
alter table ambassadors_local_workflows.deliveries add column if not exists contact_purpose text check(contact_purpose in ('transactional','transactional_and_proactive'));
alter table ambassadors_local_workflows.deliveries add column if not exists bot_digest text;
-- Historical provider evidence is immutable; old pending work has no authority to choose a new destination.
update ambassadors_local_workflows.deliveries set status='skipped',reason='This pending delivery has no durable Telegram contact binding.',updated_at=clock_timestamp()
  where status='sending' and (contact_id is null or contact_revision is null or contact_purpose is null or bot_digest is null);
create table if not exists ambassadors_local_workflows.manual_runs (
  id uuid primary key default gen_random_uuid(),org_id text not null,actor_id text not null,customer_id text not null,idempotency_key text not null,
  status text not null check(status in ('running','accepted','failed','unknown','skipped')),task_id uuid,receipt_id uuid,reason text,
  created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),unique(org_id,actor_id,idempotency_key)
);
do $$ declare t text; begin
  foreach t in array array['rules','deliveries','manual_runs'] loop
    execute format('alter table ambassadors_local_workflows.%I enable row level security',t);
    execute format('revoke all on ambassadors_local_workflows.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update on ambassadors_local_workflows.%I to service_role',t);
    if not exists(select 1 from pg_policies where schemaname='ambassadors_local_workflows' and tablename=t and policyname='service_only') then
      execute format('create policy service_only on ambassadors_local_workflows.%I for all to service_role using(true) with check(true)',t);
    end if;
  end loop;
end $$;
create or replace function public.ambassadors_local_workflow_promotion_reserve(p_org text,p_actor text,p_customer text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.manual_runs%rowtype;pref text;consent boolean;is_new boolean:=false;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT'; end if;
  select consented into consent from public.customers where org_id=p_org and id=p_customer for share;
  if not found or not consent then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('manual-promotion:'||p_org||':'||p_actor||':'||p_key,0));
  select * into r from ambassadors_local_workflows.manual_runs where org_id=p_org and actor_id=p_actor and idempotency_key=p_key for update;
  if found then
    if r.customer_id<>p_customer then raise exception 'CONFLICT'; end if;
  else
    select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive') into pref;
    insert into ambassadors_local_workflows.manual_runs(org_id,actor_id,customer_id,idempotency_key,status,reason)
      values(p_org,p_actor,p_customer,p_key,case when pref='proactive' then 'running' else 'skipped' end,
        case when pref='proactive' then null else 'The customer does not permit proactive recommendations.' end) returning * into r;
    is_new:=true;
    perform public.ambassadors_emit_event(p_org,null,'promotion_workflow_'||r.status,case when p_actor='operator_demo' then 'operator' else 'manager' end,'ok','workflow.promotion_recommendations',null,null,
      'Staff explicitly triggered a customer-scoped promotion workflow.',jsonb_build_object('workflowId','promotion_recommendations','workflowRunId',r.id,'customerId',p_customer,'status',r.status));
  end if;
  return jsonb_strip_nulls(jsonb_build_object('id',r.id,'status',r.status,'newlyReserved',is_new,'taskId',r.task_id,'receiptId',r.receipt_id,'reason',r.reason));
end $$;
create or replace function public.ambassadors_local_workflow_promotion_settle(p_org text,p_actor text,p_id uuid,p_status text,p_task uuid,p_receipt uuid,p_reason text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.manual_runs%rowtype;
begin
  if p_org is distinct from 'northline' or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED'; end if;
  if p_status not in ('accepted','failed','unknown','skipped') then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_workflows.manual_runs where id=p_id and org_id=p_org and actor_id=p_actor for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status<>'running' then return; end if;
  update ambassadors_local_workflows.manual_runs set status=p_status,task_id=p_task,receipt_id=p_receipt,reason=p_reason,updated_at=clock_timestamp() where id=r.id;
  perform public.ambassadors_emit_event(p_org,null,'promotion_workflow_'||p_status,case when p_actor='operator_demo' then 'operator' else 'manager' end,p_status,'workflow.promotion_recommendations',null,null,
    'The staff-triggered promotion has a persisted outcome.',jsonb_build_object('workflowId','promotion_recommendations','workflowRunId',r.id,'customerId',r.customer_id,'taskId',p_task,'status',p_status));
end $$;
create or replace function ambassadors_local_workflows.rule_json(r ambassadors_local_workflows.rules)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('id',r.id,'name',r.name,'description',r.description,'trigger','purchase_completed','enabled',r.enabled,
    'revision',r.revision,'contactPolicy',r.contact_policy,'updatedAt',r.updated_at);
$$;
revoke all on function ambassadors_local_workflows.rule_json(ambassadors_local_workflows.rules) from public;
grant execute on function ambassadors_local_workflows.rule_json(ambassadors_local_workflows.rules) to service_role;
create or replace function public.ambassadors_local_workflow_list(p_org text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  return (select jsonb_agg(ambassadors_local_workflows.rule_json(r) order by r.id) from ambassadors_local_workflows.rules r);
end $$;
create or replace function public.ambassadors_local_workflow_update(p_org text,p_actor text,p_id text,p_expected_revision integer,p_enabled boolean,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.rules%rowtype;request jsonb;replay jsonb;result jsonb;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED'; end if;
  if p_key is null or length(p_key) not between 8 and 160 or p_enabled is null or p_expected_revision is null then raise exception 'INVALID_INPUT'; end if;
  request:=jsonb_build_object('id',p_id,'expectedRevision',p_expected_revision,'enabled',p_enabled);
  replay:=public.ambassadors_mutation_replay(p_org,'workflow_update',p_key,request);
  if replay is not null then return replay; end if;
  select * into r from ambassadors_local_workflows.rules where id=p_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.revision<>p_expected_revision then raise exception 'CONFLICT'; end if;
  update ambassadors_local_workflows.rules set enabled=p_enabled,revision=revision+1,updated_at=clock_timestamp() where id=p_id returning * into r;
  result:=ambassadors_local_workflows.rule_json(r);
  perform public.ambassadors_save_mutation(p_org,'workflow_update',p_key,request,result);
  perform public.ambassadors_emit_event(p_org,null,'workflow_updated','manager','ok','workflow.update',null,null,
    'A manager explicitly changed an event workflow.',jsonb_build_object('workflowId',p_id,'enabled',p_enabled,'revision',r.revision));
  return result;
end $$;
create or replace function public.ambassadors_local_workflow_signals(p_org text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  with anchor as (select statement_timestamp() as as_of,statement_timestamp()-interval '24 hours' as window_start),
    accepted as (select * from ambassadors_local_outcomes.accepted_workflows(p_org)),
    failed as (select * from ambassadors_local_outcomes.failed_workflows(p_org))
  select jsonb_build_object('periodHours',24,
    'completedPurchases',(select count(distinct o.id) from public.orders o join public.action_receipts r on r.order_id=o.id and r.org_id=o.org_id where o.org_id=p_org and o.status='simulated_completed' and r.created_at between a.window_start and a.as_of),
    'proactiveCustomers',(select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.consented and coalesce(x.message_preference,'proactive')='proactive'),
    'transactionalCustomers',(select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.consented and x.message_preference='transactional'),
    'optedOutCustomers',(select count(*) from public.customers c left join ambassadors_local_context.profiles x on x.customer_id=c.id and x.org_id=c.org_id where c.org_id=p_org and c.consented and x.message_preference='none'),
    'confirmationsAccepted',(select count(*) from accepted where workflow_id='purchase_confirmation' and accepted_at between a.window_start and a.as_of),
    'followupsAccepted',(select count(*) from accepted where workflow_id='personalized_followup' and accepted_at between a.window_start and a.as_of),
    'failedDeliveries',(select count(*) from failed where failed_at between a.window_start and a.as_of)) into v_result from anchor a;
  return v_result;
end $$;
drop function if exists public.ambassadors_local_workflow_reserve(text,text,text,uuid,text);
create or replace function public.ambassadors_local_workflow_reserve(p_org text,p_customer text,p_workflow text,p_receipt uuid,p_chat_hash text,p_contact_id uuid,p_contact_revision integer,p_contact_purpose text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.deliveries%rowtype;rule ambassadors_local_workflows.rules%rowtype;contact_row ambassadors_local_contacts.contacts%rowtype;o record;pref text;why text;is_new boolean:=false;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  if p_contact_purpose is not null and p_contact_purpose not in ('transactional','transactional_and_proactive') then raise exception 'INVALID_INPUT'; end if;
  select ord.id,ord.product_id,ord.quantity,ord.total_cents,c.name,c.consented,p.name as product_name into o
    from public.action_receipts a join public.orders ord on ord.id=a.order_id and ord.org_id=a.org_id
    join public.customers c on c.id=ord.customer_id and c.org_id=ord.org_id
    join public.products p on p.id=ord.product_id and p.org_id=ord.org_id
    where a.id=p_receipt and a.org_id=p_org and ord.customer_id=p_customer and ord.status='simulated_completed' for share of ord,c;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtextextended('workflow:'||p_workflow||':'||p_receipt::text,0));
  select * into r from ambassadors_local_workflows.deliveries where org_id=p_org and workflow_id=p_workflow and receipt_id=p_receipt for update;
  if found then
    if r.customer_id<>p_customer then raise exception 'CONFLICT'; end if;
    if r.status='sending' and (r.contact_id is distinct from p_contact_id or r.contact_revision is distinct from p_contact_revision
      or r.contact_purpose is distinct from p_contact_purpose or r.chat_hash is distinct from p_chat_hash) then
      raise exception 'CONFLICT';
    end if;
  else
    select * into rule from ambassadors_local_workflows.rules where id=p_workflow for share;
    if not found then raise exception 'NOT_FOUND'; end if;
    select coalesce((select message_preference from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer),'proactive') into pref;
    select * into contact_row from ambassadors_local_contacts.contacts where id=p_contact_id and org_id=p_org and customer_id=p_customer for share;
    why:=case when not o.consented then 'Profile consent is withdrawn.' when not rule.enabled then 'The workflow is disabled.'
      when pref='none' then 'The customer has disabled messages.' when p_workflow='personalized_followup' and pref<>'proactive' then 'The customer permits transactional messages only.'
      when contact_row.id is null or contact_row.status<>'active' or contact_row.revision is distinct from p_contact_revision or contact_row.purpose is distinct from p_contact_purpose
        or encode(public.digest(contact_row.chat_id,'sha256'),'hex') is distinct from p_chat_hash then 'The Telegram contact changed or is not configured.'
      when p_workflow='personalized_followup' and contact_row.purpose<>'transactional_and_proactive' then 'The Telegram contact permits transactional messages only.' else null end;
    insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,reason,contact_id,contact_revision,contact_purpose,bot_digest)
      values(p_org,p_customer,p_workflow,p_receipt,o.id,coalesce(p_chat_hash,''),case when why is null then 'sending' else 'skipped' end,why,p_contact_id,p_contact_revision,p_contact_purpose,contact_row.bot_digest) returning * into r;
    is_new:=true;
    perform public.ambassadors_emit_event(p_org,null,'workflow_'||case when why is null then 'triggered' else 'skipped' end,'brand_agent','ok','workflow.'||p_workflow,null,null,
      'A persisted purchase triggered an event-workflow decision.',jsonb_build_object('workflowId',p_workflow,'workflowReceiptId',r.id,'orderId',o.id,'status',r.status));
  end if;
  return jsonb_strip_nulls(jsonb_build_object('id',r.id,'workflowId',r.workflow_id,'orderId',r.order_id,'status',r.status,'reason',r.reason,'result',r.result_json,
    'newlyReserved',is_new,'customerName',o.name,'productName',o.product_name,'productId',o.product_id,'quantity',o.quantity,'totalCents',o.total_cents,
    'contactId',r.contact_id,'contactRevision',r.contact_revision,'contactPurpose',r.contact_purpose,'chatHash',r.chat_hash));
end $$;
create or replace function public.ambassadors_local_workflow_settle(p_org text,p_customer text,p_id uuid,p_status text,p_result jsonb,p_message_id text,p_reason text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.deliveries%rowtype;
begin
  if p_org is distinct from 'northline' or p_status not in ('accepted','failed','unknown','skipped') or coalesce(length(p_reason),0)>400 then raise exception 'INVALID_INPUT'; end if;
  select * into r from ambassadors_local_workflows.deliveries where id=p_id and org_id=p_org and customer_id=p_customer for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status<>'sending' then return; end if;
  update ambassadors_local_workflows.deliveries set status=p_status,result_json=p_result,message_id=p_message_id,reason=p_reason,updated_at=clock_timestamp() where id=r.id;
  perform public.ambassadors_emit_event(p_org,null,'workflow_'||p_status,'brand_agent',case when p_status='accepted' then 'ok' else p_status end,'workflow.'||r.workflow_id,null,null,
    'An event workflow has a persisted outcome.',jsonb_build_object('workflowId',r.workflow_id,'workflowReceiptId',r.id,'orderId',r.order_id,'status',p_status));
end $$;
create or replace function public.ambassadors_local_workflow_authorize(p_org text,p_customer text,p_id uuid)
returns boolean language plpgsql security invoker set search_path=pg_catalog,public as $$
declare r ambassadors_local_workflows.deliveries%rowtype;rule ambassadors_local_workflows.rules%rowtype;contact_row ambassadors_local_contacts.contacts%rowtype;consent boolean;pref text;why text;
begin
  if p_org is distinct from 'northline' then raise exception 'UNAUTHORIZED'; end if;
  select * into r from ambassadors_local_workflows.deliveries where id=p_id and org_id=p_org and customer_id=p_customer for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status<>'sending' then return false; end if;
  select * into rule from ambassadors_local_workflows.rules where id=r.workflow_id for share;
  select consented into consent from public.customers where org_id=p_org and id=p_customer for share;
  select message_preference into pref from ambassadors_local_context.profiles where org_id=p_org and customer_id=p_customer for share;
  pref:=coalesce(pref,'proactive');
  select * into contact_row from ambassadors_local_contacts.contacts where id=r.contact_id and org_id=p_org and customer_id=p_customer for share;
  why:=case when not coalesce(consent,false) then 'Profile consent is withdrawn.' when not rule.enabled then 'The workflow is disabled.'
    when pref='none' then 'The customer has disabled messages.' when r.workflow_id='personalized_followup' and pref<>'proactive' then 'The customer permits transactional messages only.'
    when contact_row.id is null or contact_row.status<>'active' or contact_row.revision is distinct from r.contact_revision or contact_row.purpose is distinct from r.contact_purpose
      or contact_row.bot_digest is distinct from r.bot_digest or encode(public.digest(contact_row.chat_id,'sha256'),'hex') is distinct from r.chat_hash then 'The Telegram contact changed or is no longer active.'
    when r.workflow_id='personalized_followup' and contact_row.purpose<>'transactional_and_proactive' then 'The Telegram contact permits transactional messages only.' else null end;
  if why is not null then
    update ambassadors_local_workflows.deliveries set status='skipped',reason=why,updated_at=clock_timestamp() where id=r.id;
    perform public.ambassadors_emit_event(p_org,null,'workflow_skipped','brand_agent','skipped','workflow.'||r.workflow_id,null,null,
      'A current workflow or contact policy prevented delivery.',jsonb_build_object('workflowId',r.workflow_id,'workflowReceiptId',r.id,'orderId',r.order_id,'status','skipped'));
    return false;
  end if;
  return true;
end $$;
do $$ declare f record; begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace and proname like 'ambassadors_local_workflow_%' loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
