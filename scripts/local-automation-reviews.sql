-- Human investigation records only. No worker state or provider evidence is changed.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Automation reviews require the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_automation_reviews;
revoke all on schema ambassadors_local_automation_reviews from public,anon,authenticated;
grant usage on schema ambassadors_local_automation_reviews to service_role;
create table if not exists ambassadors_local_automation_reviews.reviews(
 id uuid primary key default gen_random_uuid(),org_id text not null,customer_id text not null references public.customers(id) on delete cascade,
 source_kind text not null,source_version integer not null check(source_version>0),
 review_phase text not null check(review_phase in ('preparing','reasoning','delivery')),
 purchase_workflow_id uuid references ambassadors_local_workflow_jobs.jobs(id) on delete cascade,
 telegram_refresh_id uuid references ambassadors_local_telegram_feedback.refreshes(id) on delete cascade,
 merchant_notification_id uuid references ambassadors_local_merchant.notifications(id) on delete cascade,
 version integer not null default 1 check(version=1),actor_id text not null check(actor_id='manager_demo'),
 notes text not null check(length(trim(notes)) between 10 and 2000),created_at timestamptz not null default clock_timestamp(),
 check(num_nonnulls(purchase_workflow_id,telegram_refresh_id,merchant_notification_id)=1),
 check((source_kind='purchase_workflow' and purchase_workflow_id is not null) or (source_kind='telegram_refresh' and telegram_refresh_id is not null) or (source_kind='merchant_notification' and merchant_notification_id is not null))
);
-- Add the fourth closed source family without rewriting historical investigations.
alter table ambassadors_local_automation_reviews.reviews add column if not exists manual_experience_id uuid references ambassadors_local_customer_experiences.commands(id) on delete cascade;
alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_check;
alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_check1;
alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_source_identity_check;
alter table ambassadors_local_automation_reviews.reviews add constraint reviews_source_identity_check check(
 num_nonnulls(purchase_workflow_id,telegram_refresh_id,merchant_notification_id,manual_experience_id)=1 and
 ((source_kind='purchase_workflow' and purchase_workflow_id is not null) or (source_kind='telegram_refresh' and telegram_refresh_id is not null)
 or (source_kind='merchant_notification' and merchant_notification_id is not null) or (source_kind='manual_experience' and manual_experience_id is not null)));
-- The initial local installer had one review per source. No live review existed
-- before this upgrade; never guess or rewrite the phase of an immutable record.
alter table ambassadors_local_automation_reviews.reviews add column if not exists review_phase text;
do $$ begin
 if exists(select 1 from ambassadors_local_automation_reviews.reviews where review_phase is null) then raise exception 'Existing automation review phase requires explicit migration';end if;
 alter table ambassadors_local_automation_reviews.reviews alter column review_phase set not null;
 alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_purchase_workflow_id_key;
 alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_telegram_refresh_id_key;
 alter table ambassadors_local_automation_reviews.reviews drop constraint if exists reviews_merchant_notification_id_key;
 if not exists(select 1 from pg_constraint where conrelid='ambassadors_local_automation_reviews.reviews'::regclass and conname='reviews_review_phase_check') then
  alter table ambassadors_local_automation_reviews.reviews add constraint reviews_review_phase_check check(review_phase in ('preparing','reasoning','delivery'));
 end if;
