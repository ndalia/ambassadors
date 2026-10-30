-- This fixture is installed only by the fresh disposable C36 verifier.
do $$ begin
  if current_database()<>'ambassadors_shipment_delay_test' or inet_server_addr() is distinct from '127.0.0.1'::inet
    or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;
end $$;
create or replace function public.delay_test_assert(ok boolean,label text) returns void language plpgsql as $$ begin
  if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;
end $$;
create or replace function public.delay_test_denied(statement text,expected text) returns void language plpgsql as $$ begin
  begin execute statement;exception when others then
    if sqlerrm=expected then return;end if;raise exception 'Expected %, got %',expected,sqlerrm;
  end;raise exception 'Expected denial: %',expected;
end $$;
create or replace function public.delay_test_order(label text,pref text default 'transactional') returns uuid language plpgsql as $$
declare customer text:='sd-'||label;run uuid:=gen_random_uuid();ord uuid:=gen_random_uuid();receipt uuid:=gen_random_uuid();chat text;previous_enabled boolean;begin
  select cfg.enabled into previous_enabled from ambassadors_local_workflow_jobs.config cfg where id;
  update ambassadors_local_workflow_jobs.config set enabled=false where id;
  chat:=(200000000+(select count(*) from public.customers))::text;
  insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(customer,'northline','Delay Customer','new','M',50000,true);
  insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference) values(customer,'northline','PRIVATE NOTE',7,'operator_demo',pref);
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
    values('northline',customer,repeat('b',64),chat,chat,'customer_linked','active',case when pref='proactive' then 'transactional_and_proactive' else 'transactional' end,1,clock_timestamp());
  insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(run,'northline',customer,'Delay fixture','customer','completed');
  insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
    values(ord,'northline',customer,'tee-black-01',run,1,3200,3200,'simulated_completed','delay-fixture-'||label);
  insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values(receipt,'northline',run,ord,'simulated_order',
    jsonb_build_object('id',receipt,'runId',run,'productId','tee-black-01','totalCents',3200));
  update ambassadors_local_workflow_jobs.config set enabled=previous_enabled where id;
  return ord;
end $$;
create or replace function public.delay_test_report(label text,p_key text default null) returns jsonb language sql as $$
  select public.ambassadors_local_recovery_case_report('northline','operator_demo',id,'PRIVATE carrier exception evidence',coalesce(p_key,'delay-report-'||label))
    from public.orders where idempotency_key='delay-fixture-'||label;
$$;
create or replace function public.delay_test_start(label text,p_owner uuid default '00000000-0000-4000-8000-000000000001') returns jsonb language plpgsql as $$
declare j ambassadors_local_workflow_jobs.jobs%rowtype;begin
  update ambassadors_local_workflow_jobs.jobs set state='running',lease_owner=p_owner,lease_until=clock_timestamp()+interval '120 seconds',fence=1,attempt=1
    where customer_id='sd-'||label and workflow_id='shipment_delay_update' returning * into j;
  return ambassadors_local_workflow_jobs.context(j);
end $$;
create or replace function public.delay_test_reserve(label text) returns jsonb language sql as $$
  select public.ambassadors_local_shipment_delay_delivery_reserve(j.id,j.lease_owner,j.fence,j.source_case_id,j.source_report_version,j.org_id,j.customer_id,
    'job-'||j.id::text||'-shipment-delay',repeat('f',64),encode(public.digest(c.chat_id,'sha256'),'hex'),repeat('b',64),j.contact_id,j.contact_revision,j.contact_purpose)
  from ambassadors_local_workflow_jobs.jobs j join ambassadors_local_contacts.contacts c on c.id=j.contact_id where j.customer_id='sd-'||label and j.workflow_id='shipment_delay_update';
$$;
create or replace function public.delay_test_settle(label text,p_status text default 'accepted',p_message text default '5001') returns jsonb language sql as $$
  select public.ambassadors_local_shipment_delay_delivery_settle(j.id,d.reservation_owner,d.reservation_fence,j.source_case_id,j.source_report_version,j.org_id,j.customer_id,
    d.idempotency_key,d.fingerprint,d.chat_hash,d.bot_digest,d.contact_id,d.contact_revision,d.contact_purpose,p_status,p_message,null)
  from ambassadors_local_workflow_jobs.jobs j join ambassadors_local_workflow_jobs.delay_deliveries d on d.job_id=j.id where j.customer_id='sd-'||label and j.workflow_id='shipment_delay_update';
$$;

begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
do $$ declare ord uuid;r jsonb;again jsonb;job jsonb;context jsonb;d jsonb;count_before bigint;label text;begin
  ord:=public.delay_test_order('happy');r:=public.delay_test_report('happy');
  perform public.delay_test_assert((select count(*)=1 from ambassadors_local_workflow_jobs.jobs where customer_id='sd-happy' and workflow_id='shipment_delay_update'),'one job');
  perform public.delay_test_assert((select source_report_version=1 and contact_purpose='transactional' and state='queued' from ambassadors_local_workflow_jobs.jobs where customer_id='sd-happy'),'transactional queued');
  perform public.delay_test_assert(public.delay_test_report('happy')=r,'exact report replay');
  perform public.delay_test_report('happy','different-report-key');
  perform public.delay_test_assert((select count(*)=1 from ambassadors_local_workflow_jobs.jobs where customer_id='sd-happy'),'different key existing case no enqueue');
  perform public.delay_test_assert(public.ambassadors_local_workflow_job_dispatch('northline','sd-happy',(r->'order'->>'receiptId')::uuid)->>'mode'='legacy','delay does not alter purchase dispatch');
  context:=public.ambassadors_local_workflow_jobs_claim('00000000-0000-4000-8000-000000000001');job:=context->'job';
  perform public.delay_test_assert(job->>'workflowId'='shipment_delay_update' and job->>'sourceReportVersion'='1','real claim delay branch');
  perform public.delay_test_assert(context->'data'->'delay'=jsonb_build_object('customerFirstName','Delay','originalProductName','Essential Rib Tee'),'minimal deterministic context');
  perform public.delay_test_assert(not(context->'data'->'delay' ? 'delayEvidence'),'private evidence excluded');
  perform public.ambassadors_local_workflow_job_guard((job->>'id')::uuid,(context->>'leaseOwner')::uuid,(context->>'fence')::bigint,'policy');
  context:=public.ambassadors_local_workflow_job_guard((job->>'id')::uuid,(context->>'leaseOwner')::uuid,(context->>'fence')::bigint,'delivery');
  d:=public.delay_test_reserve('happy');again:=public.delay_test_reserve('happy');
  perform public.delay_test_assert((d->>'newlyReserved')::boolean and not(again->>'newlyReserved')::boolean and d->>'id'=again->>'id','single reservation');
  context:=public.ambassadors_local_workflow_job_guard((job->>'id')::uuid,(context->>'leaseOwner')::uuid,(context->>'fence')::bigint,'delivery');
  perform public.delay_test_assert(context->'job'->>'state'='running','own sending reservation passes beforeEffect guard');
  perform public.delay_test_settle('happy');
  update ambassadors_local_context.profiles set message_preference='none' where customer_id='sd-happy';
  context:=public.ambassadors_local_workflow_job_guard((job->>'id')::uuid,(context->>'leaseOwner')::uuid,(context->>'fence')::bigint,'delivery');
  perform public.delay_test_assert(context->'job'->>'state'='accepted','accepted proof recovered before changed policy');
  perform public.delay_test_denied(format('update ambassadors_local_recovery.cases set delay_evidence=%L where id=%L','tampered original evidence',r->>'id'),'CONFLICT');
  update ambassadors_local_recovery.cases set version=version+3,updated_at=clock_timestamp() where id=(r->>'id')::uuid;
  perform public.delay_test_assert((select source_report_version=1 from ambassadors_local_workflow_jobs.jobs where customer_id='sd-happy'),'later case versions independent');
  foreach label in array array['none','withdrawn','disabled','missing-contact'] loop
    ord:=public.delay_test_order(label,case when label='none' then 'none' else 'transactional' end);
    if label='withdrawn' then update public.customers set consented=false where id='sd-'||label;
    elsif label='disabled' then update ambassadors_local_workflow_jobs.config set enabled=false;
    elsif label='missing-contact' then update ambassadors_local_contacts.contacts set status='revoked' where customer_id='sd-'||label;end if;
    perform public.delay_test_report(label);
    perform public.delay_test_assert((select state='skipped' from ambassadors_local_workflow_jobs.jobs where customer_id='sd-'||label),'policy exclusion persisted skipped job');
    update ambassadors_local_workflow_jobs.config set enabled=true;
  end loop;
  ord:=public.delay_test_order('later-contact');perform public.delay_test_report('later-contact');context:=public.delay_test_start('later-contact');
  update ambassadors_local_contacts.contacts set revision=2 where customer_id='sd-later-contact';
  perform public.delay_test_denied('select public.delay_test_reserve(''later-contact'')','CONSENT_REQUIRED');
  ord:=public.delay_test_order('later-bot');perform public.delay_test_report('later-bot');context:=public.delay_test_start('later-bot');
  update ambassadors_local_workflow_jobs.config set bot_digest=repeat('c',64);
  perform public.delay_test_denied('select public.delay_test_reserve(''later-bot'')','CONSENT_REQUIRED');
  update ambassadors_local_workflow_jobs.config set bot_digest=repeat('b',64);
  ord:=public.delay_test_order('late-accepted');perform public.delay_test_report('late-accepted');context:=public.delay_test_start('late-accepted');perform public.delay_test_reserve('late-accepted');
  update ambassadors_local_workflow_jobs.jobs set state='cancelled',fence=fence+1,lease_owner=null,lease_until=null where customer_id='sd-late-accepted';
  update public.customers set consented=false where id='sd-late-accepted';
  perform public.delay_test_assert(public.delay_test_settle('late-accepted')->>'status'='accepted','late accepted survives cancel and consent change');
  perform public.delay_test_assert((select state='cancelled' from ambassadors_local_workflow_jobs.jobs where customer_id='sd-late-accepted'),'settlement preserves wrapper state');
  ord:=public.delay_test_order('unknown');perform public.delay_test_report('unknown');context:=public.delay_test_start('unknown');perform public.delay_test_reserve('unknown');perform public.delay_test_settle('unknown','unknown',null);
  update ambassadors_local_workflow_jobs.jobs set lease_until=clock_timestamp()-interval '1 second' where customer_id='sd-unknown';
  perform public.ambassadors_local_workflow_jobs_claim('00000000-0000-4000-8000-000000000002');
  perform public.delay_test_assert((select state='needs_attention' from ambassadors_local_workflow_jobs.jobs where customer_id='sd-unknown'),'unknown blocks replay');
  perform public.delay_test_assert((select count(*)=1 from ambassadors_local_workflow_jobs.delay_deliveries where customer_id='sd-unknown'),'unknown one reservation');
  perform public.delay_test_assert(not has_function_privilege('anon','public.ambassadors_local_shipment_delay_delivery_reserve(uuid,uuid,bigint,uuid,integer,text,text,text,text,text,text,uuid,integer,text)','execute'),'anon denied');
  perform public.delay_test_assert(not has_table_privilege('authenticated','ambassadors_local_workflow_jobs.delay_deliveries','select'),'private delivery ACL');
