-- Receipt-backed outcomes, historical proof and current backlog. Entire fixture rolls back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) then raise exception 'Wrong outcomes test database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table baseline as select public.ambassadors_local_relationship_outcomes('northline','operator_demo') value,public.ambassadors_local_workflow_signals('northline') signals;
create temporary table fixture as select 'outcomes-test-'||gen_random_uuid()::text customer,gen_random_uuid() contact,repeat('9',64) bot,encode(digest('880001','sha256'),'hex') chat_hash,clock_timestamp()-interval '1 hour' recent,clock_timestamp()-interval '25 hours' old;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select customer,'northline','Outcome proof fixture','new','M',10000,true from fixture;
insert into ambassadors_local_contacts.contacts(id,org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision) select contact,'northline',customer,bot,'880001','shared_demo','active','transactional_and_proactive',1 from fixture;
update ambassadors_local_workflow_jobs.config set enabled=false;
create temporary table purchases(label text primary key,receipt uuid,order_id uuid,run_id uuid);
create function pg_temp.purchase(p_label text,p_time timestamptz) returns void language plpgsql as $$
declare f record;v_run uuid:=gen_random_uuid();v_order uuid:=gen_random_uuid();v_receipt uuid:=gen_random_uuid();begin
  select * into f from fixture;
  insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(v_run,'northline',f.customer,'Outcomes regression','customer','completed');
  insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key,created_at)
    values(v_order,'northline',f.customer,'tee-black-01',v_run,1,3200,3200,'simulated_completed','outcomes-'||v_order,clock_timestamp()-interval '3 days');
  insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto,created_at) values(v_receipt,'northline',v_run,v_order,'simulated_order',jsonb_build_object('id',v_receipt,'runId',v_run,'productId','tee-black-01','totalCents',3200),p_time);
  insert into purchases values(p_label,v_receipt,v_order,v_run);
end $$;
select pg_temp.purchase(label,case when label='old' then old else recent end) from fixture cross join unnest(array['recovered','old','partial','legacy','redemption']) label;
-- A recent order row without a canonical receipt is not a completed outcome.
insert into public.agent_runs(org_id,customer_id,task,initiator,state) select 'northline',customer,'Unreceipted fixture','customer','completed' from fixture;
insert into public.orders(org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
  select 'northline',f.customer,'tee-black-01',r.id,1,3200,3200,'simulated_completed','unreceipted-'||r.id from fixture f join public.agent_runs r on r.customer_id=f.customer and r.task='Unreceipted fixture';
create temporary table parents(label text primary key,id uuid);
create function pg_temp.followup(p_label text,p_partial boolean default false) returns void language plpgsql as $$
declare f record;p record;v_job uuid:=gen_random_uuid();v_task uuid:=gen_random_uuid();v_reasoning uuid:=gen_random_uuid();v_parent uuid:=gen_random_uuid();v_time timestamptz;begin
  select * into f from fixture;select * into p from purchases where label=p_label;v_time:=case when p_label='old' then f.old else f.recent end;
  insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,contact_id,contact_revision,contact_purpose,bot_digest,updated_at)
    values('northline',f.customer,'personalized_followup',p.receipt,p.order_id,f.chat_hash,'unknown',f.contact,1,'transactional_and_proactive',f.bot,f.recent);
  insert into ambassadors_local_reasoning.receipts(id,org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status,result_json)
    values(v_reasoning,'northline',f.customer,v_task,2,0,'job-'||v_job||'-reasoning',repeat('a',64),'ready','{"message":"fixture","summary":"fixture","candidateRationales":[{"productId":"initial-a"},{"productId":"initial-b"}]}');
  insert into ambassadors_local_workflow_jobs.jobs(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,contact_id,contact_revision,contact_purpose,checkpoint_data,updated_at)
    values(v_job,'northline',f.customer,p.order_id,p.receipt,p.run_id,'personalized_followup',1,'needs_attention','delivery',f.contact,1,'transactional_and_proactive',
      jsonb_build_object('taskId',v_task,'taskVersion',2,'reasoningReceiptId',v_reasoning,'reasoningReady',true,'requiredProductIds',jsonb_build_array('initial-a','initial-b')),f.recent);
  insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
    values(v_parent,'northline',f.customer,v_task,2,'job-'||v_job||'-telegram',repeat('a',64),f.chat_hash,'unknown','5101',f.contact,1,'transactional_and_proactive',v_time);
  insert into parents values(p_label,v_parent);
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
    select v_parent,'northline',f.customer,v_task,2,product_id,f.chat_hash,'outcome-child-'||gen_random_uuid(),repeat('b',64),
      case when p_partial and product_id='initial-b' then 'unknown' else 'accepted' end,
      case when p_partial and product_id='initial-b' then null else '5201' end,f.contact,1,'transactional_and_proactive',v_time from unnest(array['initial-a','initial-b']) product_id;
  -- Later callback cards must neither replace missing required cards nor shift acceptance time.
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
    values(v_parent,'northline',f.customer,v_task,2,'more-options-extra',f.chat_hash,'outcome-extra-'||gen_random_uuid(),repeat('b',64),'accepted','5203',f.contact,1,'transactional_and_proactive',f.recent);