end $$;
create unique index if not exists automation_review_experience_phase on ambassadors_local_automation_reviews.reviews(manual_experience_id,review_phase);
create unique index if not exists automation_review_purchase_phase on ambassadors_local_automation_reviews.reviews(purchase_workflow_id,review_phase);
create unique index if not exists automation_review_refresh_phase on ambassadors_local_automation_reviews.reviews(telegram_refresh_id,review_phase);
create unique index if not exists automation_review_merchant_phase on ambassadors_local_automation_reviews.reviews(merchant_notification_id,review_phase);
create table if not exists ambassadors_local_automation_reviews.commands(
 org_id text not null,actor_id text not null,key text not null,fingerprint text not null,
 review_id uuid not null references ambassadors_local_automation_reviews.reviews(id) on delete cascade,
 response_json jsonb not null,created_at timestamptz not null default clock_timestamp(),primary key(org_id,actor_id,key)
);
do $$ declare t text;begin
 foreach t in array array['reviews','commands'] loop
  execute format('alter table ambassadors_local_automation_reviews.%I enable row level security',t);
  execute format('revoke all on ambassadors_local_automation_reviews.%I from public,anon,authenticated',t);
  execute format('grant select,insert on ambassadors_local_automation_reviews.%I to service_role',t);
  execute format('drop trigger if exists automation_review_immutable on ambassadors_local_automation_reviews.%I',t);
  execute format('create trigger automation_review_immutable before update or delete on ambassadors_local_automation_reviews.%I for each row execute function public.ambassadors_reject_event_mutation()',t);
  if not exists(select 1 from pg_policies where schemaname='ambassadors_local_automation_reviews' and tablename=t and policyname='service_only') then
   execute format('create policy service_only on ambassadors_local_automation_reviews.%I for all to service_role using(true) with check(true)',t);
  end if;
 end loop;
end $$;
-- A failed wrapper alone says nothing about partial child effects.
create or replace function ambassadors_local_automation_reviews.cards_failed(p_org text,p_customer text,p_task uuid,p_version integer,p_key text,p_contact uuid,p_revision integer,p_purpose text,p_required jsonb)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select exists(select 1 from ambassadors_local_telegram.receipts p where p.org_id=p_org and p.customer_id=p_customer and p.task_id=p_task and p.task_version=p_version and p.idempotency_key=p_key
  and p.contact_id=p_contact and p.contact_revision=p_revision and p.contact_purpose=p_purpose
  and ((p.status='failed' and p.message_id is null and not exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id))
   or (p.message_id is not null and jsonb_typeof(p_required)='array' and jsonb_array_length(p_required) between 1 and 3
    and not exists(select 1 from jsonb_array_elements_text(p_required) x(product_id) where not exists(
      select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p_org and c.customer_id=p_customer and c.task_id=p_task and c.task_version=p_version
       and c.chat_hash=p.chat_hash and c.contact_id=p_contact and c.contact_revision=p_revision and c.contact_purpose=p_purpose and c.product_id=x.product_id
       and ((c.status='accepted' and c.message_id is not null) or (c.status='failed' and c.message_id is null))))
    and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.product_id in(select jsonb_array_elements_text(p_required)) and c.status='failed'))));
$$;
create or replace function ambassadors_local_automation_reviews.model_failed(p_org text,p_customer text,p_task uuid,p_version integer,p_key text,p_delivery_started boolean)
returns boolean language sql stable security invoker set search_path=pg_catalog as $$
 select not coalesce(p_delivery_started,false) and exists(select 1 from ambassadors_local_reasoning.receipts r where r.org_id=p_org and r.customer_id=p_customer and r.task_id=p_task and r.task_version=p_version and r.idempotency_key=p_key and r.status='failed');