end $$;
rollback;
create or replace function public.delay_test_fail_event() returns trigger language plpgsql as $$ begin
  if exists(select 1 from ambassadors_local_workflow_jobs.jobs where id=new.job_id and customer_id='sd-atomic') then raise exception 'TEST_JOB_EVENT_FAILURE';end if;
  return new;
end $$;
begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
create trigger delay_test_atomic_failure before insert on ambassadors_local_workflow_jobs.events for each row execute function public.delay_test_fail_event();
do $$ declare ord uuid;before_events bigint;j ambassadors_local_workflow_jobs.jobs%rowtype;report jsonb;incoming jsonb;response jsonb;claim jsonb;chat text;begin
  ord:=public.delay_test_order('atomic');select count(*) into before_events from public.agent_events;
  perform public.delay_test_denied('select public.delay_test_report(''atomic'')','TEST_JOB_EVENT_FAILURE');
  perform public.delay_test_assert(not exists(select 1 from ambassadors_local_recovery.cases where customer_id='sd-atomic'),'failed job event rolls back case');
  perform public.delay_test_assert(not exists(select 1 from ambassadors_local_workflow_jobs.jobs where customer_id='sd-atomic'),'failed job event rolls back job');
  perform public.delay_test_assert(not exists(select 1 from public.mutation_receipts where action='recovery_report' and idempotency_key='delay-report-atomic'),'failed report no receipt');
  perform public.delay_test_assert((select count(*)=before_events from public.agent_events),'failed report no audit event');
  ord:=public.delay_test_order('source-null');report:=public.delay_test_report('source-null');
  begin
    update ambassadors_local_workflow_jobs.jobs set source_report_version=null where customer_id='sd-source-null';
    raise exception 'Expected report version constraint';
  exception when check_violation then null;end;
  select * into j from ambassadors_local_workflow_jobs.jobs where customer_id='sd-source-null';j.source_report_version:=null;
  perform public.delay_test_assert(ambassadors_local_workflow_jobs.delay_source_valid(j) is false,'NULL report version source fails closed');
  update ambassadors_local_workflow_jobs.jobs set state='skipped' where customer_id='sd-source-null';
  ord:=public.delay_test_order('reply');report:=public.delay_test_report('reply');perform public.delay_test_start('reply');perform public.delay_test_reserve('reply');perform public.delay_test_settle('reply');
  update ambassadors_local_workflow_jobs.jobs set state='cancelled',lease_owner=null,lease_until=null,fence=fence+1 where customer_id='sd-reply';
  select chat_id into chat from ambassadors_local_contacts.contacts where customer_id='sd-reply';
  incoming:=public.ambassadors_local_customer_reply_intake(repeat('b',64),9001,chat,chat,'6001','5001',true,true,'Thank you for the order update.');
  perform public.delay_test_assert(incoming->>'disposition'='accepted','reply attributed after wrapper cancellation');
  perform public.delay_test_assert((select source_kind='shipment_delay_update' and reference_id=report->>'id' from ambassadors_local_replies.replies where id=(incoming->>'replyId')::uuid),'exact delay source');
  response:=public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',(incoming->>'replyId')::uuid,1,'We will keep you updated.','delay-operator-response',repeat('b',64));
  claim:=public.ambassadors_local_customer_reply_response_claim('00000000-0000-4000-8000-000000000003');
  perform public.delay_test_assert(claim->>'replyMessageId'='6001' and claim->'response'->>'customerId'='sd-reply','operator response preserves incoming thread');
  perform public.ambassadors_local_customer_reply_response_reserve((response->>'id')::uuid,(claim->>'owner')::uuid,(claim->>'fence')::bigint);
  perform public.ambassadors_local_customer_reply_response_settle((response->>'id')::uuid,(claim->>'owner')::uuid,(claim->>'fence')::bigint,'accepted','7001',null);
  incoming:=public.ambassadors_local_customer_reply_intake(repeat('b',64),9002,chat,chat,'6002','7001',true,true,'That works, thanks.');
  perform public.delay_test_assert(incoming->>'disposition'='accepted','operator acknowledgment reply attributed');
  update ambassadors_local_contacts.contacts set revision=revision+1 where customer_id='sd-reply';
  incoming:=public.ambassadors_local_customer_reply_intake(repeat('b',64),9003,chat,chat,'6003','5001',true,true,'Old contact reply.');
  perform public.delay_test_assert(incoming->>'reason'='CONTACT_NOT_CURRENT','current contact required');
