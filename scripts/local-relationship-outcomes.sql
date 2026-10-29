-- Read-only relationship outcomes. Install after workflow jobs and customer replies.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) then raise exception 'Relationship outcomes require the isolated loopback database';end if;
end $$;
create schema if not exists ambassadors_local_outcomes;
revoke all on schema ambassadors_local_outcomes from public,anon,authenticated;
grant usage on schema ambassadors_local_outcomes to service_role;
-- One source receipt per purchase workflow. Wrapper state/events do not establish delivery.
create or replace function ambassadors_local_outcomes.accepted_workflows(p_org text)
returns table(workflow_id text,source_receipt_id uuid,accepted_at timestamptz) language sql stable security invoker set search_path=pg_catalog as $$
  with proof as (
    select d.workflow_id,d.receipt_id as source_receipt_id,d.updated_at as accepted_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      where d.org_id=p_org and d.workflow_id='purchase_confirmation' and d.status='accepted' and d.message_id is not null
    union all
    -- Legacy inline follow-ups use the immutable purchase-receipt-derived send key.
    select d.workflow_id,d.receipt_id,p.updated_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      join ambassadors_local_telegram.receipts p on p.org_id=d.org_id and p.customer_id=d.customer_id
        and p.idempotency_key='portal-purchase-'||d.receipt_id::text||'-telegram'
        and (d.result_json->>'id' is null or d.result_json->>'id'=p.id::text)
      where d.org_id=p_org and d.workflow_id='personalized_followup' and p.status='accepted' and p.message_id is not null
        and not exists(select 1 from ambassadors_local_workflow_jobs.jobs j where j.org_id=d.org_id and j.source_receipt_id=d.receipt_id and j.workflow_id=d.workflow_id)
        and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p.org_id and c.customer_id=p.customer_id
          and c.task_id=p.task_id and c.task_version=p.task_version and c.chat_hash=p.chat_hash and c.contact_id is not distinct from p.contact_id
          and c.contact_revision is not distinct from p.contact_revision and c.contact_purpose is not distinct from p.contact_purpose and c.status='accepted' and c.message_id is not null)
    union all
    -- Recovery proves the complete original card set. Only required child acceptance
    -- determines its time; later parent settlement, callback cards and job recovery do not.
    select j.workflow_id,j.source_receipt_id,(
      select max(c.updated_at) from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p.org_id and c.customer_id=p.customer_id
        and c.task_id=p.task_id and c.task_version=p.task_version and c.chat_hash=p.chat_hash and c.contact_id=p.contact_id
        and c.contact_revision=p.contact_revision and c.contact_purpose=p.contact_purpose and c.status='accepted' and c.message_id is not null
        and c.product_id in(select jsonb_array_elements_text(j.checkpoint_data->'requiredProductIds')))
      from ambassadors_local_workflow_jobs.jobs j join public.action_receipts a on a.id=j.source_receipt_id and a.org_id=j.org_id and a.order_id=j.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=j.customer_id and o.status='simulated_completed'
      join ambassadors_local_telegram.receipts p on p.org_id=j.org_id and p.customer_id=j.customer_id and p.idempotency_key='job-'||j.id::text||'-telegram'
        and p.task_id=(j.checkpoint_data->>'taskId')::uuid and p.task_version=(j.checkpoint_data->>'taskVersion')::integer
      where j.org_id=p_org and j.workflow_id='personalized_followup' and ambassadors_local_workflow_jobs.delivery_proven(j)
  ) select proof.workflow_id,proof.source_receipt_id,min(proof.accepted_at) from proof group by proof.workflow_id,proof.source_receipt_id;