$$;
create or replace function ambassadors_local_automation_reviews.sources(p_org text,p_customer text default null)
returns table(source_kind text,source_id uuid,source_version integer,customer_id text,workflow_id text,state text,step text,attempt integer,reason_code text,task_id uuid,task_version integer,reasoning_receipt_id uuid,delivery_receipt_id uuid,created_at timestamptz,updated_at timestamptz,effective_outcome text)
language sql stable security invoker set search_path=pg_catalog as $$
 select 'purchase_workflow',j.id,j.version,j.customer_id,j.workflow_id,j.state,j.step,j.attempt,j.reason_code,
  (j.checkpoint_data->>'taskId')::uuid,(j.checkpoint_data->>'taskVersion')::integer,(j.checkpoint_data->>'reasoningReceiptId')::uuid,(j.checkpoint_data->>'deliveryReceiptId')::uuid,j.created_at,j.updated_at,
  case when ambassadors_local_workflow_jobs.delivery_proven(j) then 'accepted'
   when j.workflow_id='purchase_confirmation' and exists(select 1 from ambassadors_local_workflows.deliveries d where d.org_id=j.org_id and d.customer_id=j.customer_id and d.receipt_id=j.source_receipt_id and d.workflow_id=j.workflow_id and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose and d.status='failed' and d.message_id is null) then 'failed'
   when j.workflow_id='shipment_recovery_offer' and exists(select 1 from ambassadors_local_workflow_jobs.recovery_deliveries d where d.job_id=j.id and d.org_id=j.org_id and d.customer_id=j.customer_id and d.offer_id=j.source_offer_id and d.offer_version=j.source_offer_version and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose and d.status='failed' and d.message_id is null) then 'failed'
   when j.workflow_id='shipment_delay_update' and exists(select 1 from ambassadors_local_workflow_jobs.delay_deliveries d where d.job_id=j.id and d.org_id=j.org_id and d.customer_id=j.customer_id and d.case_id=j.source_case_id and d.report_version=j.source_report_version and d.contact_id=j.contact_id and d.contact_revision=j.contact_revision and d.contact_purpose=j.contact_purpose and d.status='failed' and d.message_id is null) then 'failed'
   when j.workflow_id='personalized_followup' and (ambassadors_local_automation_reviews.model_failed(j.org_id,j.customer_id,(j.checkpoint_data->>'taskId')::uuid,(j.checkpoint_data->>'taskVersion')::integer,'job-'||j.id||'-reasoning',j.delivery_started)
     or (ambassadors_local_workflow_jobs.model_proven(j) and ambassadors_local_automation_reviews.cards_failed(j.org_id,j.customer_id,(j.checkpoint_data->>'taskId')::uuid,(j.checkpoint_data->>'taskVersion')::integer,'job-'||j.id||'-telegram',j.contact_id,j.contact_revision,j.contact_purpose,j.checkpoint_data->'requiredProductIds'))) then 'failed' else null end
 from ambassadors_local_workflow_jobs.jobs j where j.org_id=p_org and (p_customer is null or j.customer_id=p_customer)
 union all
 select 'telegram_refresh',r.id,r.version,r.customer_id,'recommendation_refresh',r.state,r.step,null::integer,r.reason_code,r.task_id,r.task_version,r.reasoning_receipt_id,r.delivery_receipt_id,r.created_at,r.updated_at,
  case when ambassadors_local_telegram_feedback.delivery_proven(r) then 'accepted'
   when ambassadors_local_automation_reviews.model_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'telegram-feedback-model-'||r.id,coalesce((r.checkpoint->>'deliveryStarted')::boolean,false))
    or (r.reasoning_receipt_id=ambassadors_local_telegram_feedback.ready_reasoning(r) and ambassadors_local_automation_reviews.cards_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'telegram-feedback-send-'||r.id,r.contact_id,r.contact_revision,r.contact_purpose,r.checkpoint->'requiredProductIds')) then 'failed' else null end
 from ambassadors_local_telegram_feedback.refreshes r where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer)
 union all
 select 'merchant_notification',r.id,r.version,r.customer_id,r.workflow_id,r.state,r.step,r.attempt,r.reason_code,r.task_id,r.task_version,r.reasoning_receipt_id,r.delivery_receipt_id,r.created_at,r.updated_at,
  case when ambassadors_local_merchant.delivery_proven(r) then 'accepted'
   when r.workflow_id in ('purchase_confirmation','shipment_delay_update') and exists(select 1 from ambassadors_local_merchant.reservations q join ambassadors_local_merchant.evidence e on e.reservation_id=q.id where q.notification_id=r.id and e.status='failed') then 'failed'
   when r.workflow_id='personalized_followup' and (ambassadors_local_automation_reviews.model_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'merchant-order-model-'||r.id,coalesce((r.checkpoint->>'deliveryStarted')::boolean,false))
    or (r.reasoning_receipt_id=ambassadors_local_merchant.ready_reasoning(r) and ambassadors_local_automation_reviews.cards_failed(r.org_id,r.customer_id,r.task_id,r.task_version,'merchant-order-send-'||r.id,r.contact_id,r.contact_revision,r.contact_purpose,r.checkpoint->'requiredProductIds'))) then 'failed' else null end
 from ambassadors_local_merchant.notifications r where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer)
 union all
 select 'manual_experience',r.id,r.version,r.customer_id,'customer_experience',r.state,r.step,r.attempt,r.reason_code,r.task_id,r.task_version,r.reasoning_receipt_id,r.delivery_receipt_id,r.created_at,r.updated_at,
  ambassadors_local_customer_experiences.effective_outcome(r)
 from ambassadors_local_customer_experiences.commands r where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer);
