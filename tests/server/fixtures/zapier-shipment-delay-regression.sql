-- Helpers and fixtures live only in the disposable C38 database.
do $$ begin
 if current_database()<>'ambassadors_zapier_delay_test' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;
end $$;
create or replace function public.md_test_assert(ok boolean,label text) returns void language plpgsql as $$ begin
 if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;
end $$;
create or replace function public.md_test_denied(statement text,expected text) returns void language plpgsql as $$ begin
 begin execute statement;exception when others then if sqlerrm=expected then return;end if;raise exception 'Expected %, got %',expected,sqlerrm;end;
 raise exception 'Expected denial: %',expected;
end $$;
create or replace function public.md_test_customer(label text,pref text default 'transactional') returns text language plpgsql as $$
declare customer text:='md-'||label;chat text;begin
 chat:=(300000000+(select count(*) from public.customers))::text;
 insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(customer,'northline','Merchant Customer','new','M',50000,true);
 insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference) values(customer,'northline','PRIVATE NOTE',7,'operator_demo',pref);
 insert into public.customer_agents(org_id,customer_id,brain_revision) values('northline',customer,5);
 insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
  values('northline',customer,repeat('b',64),chat,chat,'customer_linked','active',case when pref='proactive' then 'transactional_and_proactive' else 'transactional' end,1,clock_timestamp());
 return customer;
end $$;
create or replace function public.md_test_purchase(label text,p_at timestamptz default clock_timestamp()-interval '2 hours') returns jsonb language sql as $$
 select public.ambassadors_local_zapier_order_event('northline','purchase-event-'||label,'md-order-'||label,'md-'||label,'tee-black-01',1,3200,'USD',p_at,true,repeat('b',64));
$$;
create or replace function public.md_test_delay(label text,event_suffix text default 'first',delay_offset interval default interval '1 hour',transport boolean default true) returns jsonb language sql as $$
 select public.ambassadors_local_zapier_shipment_delay_event('northline','delay-event-'||label||'-'||event_suffix,'md-order-'||label,occurred_at+delay_offset,transport,repeat('b',64))
  from ambassadors_local_merchant.facts where org_id='northline' and external_order_id='md-order-'||label;
$$;
create or replace function public.md_test_start(label text) returns jsonb language plpgsql as $$ declare n ambassadors_local_merchant.notifications%rowtype;begin
 update ambassadors_local_merchant.notifications set state='running',owner='00000000-0000-4000-8000-000000000001',fence=1,attempt=1,lease_until=clock_timestamp()+interval '120 seconds'
  where customer_id='md-'||label and workflow_id='shipment_delay_update' returning * into n;
 return ambassadors_local_merchant.claim_dto(n,n.owner);
end $$;
create or replace function public.md_test_reserve(label text) returns jsonb language sql as $$
 select public.ambassadors_local_merchant_order_confirmation_reserve(id,owner,fence) from ambassadors_local_merchant.notifications where customer_id='md-'||label and workflow_id='shipment_delay_update';
$$;
create or replace function public.md_test_settle(label text,p_status text default 'accepted',p_message text default '5001') returns jsonb language sql as $$
 select public.ambassadors_local_merchant_order_confirmation_settle(n.id,q.owner,q.fence,q.id,p_status,p_message,case when p_status='unknown' then 'PROVIDER_OUTCOME_UNKNOWN' when p_status='failed' then 'PROVIDER_REJECTED' end)
 from ambassadors_local_merchant.notifications n join ambassadors_local_merchant.reservations q on q.notification_id=n.id where n.customer_id='md-'||label and n.workflow_id='shipment_delay_update';