$$;
create or replace function ambassadors_local_outcomes.failed_workflows(p_org text)
returns table(workflow_id text,source_receipt_id uuid,failed_at timestamptz) language sql stable security invoker set search_path=pg_catalog as $$
  with evidence as (
    select d.workflow_id,d.receipt_id as source_receipt_id,d.updated_at as failed_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      where d.org_id=p_org and d.status in ('failed','unknown')
    union all
    select d.workflow_id,d.receipt_id,p.updated_at
      from ambassadors_local_workflows.deliveries d join public.action_receipts a on a.id=d.receipt_id and a.org_id=d.org_id and a.order_id=d.order_id
      join public.orders o on o.id=a.order_id and o.org_id=a.org_id and o.customer_id=d.customer_id and o.status='simulated_completed'
      join ambassadors_local_telegram.receipts p on p.org_id=d.org_id and p.customer_id=d.customer_id
        and (p.idempotency_key='portal-purchase-'||d.receipt_id::text||'-telegram' or exists(
          select 1 from ambassadors_local_workflow_jobs.jobs j where j.org_id=d.org_id and j.customer_id=d.customer_id and j.source_receipt_id=d.receipt_id and j.workflow_id=d.workflow_id and p.idempotency_key='job-'||j.id::text||'-telegram'))
      where d.org_id=p_org and d.workflow_id='personalized_followup' and p.status in ('failed','unknown')
  ) select e.workflow_id,e.source_receipt_id,min(e.failed_at) from evidence e
    where not exists(select 1 from ambassadors_local_outcomes.accepted_workflows(p_org) accepted where accepted.workflow_id=e.workflow_id and accepted.source_receipt_id=e.source_receipt_id)
    group by e.workflow_id,e.source_receipt_id;