end $$;
select pg_temp.followup('recovered');select pg_temp.followup('old');select pg_temp.followup('partial',true);
-- A delayed parent settlement must not move an old complete initial card set into today.
update ambassadors_local_telegram.receipts set status='accepted',updated_at=(select recent from fixture) where id=(select id from parents where label='old');
select pg_temp.assert((select accepted_at from ambassadors_local_outcomes.accepted_workflows('northline') where source_receipt_id=(select receipt from purchases where label='old'))=(select old from fixture),'durable acceptance uses initial card proof, not recent parent/job/extra-card updates');
-- Receipt acceptance survives a crash before legacy wrapper settlement.
do $$ declare f record;p record;v_parent uuid:=gen_random_uuid();v_task uuid:=gen_random_uuid();v_run uuid;v_index integer;begin
  select * into f from fixture;select * into p from purchases where label='legacy';
  insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,contact_id,contact_revision,contact_purpose,bot_digest)
    values('northline',f.customer,'personalized_followup',p.receipt,p.order_id,f.chat_hash,'sending',f.contact,1,'transactional_and_proactive',f.bot);
  insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
    values(v_parent,'northline',f.customer,v_task,1,'portal-purchase-'||p.receipt||'-telegram',repeat('a',64),f.chat_hash,'accepted','6001',f.contact,1,'transactional_and_proactive',f.recent);
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
    values(v_parent,'northline',f.customer,v_task,1,'initial-a',f.chat_hash,'legacy-child-'||gen_random_uuid(),repeat('b',64),'accepted','6002',f.contact,1,'transactional_and_proactive',f.recent);
  for v_index in 1..3 loop
    v_run:=gen_random_uuid();v_parent:=gen_random_uuid();v_task:=gen_random_uuid();
    insert into ambassadors_local_workflows.manual_runs(id,org_id,actor_id,customer_id,idempotency_key,status) values(v_run,'northline','operator_demo',f.customer,'promotion-command-'||v_run,'running');
    insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
      values(v_parent,'northline',f.customer,v_task,1,'promotion-'||v_run||'-telegram',repeat('a',64),f.chat_hash,case when v_index=2 then 'unknown' else 'accepted' end,'6101',f.contact,1,'transactional_and_proactive',f.recent);
    if v_index<>3 then insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,status,message_id,contact_id,contact_revision,contact_purpose,updated_at)
      values(v_parent,'northline',f.customer,v_task,1,'initial-a',f.chat_hash,'promotion-child-'||gen_random_uuid(),repeat('b',64),'accepted','6102',f.contact,1,'transactional_and_proactive',f.recent);end if;
  end loop;
  select * into p from purchases where label='recovered';
  insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose,bot_digest,updated_at)
    values('northline',f.customer,'purchase_confirmation',p.receipt,p.order_id,f.chat_hash,'accepted','6201',f.contact,1,'transactional_and_proactive',f.bot,f.recent);
  -- Duplicate wrapper events never add receipt-backed outcomes or failures.
  for v_index in 1..3 loop
    perform public.ambassadors_emit_event('northline',null,'workflow_accepted','brand_agent','ok','workflow.personalized_followup',null,null,'Synthetic duplicate event',jsonb_build_object('workflowId','personalized_followup'));
    perform public.ambassadors_emit_event('northline',null,'workflow_unknown','brand_agent','unknown','workflow.personalized_followup',null,null,'Synthetic duplicate failure event',jsonb_build_object('workflowId','personalized_followup'));
  end loop;