$$;
create or replace function public.md_test_domain_fingerprint() returns jsonb language sql as $$ select jsonb_build_array(
 (select jsonb_agg(to_jsonb(r) order by id) from public.customers r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.customer_agents r),
 (select jsonb_agg(to_jsonb(r) order by customer_id) from ambassadors_local_context.profiles r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.agent_memory_consents r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.agent_memories r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.agent_tasks r),
 (select jsonb_agg(to_jsonb(r) order by id) from ambassadors_local_reasoning.receipts r),
 (select jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text) from ambassadors_local_feedback.revisions r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.orders r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.agent_runs r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.action_receipts r),
 (select jsonb_agg(to_jsonb(r) order by id) from public.demo_consents r),
 (select jsonb_agg(to_jsonb(r) order by id) from ambassadors_local_recovery.cases r),
 (select jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text) from public.inventory r),
 (select jsonb_agg(to_jsonb(r) order by id) from ambassadors_local_merchant.facts r),
 (select jsonb_agg(to_jsonb(r) order by id) from ambassadors_local_merchant.events r)
);$$;

begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
update ambassadors_local_workflows.rules set enabled=true;
do $$ declare purchase jsonb;r jsonb;again jsonb;source jsonb;before jsonb;context jsonb;incoming jsonb;response jsonb;claim jsonb;chat text;label text;at_time timestamptz;deadline timestamptz;begin
 before:=public.md_test_domain_fingerprint();
 perform public.md_test_assert(public.ambassadors_local_zapier_shipment_delay_event('northline','missing-fact-event','missing-order',clock_timestamp(),true,repeat('b',64)) is null,'missing fact retryable NULL');
 perform public.md_test_assert(public.md_test_domain_fingerprint()=before and not exists(select 1 from ambassadors_local_merchant.delay_events),'missing fact writes nothing');
 perform public.md_test_customer('happy');purchase:=public.md_test_purchase('happy');before:=public.md_test_domain_fingerprint();
 r:=public.md_test_delay('happy');
 perform public.md_test_assert(r->>'status'='recorded' and r->>'reason' is null and r->>'delayId' is not null and r->>'notificationId' is not null,'recorded receipt shape');
 perform public.md_test_assert(public.md_test_domain_fingerprint()=before,'delay leaves domain/purchase state unchanged');
 perform public.md_test_assert((r->>'expiresAt')::timestamptz=(r->>'occurredAt')::timestamptz+interval '24 hours','fixed 24-hour deadline');
 perform public.md_test_assert((select state='queued' and brain_revision=0 and feedback_revision=0 and memory_consent_id is null from ambassadors_local_merchant.notifications where id=(r->>'notificationId')::uuid),'transactional queued with neutral rec state');
 again:=public.md_test_delay('happy');perform public.md_test_assert(again=r,'exact replay');
 set local timezone='America/New_York';again:=public.md_test_delay('happy');set local timezone='UTC';
 perform public.md_test_assert(again=r,'UTC millisecond fingerprint replay');
 again:=public.md_test_delay('happy','duplicate');
 perform public.md_test_assert(again->>'status'='duplicate_delay' and again->>'reason' is null and again->>'notificationId'=r->>'notificationId' and (again->>'expiresAt')::timestamptz=(r->>'expiresAt')::timestamptz,'new id same delay no renewal');
 again:=public.md_test_delay('happy','changed',interval '61 minutes');
 perform public.md_test_assert(again->>'reason'='DELAY_SCOPE_CHANGED' and again->>'delayId' is null and again->>'notificationId' is null and again->>'expiresAt' is null,'changed delay scope conflict');
 perform public.md_test_denied('select public.md_test_delay(''happy'',''first'',interval ''62 minutes'')','CONFLICT');
 again:=public.md_test_purchase('happy',(purchase->>'occurredAt')::timestamptz);
 perform public.md_test_assert(again=purchase and jsonb_array_length(again->'notificationIds')=2,'purchase replay stable after delay');
 again:=public.ambassadors_local_zapier_order_event('northline','purchase-duplicate-happy','md-order-happy','md-happy','tee-black-01',1,3200,'USD',(purchase->>'occurredAt')::timestamptz,true,repeat('b',64));
 perform public.md_test_assert(again->>'status'='duplicate_order' and jsonb_array_length(again->'notificationIds')=2,'different purchase event still max two ids');
 source:=public.ambassadors_local_merchant_order_source('northline','operator_demo','md-happy');
 perform public.md_test_assert(jsonb_array_length(source->'shipmentDelays'->'delays')=1 and jsonb_array_length(source->'shipmentDelays'->'receipts')=3,'staff delay source');
 context:=public.md_test_start('happy');perform public.md_test_assert(context->'delay'->>'id'=r->>'delayId' and context->'notification'->>'sourceDelayId'=r->>'delayId','claim source bound');
 context:=public.md_test_reserve('happy');perform public.md_test_assert((context->>'newlyReserved')::boolean,'new reservation');
 context:=public.ambassadors_local_merchant_order_guard((context->'notification'->>'id')::uuid,(context->>'owner')::uuid,(context->>'fence')::bigint);
 perform public.md_test_assert(context->'notification'->>'state'='running','same attempt before-effect guard');
 perform public.md_test_settle('happy');
 update ambassadors_local_context.profiles set message_preference='none' where customer_id='md-happy';
 context:=public.ambassadors_local_merchant_order_guard((context->'notification'->>'id')::uuid,(context->>'owner')::uuid,(context->>'fence')::bigint);
 perform public.md_test_assert(context->'notification'->>'state'='accepted','accepted proof before changed policy');
 foreach label in array array['future','before','stale','none','disabled'] loop
  perform public.md_test_customer(label,case when label='none' then 'none' else 'transactional' end);
  purchase:=public.md_test_purchase(label,case when label='stale' then clock_timestamp()-interval '3 days' else clock_timestamp()-interval '2 hours' end);
  if label='future' then again:=public.md_test_delay(label,'first',interval '3 hours');
  elsif label='before' then again:=public.md_test_delay(label,'first',interval '-1 second');
  elsif label='disabled' then again:=public.md_test_delay(label,'first',interval '1 hour',false);
  else again:=public.md_test_delay(label);end if;
  if label in ('future','before') then
   perform public.md_test_assert(again->>'status'='conflict' and again->>'reason'=case when label='future' then 'EVENT_TIME_IN_FUTURE' else 'DELAY_BEFORE_PURCHASE' end
    and again->>'delayId' is null and again->>'notificationId' is null and again->>'expiresAt' is null,'timing conflict receipt');
  else perform public.md_test_assert((select state='skipped' and reason_code=case label when 'stale' then 'REQUEST_EXPIRED' when 'none' then 'MESSAGING_DISABLED' else 'TRANSPORT_DISABLED' end from ambassadors_local_merchant.notifications where id=(again->>'notificationId')::uuid),'policy decision visible');end if;
 end loop;
 perform public.md_test_customer('reply');perform public.md_test_purchase('reply');r:=public.md_test_delay('reply');perform public.md_test_start('reply');perform public.md_test_reserve('reply');perform public.md_test_settle('reply');
 update ambassadors_local_merchant.notifications set state='cancelled',owner=null,lease_until=null,fence=fence+1 where id=(r->>'notificationId')::uuid;
 select chat_id into chat from ambassadors_local_contacts.contacts where customer_id='md-reply';
 incoming:=public.ambassadors_local_customer_reply_intake(repeat('b',64),9301,chat,chat,'6301','5001',true,true,'Thanks for the shipment update.');
 perform public.md_test_assert(incoming->>'disposition'='accepted','delay reply after wrapper cancellation');
 perform public.md_test_assert((select source_kind='merchant_shipment_delay_update' and reference_id=r->>'delayId' from ambassadors_local_replies.replies where id=(incoming->>'replyId')::uuid),'reply logical delay source');
 response:=public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',(incoming->>'replyId')::uuid,1,'We will keep you updated.','merchant-delay-operator-response',repeat('b',64));
 claim:=public.ambassadors_local_customer_reply_response_claim('00000000-0000-4000-8000-000000000003');
 perform public.md_test_assert(claim->>'replyMessageId'='6301' and claim->'response'->>'customerId'='md-reply','operator response exact thread');
 perform public.ambassadors_local_customer_reply_response_reserve((response->>'id')::uuid,(claim->>'owner')::uuid,(claim->>'fence')::bigint);
 perform public.ambassadors_local_customer_reply_response_settle((response->>'id')::uuid,(claim->>'owner')::uuid,(claim->>'fence')::bigint,'accepted','7301',null);
 incoming:=public.ambassadors_local_customer_reply_intake(repeat('b',64),9302,chat,chat,'6302','7301',true,true,'That works, thanks.');
 perform public.md_test_assert(incoming->>'disposition'='accepted','operator acknowledgment reply');
 perform public.md_test_assert(not has_function_privilege('anon','public.ambassadors_local_zapier_shipment_delay_event(text,text,text,timestamptz,boolean,text)','execute'),'anon ingestion denied');
 perform public.md_test_assert(not has_table_privilege('authenticated','ambassadors_local_merchant.delays','select'),'private delay ACL');
 perform public.md_test_assert(not has_table_privilege('service_role','ambassadors_local_merchant.delay_events','update'),'immutable event ACL');