$$;
create or replace function public.ambassadors_local_relationship_outcomes(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  -- One statement supplies one MVCC snapshot and one inclusive time window.
  with anchor as (select statement_timestamp() as as_of,statement_timestamp()-interval '24 hours' as window_start),
  completed as (
    select o.id,o.customer_id,a.id receipt_id,a.created_at from public.orders o join public.action_receipts a on a.order_id=o.id and a.org_id=o.org_id
      where o.org_id=p_org and o.status='simulated_completed'
  ), accepted_workflows as (select * from ambassadors_local_outcomes.accepted_workflows(p_org)),
  promotions as (
    select m.id,p.updated_at accepted_at from ambassadors_local_workflows.manual_runs m join ambassadors_local_telegram.receipts p
      on p.org_id=m.org_id and p.customer_id=m.customer_id and p.idempotency_key='promotion-'||m.id::text||'-telegram'
      and (m.receipt_id is null or m.receipt_id=p.id) and (m.task_id is null or m.task_id=p.task_id)
      where m.org_id=p_org and p.status='accepted' and p.message_id is not null
      and exists(select 1 from ambassadors_local_telegram.children c where c.parent_id=p.id and c.org_id=p.org_id and c.customer_id=p.customer_id
        and c.task_id=p.task_id and c.task_version=p.task_version and c.chat_hash=p.chat_hash and c.contact_id is not distinct from p.contact_id
        and c.contact_revision is not distinct from p.contact_revision and c.contact_purpose is not distinct from p.contact_purpose and c.status='accepted' and c.message_id is not null)
    union all
    select r.id,ambassadors_local_customer_experiences.accepted_at(r) from ambassadors_local_customer_experiences.commands r
      where r.org_id=p_org and ambassadors_local_customer_experiences.delivery_proven(r)
  ), replies as (select * from ambassadors_local_replies.replies where org_id=p_org),
  unresolved_responses as (
    select r.* from ambassadors_local_replies.responses r where r.org_id=p_org
      and not exists(select 1 from ambassadors_local_replies.response_evidence e where e.response_id=r.id and e.status in ('accepted','failed'))
  ), fulfillment as (
    select c.id,c.customer_id,c.state,c.created_at from public.human_cases c where c.org_id=p_org and c.state in ('pending','in_progress')
  ), proposed as (
    select o.* from ambassadors_local_recovery.offers o join ambassadors_local_recovery.cases c on c.id=o.case_id and c.org_id=o.org_id and c.customer_id=o.customer_id and c.current_offer_id=o.id
      cross join anchor a where o.org_id=p_org and o.status='proposed' and o.expires_at>a.as_of
  ), attention_rows as (
    select 0 priority,'operator_response'::text kind,r.id,r.customer_id,r.reply_id reference_id,q.status reply_status,'needs_attention'::text status,
      case when r.reason_code in ('SOURCE_UNAVAILABLE','CONTACT_CHANGED','CONSENT_WITHDRAWN','MESSAGING_DISABLED','TRANSPORT_DISABLED','PROVIDER_REJECTED','PROVIDER_OUTCOME_UNKNOWN','LEASE_EXPIRED_BEFORE_SEND','LEASE_EXPIRED_AFTER_RESERVATION') then r.reason_code else null end reason_code,r.created_at
      from unresolved_responses r join replies q on q.id=r.reply_id and q.customer_id=r.customer_id where r.status='needs_attention' and not exists(select 1 from ambassadors_local_replies.response_reviews v where v.response_id=r.id)
    union all
    select 1,'incoming_reply',q.id,q.customer_id,q.id,q.status,q.status,null,q.received_at from replies q where q.status in ('open','reviewed')
    union all
    select 2,'fulfillment_case',c.id,c.customer_id,c.id,null,c.state,null,c.created_at from fulfillment c
    union all
    select 3,'recovery_offer',o.id,o.customer_id,o.case_id,null,'proposed',null,o.created_at from proposed o
  ), attention as (
    select a.*,c.name customer_name from attention_rows a join public.customers c on c.id=a.customer_id and c.org_id=p_org order by a.priority,a.created_at,a.id limit 5
  )
  select jsonb_build_object('asOf',a.as_of,'windowStart',a.window_start,'periodHours',24,
    'sales',jsonb_build_object('completedOrders',(select count(distinct id) from completed where created_at between a.window_start and a.as_of)),
    'marketing',jsonb_build_object('promotionsAccepted',(select count(distinct id) from promotions where accepted_at between a.window_start and a.as_of),
      'followupsAccepted',(select count(*) from accepted_workflows where workflow_id='personalized_followup' and accepted_at between a.window_start and a.as_of)),
    'support',jsonb_build_object('repliesReceived',(select count(*) from replies where received_at between a.window_start and a.as_of),
      'repliesResolved',(select count(distinct q.id) from replies q join ambassadors_local_replies.audit e on e.reply_id=q.id and e.action='resolved' where e.created_at between a.window_start and a.as_of),
      'operatorRepliesAccepted',(select count(distinct r.id) from ambassadors_local_replies.responses r join ambassadors_local_replies.response_evidence e on e.response_id=r.id and e.status='accepted' where r.org_id=p_org and e.created_at between a.window_start and a.as_of),
      'recoveryPurchasesCompleted',(select count(distinct o.id) from ambassadors_local_recovery.offers o join completed c on c.id=o.redemption_order_id and c.receipt_id=o.redemption_receipt_id and c.customer_id=o.customer_id where o.org_id=p_org and o.status='redeemed' and c.created_at between a.window_start and a.as_of)),
    'backlog',jsonb_build_object('unresolvedReplies',(select count(*) from replies where status in ('open','reviewed')),
      'pendingResponses',(select count(*) from unresolved_responses where status in ('queued','running')),
      'responseAttention',(select count(*) from unresolved_responses r where status='needs_attention' and not exists(select 1 from ambassadors_local_replies.response_reviews v where v.response_id=r.id)),
      'acknowledgedResponseUncertainty',(select count(*) from unresolved_responses r where status='needs_attention' and exists(select 1 from ambassadors_local_replies.response_reviews v where v.response_id=r.id)),
      'pendingRecoveryApprovals',(select count(*) from proposed),
      'fulfillmentCases',(select count(*) from fulfillment)),
    'attention',coalesce((select jsonb_agg(jsonb_build_object('kind',kind,'id',id,'customerId',customer_id,'customerName',customer_name,'referenceId',reference_id,
      'replyStatus',reply_status,'status',status,'reasonCode',reason_code,'createdAt',created_at) order by priority,created_at,id) from attention),'[]'::jsonb)) into v_result from anchor a;
  return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_outcomes from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_outcomes to service_role;
revoke all on function public.ambassadors_local_relationship_outcomes(text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_relationship_outcomes(text,text) to service_role;
notify pgrst,'reload schema';
commit;