$$;
create or replace function ambassadors_local_automation_reviews.phase(p_kind text,p_id uuid)
returns text language sql stable security invoker set search_path=pg_catalog as $$
 select case when delivery_started then 'delivery' when model_started then 'reasoning' else 'preparing' end
 from ambassadors_local_workflow_jobs.jobs where p_kind='purchase_workflow' and id=p_id
 union all
 select case when coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((checkpoint->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end
 from ambassadors_local_telegram_feedback.refreshes where p_kind='telegram_refresh' and id=p_id
 union all
 select case when coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((checkpoint->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end
 from ambassadors_local_merchant.notifications where p_kind='merchant_notification' and id=p_id
 union all
 select case when coalesce((checkpoint->>'deliveryStarted')::boolean,false) then 'delivery' when coalesce((checkpoint->>'modelStarted')::boolean,false) then 'reasoning' else 'preparing' end
 from ambassadors_local_customer_experiences.commands where p_kind='manual_experience' and id=p_id;
$$;
create or replace function ambassadors_local_automation_reviews.receipt(v ambassadors_local_automation_reviews.reviews)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select jsonb_build_object('id',v.id,'sourceKind',v.source_kind,'sourceId',coalesce(v.purchase_workflow_id,v.telegram_refresh_id,v.merchant_notification_id,v.manual_experience_id),
  'sourceVersion',v.source_version,'customerId',v.customer_id,'reviewPhase',v.review_phase,'reviewVersion',1,'notes',v.notes,'reviewedBy',v.actor_id,'reviewedAt',v.created_at);
$$;
create or replace function ambassadors_local_automation_reviews.items(p_org text,p_actor text,p_customer text default null)
returns setof jsonb language plpgsql stable security invoker set search_path=pg_catalog as $$
begin
 if exists(select 1 from ambassadors_local_telegram_feedback.refreshes r join ambassadors_local_telegram_feedback.dispositions d on d.command_id=r.id
  where r.org_id=p_org and (p_customer is null or r.customer_id=p_customer) and r.origin='fresh_request'
   and (d.org_id is distinct from r.org_id or d.customer_id is distinct from r.customer_id or d.actor_id is distinct from 'manager_demo' or d.original_version>=r.version)) then
  raise exception 'Invalid fresh request disposition';
 end if;
 return query
 select jsonb_build_object('sourceKind',s.source_kind,'sourceId',s.source_id,'sourceVersion',s.source_version,'customerId',s.customer_id,'customerName',c.name,
  'reviewPhase',phase.value,'reviewHistory',coalesce((select jsonb_agg(ambassadors_local_automation_reviews.receipt(h) order by h.created_at,h.id) from ambassadors_local_automation_reviews.reviews h where h.org_id=p_org and h.source_kind=s.source_kind and coalesce(h.purchase_workflow_id,h.telegram_refresh_id,h.merchant_notification_id,h.manual_experience_id)=s.source_id),'[]'::jsonb),
  'workflowId',s.workflow_id,'state',s.state,'effectiveOutcome',s.effective_outcome,'step',s.step,'attempt',s.attempt,
  'reasonCode',case when s.reason_code ~ '^[A-Z][A-Z0-9_]{0,79}$' then s.reason_code else null end,
  'taskId',s.task_id,'taskVersion',s.task_version,'reasoningReceiptId',s.reasoning_receipt_id,'deliveryReceiptId',s.delivery_receipt_id,'createdAt',s.created_at,'updatedAt',s.updated_at,
  'freshRequest',case when fresh.id is not null then jsonb_build_object('expiresAt',fresh.expires_at,
   'disposition',case when disposition.id is not null then ambassadors_local_telegram_feedback.disposition_dto(disposition) end,
   'canRelease',release_permission.reason is null,'releaseBlockedReason',release_permission.reason) end,
  'review',jsonb_build_object('version',coalesce(v.version,0),'status',case when v.id is null then 'unreviewed' else 'acknowledged' end,
   'receiptId',v.id,'notes',v.notes,'reviewedBy',v.actor_id,'reviewedAt',v.created_at,'canAcknowledge',permission.reason is null,'blockedReason',permission.reason))
 from ambassadors_local_automation_reviews.sources(p_org,p_customer) s join public.customers c on c.id=s.customer_id and c.org_id=p_org
 cross join lateral(select ambassadors_local_automation_reviews.phase(s.source_kind,s.source_id) value) phase
 left join ambassadors_local_telegram_feedback.refreshes fresh on s.source_kind='telegram_refresh' and fresh.id=s.source_id
  and fresh.org_id=p_org and fresh.customer_id=s.customer_id and fresh.origin='fresh_request'
 left join ambassadors_local_telegram_feedback.dispositions disposition on disposition.command_id=fresh.id
 left join ambassadors_local_automation_reviews.reviews v on v.review_phase=phase.value and v.org_id=p_org and v.source_kind=s.source_kind and coalesce(v.purchase_workflow_id,v.telegram_refresh_id,v.merchant_notification_id,v.manual_experience_id)=s.source_id
 cross join lateral(select case when s.effective_outcome='accepted' then 'OUTCOME_ACCEPTED'
  when disposition.id is not null then 'ALREADY_RELEASED' when s.state<>'needs_attention' then 'NOT_UNCERTAIN'
  when p_actor<>'manager_demo' then 'MANAGER_REQUIRED'
  when fresh.lease_until is not null and fresh.lease_until>statement_timestamp() then 'LIVE_LEASE' else null end reason) release_permission
 cross join lateral(select case when p_actor<>'manager_demo' then 'MANAGER_REQUIRED' when s.effective_outcome is not null then 'OUTCOME_KNOWN'
  when v.id is not null then 'ALREADY_ACKNOWLEDGED' when s.state<>'needs_attention' then 'NOT_UNCERTAIN' else null end reason) permission;
end
$$;
create or replace function public.ambassadors_local_automation_reviews_list(p_org text,p_actor text,p_customer text default null,p_filter text default 'unreviewed')
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_filter is null or p_filter not in ('unreviewed','reviewed','all','blocked_requests') then raise exception 'INVALID_INPUT';end if;
 if p_customer is not null and not exists(select 1 from public.customers where org_id=p_org and id=p_customer) then raise exception 'NOT_FOUND';end if;
 with rows as materialized(select x as item,x->>'state'='needs_attention' and x->'effectiveOutcome'='null'::jsonb uncertain,x->'review'->>'status'='acknowledged' reviewed,jsonb_array_length(x->'reviewHistory')>0 history,
  jsonb_typeof(x->'freshRequest')='object' and x->>'state'='needs_attention' and x->'freshRequest'->'disposition'='null'::jsonb
   and x->>'effectiveOutcome' is distinct from 'accepted' blocked from ambassadors_local_automation_reviews.items(p_org,p_actor,p_customer) x),
 matching as(select * from rows where p_filter='all' or (p_filter='unreviewed' and uncertain and not reviewed) or (p_filter='reviewed' and history) or (p_filter='blocked_requests' and blocked)),
 limited as(select item from matching order by (item->>'createdAt')::timestamptz,item->>'sourceKind',item->>'sourceId' limit 50)
 select jsonb_build_object('customerId',p_customer,'filter',p_filter,'counts',jsonb_build_object('needsReview',(select count(*) from rows where uncertain and not reviewed),'reviewedAttention',(select count(*) from rows where uncertain and reviewed),'activity',(select count(*) from rows),'blockedRequests',(select count(*) from rows where blocked)),
  'total',(select count(*) from matching),'limit',50,'items',coalesce((select jsonb_agg(item order by (item->>'createdAt')::timestamptz,item->>'sourceKind',item->>'sourceId') from limited),'[]'::jsonb)) into v_result;
 return v_result;
end $$;
create or replace function public.ambassadors_local_automation_reviews_get(p_org text,p_actor text,p_source_kind text,p_source_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
 if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
 if p_source_kind is null or p_source_kind not in ('purchase_workflow','telegram_refresh','merchant_notification','manual_experience') or p_source_id is null then raise exception 'INVALID_INPUT';end if;
 select x into v_result from ambassadors_local_automation_reviews.items(p_org,p_actor) x where x->>'sourceKind'=p_source_kind and x->>'sourceId'=p_source_id::text;
 if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_automation_reviews_acknowledge(p_org text,p_actor text,p_source_kind text,p_source_id uuid,p_expected_source_version integer,p_expected_review_version integer,p_notes text,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_notes text:=trim(p_notes);v_fingerprint text;v_saved text;v_result jsonb;v_item jsonb;v_customer text;v_phase text;
 v_task uuid;v_task_version integer;v_model_key text;v_send_key text;v_parent uuid;v_workflow text;v_source_receipt uuid;v_review ambassadors_local_automation_reviews.reviews%rowtype;
begin
 if p_org is distinct from 'northline' or p_actor is distinct from 'manager_demo' then raise exception 'UNAUTHORIZED';end if;
 if p_source_kind is null or p_source_kind not in ('purchase_workflow','telegram_refresh','merchant_notification','manual_experience') or p_source_id is null
  or p_expected_source_version is null or p_expected_source_version<1 or p_expected_review_version is null or p_expected_review_version<>0
  or v_notes is null or length(v_notes) not between 10 and 2000 or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
 v_fingerprint:=encode(public.digest(jsonb_build_object('sourceKind',p_source_kind,'sourceId',p_source_id,'sourceVersion',p_expected_source_version,'reviewVersion',p_expected_review_version,'notes',v_notes)::text,'sha256'),'hex');
 perform pg_advisory_xact_lock(hashtextextended('automation-review-command:'||p_org||':'||p_actor||':'||p_key,0));
 select fingerprint,response_json into v_saved,v_result from ambassadors_local_automation_reviews.commands where org_id=p_org and actor_id=p_actor and key=p_key;
 if found then if v_saved<>v_fingerprint then raise exception 'CONFLICT';end if;return v_result;end if;
 perform pg_advisory_xact_lock(hashtextextended('automation-review-source:'||p_source_kind||':'||p_source_id,0));
 -- Match append-only confirmation settlement before reading evidence. Shared source locks
 -- block worker transitions but remain compatible with recovery settlement's source read.
 if p_source_kind='merchant_notification' then
  perform pg_advisory_xact_lock(hashtextextended('merchant-confirmation-evidence:'||p_source_id::text,0));
  select customer_id,workflow_id,task_id,task_version into v_customer,v_workflow,v_task,v_task_version from ambassadors_local_merchant.notifications where id=p_source_id and org_id=p_org for share;
  v_model_key:='merchant-order-model-'||p_source_id;v_send_key:='merchant-order-send-'||p_source_id;
 elsif p_source_kind='manual_experience' then
  select customer_id,task_id,task_version into v_customer,v_task,v_task_version from ambassadors_local_customer_experiences.commands where id=p_source_id and org_id=p_org for share;
  v_model_key:='customer-experience-model-'||p_source_id;v_send_key:='customer-experience-send-'||p_source_id;
 elsif p_source_kind='telegram_refresh' then
  select customer_id,task_id,task_version into v_customer,v_task,v_task_version from ambassadors_local_telegram_feedback.refreshes where id=p_source_id and org_id=p_org for share;
  v_model_key:='telegram-feedback-model-'||p_source_id;v_send_key:='telegram-feedback-send-'||p_source_id;
 else
  select customer_id,workflow_id,source_receipt_id,(checkpoint_data->>'taskId')::uuid,(checkpoint_data->>'taskVersion')::integer
   into v_customer,v_workflow,v_source_receipt,v_task,v_task_version from ambassadors_local_workflow_jobs.jobs where id=p_source_id and org_id=p_org for share;
  v_model_key:='job-'||p_source_id||'-reasoning';v_send_key:='job-'||p_source_id||'-telegram';
  if v_workflow='purchase_confirmation' then
   perform 1 from ambassadors_local_workflows.deliveries where org_id=p_org and customer_id=v_customer and receipt_id=v_source_receipt and workflow_id=v_workflow for share;
  elsif v_workflow='shipment_recovery_offer' then
   perform 1 from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=p_source_id for share;
  elsif v_workflow='shipment_delay_update' then
   perform 1 from ambassadors_local_workflow_jobs.delay_deliveries where job_id=p_source_id for share;
  end if;
 end if;
 if v_customer is null then raise exception 'NOT_FOUND';end if;
 -- Existing model/message settlements update these rows. Lock in model, parent,
 -- then child order; never acquire customer/task locks from this review transaction.
 perform 1 from ambassadors_local_reasoning.receipts where org_id=p_org and customer_id=v_customer and task_id=v_task and task_version=v_task_version and idempotency_key=v_model_key for share;
 select id into v_parent from ambassadors_local_telegram.receipts where org_id=p_org and customer_id=v_customer and task_id=v_task and task_version=v_task_version and idempotency_key=v_send_key for update;
 perform 1 from ambassadors_local_telegram.children where parent_id=v_parent order by id for share;
 -- Read again after evidence locks: proof committed before us denies acknowledgment.
 v_item:=public.ambassadors_local_automation_reviews_get(p_org,p_actor,p_source_kind,p_source_id);
 v_phase:=v_item->>'reviewPhase';
 if (v_item->>'sourceVersion')::integer<>p_expected_source_version or v_item->'review'->>'canAcknowledge'<>'true' then raise exception 'CONFLICT';end if;
 insert into ambassadors_local_automation_reviews.reviews(org_id,customer_id,source_kind,source_version,review_phase,purchase_workflow_id,telegram_refresh_id,merchant_notification_id,manual_experience_id,actor_id,notes)
 values(p_org,v_customer,p_source_kind,p_expected_source_version,v_phase,case when p_source_kind='purchase_workflow' then p_source_id end,case when p_source_kind='telegram_refresh' then p_source_id end,case when p_source_kind='merchant_notification' then p_source_id end,case when p_source_kind='manual_experience' then p_source_id end,p_actor,v_notes) returning * into v_review;
 v_result:=ambassadors_local_automation_reviews.receipt(v_review);
 insert into ambassadors_local_automation_reviews.commands(org_id,actor_id,key,fingerprint,review_id,response_json) values(p_org,p_actor,p_key,v_fingerprint,v_review.id,v_result);
 perform public.ambassadors_emit_event(p_org,null,'automation_investigation_acknowledged','manager','ok','automation.review',null,null,
  'A Manager acknowledged investigation of an uncertain automation outcome.',jsonb_build_object('sourceKind',p_source_kind,'sourceId',p_source_id,'customerId',v_customer,'reviewId',v_review.id,'sourceVersion',p_expected_source_version,'reviewPhase',v_phase));
 return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_automation_reviews from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_automation_reviews to service_role;
do $$ declare f regprocedure;begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('ambassadors_local_automation_reviews_list','ambassadors_local_automation_reviews_get','ambassadors_local_automation_reviews_acknowledge') loop
  execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