end $$;
rollback;
create or replace function public.md_test_fail_audit() returns trigger language plpgsql as $$ begin
 if new.event_type='merchant_shipment_delay_ingested' and new.redacted_data->>'customerId'='md-atomic' then raise exception 'TEST_DELAY_AUDIT_FAILURE';end if;
 return new;
end $$;
begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
update ambassadors_local_workflows.rules set enabled=true;
create trigger md_test_atomic_failure before insert on public.agent_events for each row execute function public.md_test_fail_audit();
do $$ declare r jsonb;context jsonb;n ambassadors_local_merchant.notifications%rowtype;before jsonb;label text;purchase jsonb;begin
 perform public.md_test_customer('atomic');perform public.md_test_purchase('atomic');before:=public.md_test_domain_fingerprint();
 perform public.md_test_denied('select public.md_test_delay(''atomic'')','TEST_DELAY_AUDIT_FAILURE');
 perform public.md_test_assert(public.md_test_domain_fingerprint()=before,'failed ingest domain unchanged');
 perform public.md_test_assert(not exists(select 1 from ambassadors_local_merchant.delays where customer_id='md-atomic')
  and not exists(select 1 from ambassadors_local_merchant.delay_events where customer_id='md-atomic')
  and not exists(select 1 from ambassadors_local_merchant.notifications where customer_id='md-atomic' and workflow_id='shipment_delay_update'),'atomic audit rollback');
 foreach label in array array['contact','preference','bot','late-cancel','unknown'] loop
  perform public.md_test_customer(label);perform public.md_test_purchase(label);r:=public.md_test_delay(label);context:=public.md_test_start(label);
  if label='contact' then update ambassadors_local_contacts.contacts set revision=revision+1 where customer_id='md-contact';
  elsif label='preference' then update ambassadors_local_context.profiles set message_preference='none' where customer_id='md-preference';
  elsif label='bot' then update ambassadors_local_workflow_jobs.config set bot_digest=repeat('c',64);end if;
  context:=public.md_test_reserve(label);
  if label in ('contact','preference','bot') then
   perform public.md_test_assert(not(context->>'newlyReserved')::boolean and context->'notification'->>'state'='skipped','current policy prevents reservation');
  else
   perform public.md_test_assert((context->>'newlyReserved')::boolean,'reservation starts once');
   if label='late-cancel' then
    update ambassadors_local_merchant.notifications set state='cancelled',fence=fence+1,owner=null,lease_until=null where id=(r->>'notificationId')::uuid;
    update public.customers set consented=false where id='md-late-cancel';perform public.md_test_settle(label);
    select * into n from ambassadors_local_merchant.notifications where id=(r->>'notificationId')::uuid;
    perform public.md_test_assert(n.state='cancelled' and ambassadors_local_merchant.delivery_proven(n),'late acceptance retained after cancellation');
   else
    perform public.md_test_settle(label,'unknown',null);context:=public.md_test_reserve(label);
    perform public.md_test_assert(not(context->>'newlyReserved')::boolean,'existing unknown reservation never authorizes send');
    update ambassadors_local_merchant.notifications set lease_until=clock_timestamp()-interval '1 second' where id=(r->>'notificationId')::uuid;
    perform public.ambassadors_local_merchant_order_claim('00000000-0000-4000-8000-000000000004');
    perform public.md_test_assert((select state='needs_attention' from ambassadors_local_merchant.notifications where id=(r->>'notificationId')::uuid),'unknown outcome requires attention');
   end if;
  end if;
  update ambassadors_local_workflow_jobs.config set bot_digest=repeat('b',64);
 end loop;
 perform public.md_test_customer('late-deadline');purchase:=public.md_test_purchase('late-deadline',clock_timestamp()-interval '25 hours');
 r:=public.ambassadors_local_zapier_shipment_delay_event('northline','delay-event-late-deadline','md-order-late-deadline',clock_timestamp()-interval '24 hours'+interval '1 second',true,repeat('b',64));
 perform public.md_test_start('late-deadline');context:=public.md_test_reserve('late-deadline');
 perform public.md_test_assert((context->>'newlyReserved')::boolean,'reserve before original deadline');
 perform pg_sleep(1.1);
 update public.customers set consented=false where id='md-late-deadline';
 update ambassadors_local_merchant.notifications set state='needs_attention',reason_code='PROVIDER_OUTCOME_UNKNOWN',owner=null,lease_until=null,fence=fence+1 where id=(r->>'notificationId')::uuid;
 perform public.md_test_settle('late-deadline');
 perform public.ambassadors_local_merchant_order_claim('00000000-0000-4000-8000-000000000005');
 perform public.md_test_assert((select state='accepted' from ambassadors_local_merchant.notifications where id=(r->>'notificationId')::uuid),'late accepted evidence before expired/withdrawn policy');
 perform public.md_test_denied(format('update ambassadors_local_merchant.delays set expires_at=expires_at+interval ''1 hour'' where id=%L',r->>'delayId'),'CONFLICT');
 perform public.md_test_denied(format('update ambassadors_local_merchant.notifications set expires_at=expires_at+interval ''1 hour'' where id=%L',r->>'notificationId'),'IMMUTABLE_MERCHANT_NOTIFICATION_SOURCE');
 perform public.md_test_customer('null-source');purchase:=public.md_test_purchase('null-source');
 begin
  insert into ambassadors_local_merchant.notifications(org_id,customer_id,purchase_fact_id,workflow_id,feedback_revision,brain_revision,expires_at)
   values('northline','md-null-source',(purchase->>'purchaseFactId')::uuid,'shipment_delay_update',0,0,clock_timestamp()+interval '1 hour');
  raise exception 'Expected mandatory source constraint';
 exception when check_violation then null;end;