end $$;
create temporary table incoming(label integer primary key,id uuid);
do $$ declare f record;v_index integer;v_reply uuid;v_response uuid;v_owner uuid;begin
  select * into f from fixture;
  for v_index in 1..4 loop
    v_reply:=gen_random_uuid();v_response:=gen_random_uuid();v_owner:=gen_random_uuid();
    insert into ambassadors_local_replies.replies(id,org_id,customer_id,bot_digest,chat_hash,message_id,reply_message_id,contact_id,contact_revision,contact_purpose,text,source_kind,source_id,status,received_at)
      values(v_reply,'northline',f.customer,f.bot,f.chat_hash,(7000+v_index)::text,'6001',f.contact,1,'transactional_and_proactive','PRIVATE incoming outcome text','recommendation',gen_random_uuid(),
        case v_index when 1 then 'open' when 2 then 'reviewed' else 'resolved' end,case when v_index in (2,3) then f.recent else '1900-01-01'::timestamptz end);
    insert into incoming values(v_index,v_reply);
    insert into ambassadors_local_replies.responses(id,org_id,reply_id,customer_id,text,created_by,source_version,contact_id,contact_revision,contact_purpose,bot_digest,chat_hash,reply_message_id,status,reason_code,created_at)
      values(v_response,'northline',v_reply,f.customer,'PRIVATE outgoing outcome text','operator_demo',1,f.contact,1,'transactional_and_proactive',f.bot,f.chat_hash,(7000+v_index)::text,
        case when v_index in (1,2) then 'needs_attention' else 'queued' end,'PROVIDER_OUTCOME_UNKNOWN','1900-01-01');
    if v_index<>4 then
      insert into ambassadors_local_replies.response_reservations(response_id,owner,fence,fingerprint) values(v_response,v_owner,1,repeat('f',64));
      if v_index<>2 then insert into ambassadors_local_replies.response_evidence(response_id,status,message_id,error_code,created_at)
        values(v_response,case when v_index=1 then 'accepted' else 'failed' end,case when v_index=1 then '8101' else null end,case when v_index=1 then null else 'PROVIDER_REJECTED' end,f.recent);end if;
    end if;
    if v_index=3 then
      insert into ambassadors_local_replies.audit(reply_id,actor_id,action,version,created_at) values(v_reply,'operator_demo','resolved',2,f.recent),(v_reply,'operator_demo','resolved',2,f.recent);
    end if;
  end loop;
end $$;
-- One current unexpired approval, one expired proposal, and a canonical redeemed purchase.
do $$ declare f record;p record;v_case uuid;v_offer uuid;v_label text;begin
  select * into f from fixture;
  foreach v_label in array array['recovered','partial','redemption'] loop
    select * into p from purchases where label=v_label;v_case:=gen_random_uuid();v_offer:=gen_random_uuid();
    insert into ambassadors_local_recovery.cases(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,order_snapshot,delay_evidence,reported_by,current_offer_id)
      values(v_case,'northline',f.customer,p.order_id,p.receipt,p.run_id,'{}','PRIVATE delay evidence','operator_demo',v_offer);
    insert into ambassadors_local_recovery.offers(id,org_id,case_id,customer_id,product_id,product_snapshot,catalog_price_cents,price_cents,status,expires_at,proposed_by,redemption_order_id,redemption_receipt_id)
      values(v_offer,'northline',v_case,f.customer,'tee-black-01','{}',3200,2880,case when v_label='redemption' then 'redeemed' else 'proposed' end,
        case when v_label='partial' then f.old else clock_timestamp()+interval '1 day' end,'operator_demo',case when v_label='redemption' then p.order_id else null end,case when v_label='redemption' then p.receipt else null end);
  end loop;