end $$;
rollback;
begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
do $$ declare ord uuid;r jsonb;offer jsonb;decision jsonb;context jsonb;contact ambassadors_local_contacts.contacts%rowtype;receipt uuid;confirmation jsonb;followup jsonb;begin
  ord:=public.delay_test_order('promotion-boundary');r:=public.delay_test_report('promotion-boundary');
  offer:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',(r->>'id')::uuid,'denim-black-01',1,'delay-promo-propose');
  decision:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',(offer->'offer'->>'id')::uuid,'approve',1,'Existing goodwill policy approved.','delay-promo-approve');
  perform public.delay_test_assert((select state='queued' and source_report_version=1 from ambassadors_local_workflow_jobs.jobs where customer_id='sd-promotion-boundary' and workflow_id='shipment_delay_update'),'offer transition preserves original delay job');
  perform public.delay_test_assert((select state='skipped' from ambassadors_local_workflow_jobs.jobs where customer_id='sd-promotion-boundary' and workflow_id='shipment_recovery_offer'),'promotion remains proactive only');
  context:=public.delay_test_start('promotion-boundary');perform public.delay_test_reserve('promotion-boundary');
  perform public.delay_test_assert((select version=3 from ambassadors_local_recovery.cases where id=(r->>'id')::uuid),'normal propose/approve case transitions allowed');
  select * into contact from ambassadors_local_contacts.contacts where customer_id='sd-promotion-boundary';
  select id into receipt from public.action_receipts where order_id=ord;
  update ambassadors_local_workflows.rules set enabled=true where id in ('purchase_confirmation','personalized_followup');
  confirmation:=public.ambassadors_local_workflow_reserve('northline','sd-promotion-boundary','purchase_confirmation',receipt,encode(public.digest(contact.chat_id,'sha256'),'hex'),contact.id,contact.revision,contact.purpose);
  perform public.delay_test_assert(confirmation->>'status'='sending' and public.ambassadors_local_workflow_authorize('northline','sd-promotion-boundary',(confirmation->>'id')::uuid),'existing purchase confirmation transactional path');
  followup:=public.ambassadors_local_workflow_reserve('northline','sd-promotion-boundary','personalized_followup',receipt,encode(public.digest(contact.chat_id,'sha256'),'hex'),contact.id,contact.revision,contact.purpose);
  perform public.delay_test_assert(followup->>'status'='skipped','existing personalized follow-up remains proactive');
  ord:=public.delay_test_order('proactive','proactive');perform public.delay_test_report('proactive');perform public.delay_test_start('proactive');
  perform public.delay_test_assert(public.delay_test_reserve('proactive')->>'status'='sending','proactive contact also permits order update');
end $$;
rollback;