end $$;
rollback;
begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
update ambassadors_local_workflows.rules set enabled=true;
do $$ declare i integer;customer text;purchase jsonb;delay jsonb;source jsonb;at_time timestamptz;before_brain bigint;begin
 customer:=public.md_test_customer('bounded');
 for i in 1..25 loop
  at_time:=date_trunc('milliseconds',clock_timestamp()-interval '2 hours');
  purchase:=public.ambassadors_local_zapier_order_event('northline','bounded-purchase-'||i,'bounded-order-'||i,customer,'tee-black-01',1,3200,'USD',at_time,true,repeat('b',64));
  select brain_revision into before_brain from public.customer_agents where customer_id=customer;
  delay:=public.ambassadors_local_zapier_shipment_delay_event('northline','bounded-delay-'||i,'bounded-order-'||i,at_time+interval '1 hour',true,repeat('b',64));
  perform public.md_test_assert((select brain_revision=before_brain from public.customer_agents where customer_id=customer),'delay does not increment brain');
 end loop;
 source:=public.ambassadors_local_merchant_order_source('northline','operator_demo',customer);
 perform public.md_test_assert(jsonb_array_length(source->'purchases')=20 and jsonb_array_length(source->'receipts')=20 and jsonb_array_length(source->'notifications')=40,'existing staff list bounds retained');
 perform public.md_test_assert(jsonb_array_length(source->'shipmentDelays'->'delays')=20 and jsonb_array_length(source->'shipmentDelays'->'receipts')=20,'independent delay bounds');
end $$;
rollback;