end $$;
-- Fulfillment work remains actionable regardless of age; resolved cases are excluded.
insert into public.human_cases(org_id,run_id,customer_id,product_id,failure_code,state,summary,evidence,created_at)
  select 'northline',p.run_id,f.customer,'tee-black-01','OUTCOMES_FIXTURE',
    case p.label when 'recovered' then 'pending' when 'partial' then 'in_progress' else 'resolved' end,
    'PRIVATE fulfillment summary','PRIVATE fulfillment evidence','1800-01-01'::timestamptz
  from fixture f cross join purchases p where p.label in ('recovered','partial','legacy');
-- Snapshot after fixture statements: the anchor includes all committed-to-this-transaction evidence.
create temporary table result as select public.ambassadors_local_relationship_outcomes('northline','operator_demo') value,public.ambassadors_local_workflow_signals('northline') signals;
select pg_temp.assert((r.value->>'asOf')::timestamptz-(r.value->>'windowStart')::timestamptz=interval '24 hours' and r.value->>'periodHours'='24','one exact 24-hour window') from result r;
select pg_temp.assert((r.value#>>'{sales,completedOrders}')::int=(b.value#>>'{sales,completedOrders}')::int+4,'sales uses receipt time not old order time or unreceipted order') from result r,baseline b;
select pg_temp.assert((r.value#>>'{marketing,promotionsAccepted}')::int=(b.value#>>'{marketing,promotionsAccepted}')::int+1,'promotion recovered before wrapper and introduction-only excluded') from result r,baseline b;
select pg_temp.assert((r.value#>>'{marketing,followupsAccepted}')::int=(b.value#>>'{marketing,followupsAccepted}')::int+2,'full recovered and legacy proof count; partial and old proof do not') from result r,baseline b;
select pg_temp.assert((r.signals->>'followupsAccepted')::int=(b.signals->>'followupsAccepted')::int+2 and (r.signals->>'confirmationsAccepted')::int=(b.signals->>'confirmationsAccepted')::int+1 and (r.signals->>'failedDeliveries')::int=(b.signals->>'failedDeliveries')::int+1,'legacy signals deduplicate events and prefer accepted proof') from result r,baseline b;
select pg_temp.assert((r.value#>>'{support,repliesReceived}')::int=(b.value#>>'{support,repliesReceived}')::int+2 and (r.value#>>'{support,repliesResolved}')::int=(b.value#>>'{support,repliesResolved}')::int+1,'incoming receipt and distinct resolution audit timestamps') from result r,baseline b;
select pg_temp.assert((r.value#>>'{support,operatorRepliesAccepted}')::int=(b.value#>>'{support,operatorRepliesAccepted}')::int+1 and (r.value#>>'{support,recoveryPurchasesCompleted}')::int=(b.value#>>'{support,recoveryPurchasesCompleted}')::int+1,'operator provider proof and exact redemption receipt') from result r,baseline b;
select pg_temp.assert((r.value#>>'{backlog,unresolvedReplies}')::int=(b.value#>>'{backlog,unresolvedReplies}')::int+2 and (r.value#>>'{backlog,pendingResponses}')::int=(b.value#>>'{backlog,pendingResponses}')::int+1 and (r.value#>>'{backlog,responseAttention}')::int=(b.value#>>'{backlog,responseAttention}')::int+1 and (r.value#>>'{backlog,pendingRecoveryApprovals}')::int=(b.value#>>'{backlog,pendingRecoveryApprovals}')::int+1,'current backlog includes old sources but excludes terminal evidence and expired approval') from result r,baseline b;
select pg_temp.assert((r.value#>>'{backlog,fulfillmentCases}')::int=(b.value#>>'{backlog,fulfillmentCases}')::int+2,'current fulfillment backlog includes pending and in-progress, excludes resolved') from result r,baseline b;
select pg_temp.assert(exists(select 1 from jsonb_array_elements(r.value->'attention') x join public.human_cases c on c.id::text=x->>'id'
  where x->>'kind'='fulfillment_case' and c.customer_id=(select customer from fixture) and x->>'referenceId'=c.id::text
    and x->>'customerId'=c.customer_id and x->>'status'=c.state and x->'replyStatus'='null'::jsonb and x->'reasonCode'='null'::jsonb),
  'fulfillment attention binds exact case/customer/state and omits private content') from result r;
select pg_temp.assert(jsonb_array_length(value->'attention')<=5 and exists(select 1 from jsonb_array_elements(value->'attention') x where x->>'kind'='operator_response' and x->>'referenceId'=(select id::text from incoming where label=2) and x->>'replyStatus'='reviewed'),'bounded attention links exact uncertain incoming turn') from result;
select pg_temp.assert(value::text not like '%PRIVATE%' and not exists(select 1 from jsonb_array_elements(value->'attention') x where x ? 'text' or x ? 'chatId' or x ? 'notes' or x ? 'messageId'),'attention includes metadata only') from result;
-- Acknowledgment moves uncertainty into a visible separate bucket, never into success.
select pg_temp.assert((r.value#>>'{backlog,acknowledgedResponseUncertainty}')::int=(b.value#>>'{backlog,acknowledgedResponseUncertainty}')::int,'initial uncertainty has no implicit human acknowledgment') from result r,baseline b;
select public.ambassadors_local_customer_reply_response_review('northline','manager_demo',(select id from incoming where label=2),0,'PRIVATE investigated outcome without provider proof.','outcome-review-'||(select id::text from incoming where label=2));
create temporary table acknowledged_result as select public.ambassadors_local_relationship_outcomes('northline','manager_demo') value;
select pg_temp.assert((a.value#>>'{backlog,responseAttention}')::int=(r.value#>>'{backlog,responseAttention}')::int-1 and (a.value#>>'{backlog,acknowledgedResponseUncertainty}')::int=(r.value#>>'{backlog,acknowledgedResponseUncertainty}')::int+1 and a.value->'support'=r.value->'support','acknowledgment splits backlog without inventing accepted outcomes') from acknowledged_result a,result r;
select pg_temp.assert(not exists(select 1 from jsonb_array_elements(value->'attention') x where x->>'kind'='operator_response' and x->>'referenceId'=(select id::text from incoming where label=2)) and value::text not like '%PRIVATE%','acknowledged uncertainty leaves actionable attention without leaking notes') from acknowledged_result;
-- Genuine later evidence removes reviewed uncertainty before the job reconciles.
select public.ambassadors_local_customer_reply_response_settle(r.id,s.owner,s.fence,'accepted','8902',null) from ambassadors_local_replies.responses r join ambassadors_local_replies.response_reservations s on s.response_id=r.id where r.reply_id=(select id from incoming where label=2);
create temporary table late_result as select public.ambassadors_local_relationship_outcomes('northline','manager_demo') value;
select pg_temp.assert((l.value#>>'{backlog,acknowledgedResponseUncertainty}')::int=(a.value#>>'{backlog,acknowledgedResponseUncertainty}')::int-1 and (l.value#>>'{backlog,responseAttention}')::int=(a.value#>>'{backlog,responseAttention}')::int and (l.value#>>'{support,operatorRepliesAccepted}')::int=(a.value#>>'{support,operatorRepliesAccepted}')::int+1,'late accepted proof removes both uncertainty buckets and records genuine acceptance') from late_result l,acknowledged_result a;
-- Disable sends and revoke the fixture contact: historical counts and backlog are unchanged.
update ambassadors_local_contacts.contacts set status='revoked' where customer_id=(select customer from fixture);
update public.customers set consented=false where id=(select customer from fixture);
select pg_temp.assert((public.ambassadors_local_relationship_outcomes('northline','manager_demo')-array['asOf','windowStart'])=(value-array['asOf','windowStart']),'feature/contact policy cannot erase historical outcomes') from late_result;
do $$ begin
  begin perform public.ambassadors_local_relationship_outcomes('northline','maya');raise exception 'Customer read staff outcomes';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_relationship_outcomes('other','operator_demo');raise exception 'Foreign workspace read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
end $$;
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_relationship_outcomes(text,text)','execute') and not has_function_privilege('authenticated','ambassadors_local_outcomes.accepted_workflows(text)','execute'),'staff RPC and shared proof helper service-only');
rollback;
select 'Relationship outcomes regression passed';
