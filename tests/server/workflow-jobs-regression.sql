-- All fixtures, configuration changes, and destructive-reset checks roll back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong local workflow test database'; end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label; end if; end $$;
create function pg_temp.purchase() returns uuid language plpgsql as $$
declare run uuid:=gen_random_uuid();ord uuid:=gen_random_uuid();receipt uuid:=gen_random_uuid(); begin
  insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(run,'northline','maya','workflow rollback regression','customer','running');
  insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
    values(ord,'northline','maya','tee-black-01',run,1,3200,3200,'simulated_completed','workflow-regression-'||ord);
  insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values(receipt,'northline',run,ord,'simulated_order',jsonb_build_object('id',receipt,'runId',run,'productId','tee-black-01','totalCents',3200));
  return receipt;
end $$;
create temporary table proof(label text primary key,id uuid);
-- Isolate pre-existing local history inside this rollback-only transaction. The live
-- database may contain accepted demo jobs from an earlier run.
delete from ambassadors_local_workflow_jobs.events;
delete from ambassadors_local_workflow_jobs.jobs;
delete from ambassadors_local_workflow_jobs.dispatches;
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision,verified_at)
  values('northline','maya',repeat('a',64),'987654321','shared_demo','active','transactional_and_proactive',1,clock_timestamp())
  on conflict(org_id,customer_id) do update set bot_digest=excluded.bot_digest,chat_id=excluded.chat_id,mode=excluded.mode,status=excluded.status,
    purpose=excluded.purpose,revision=ambassadors_local_contacts.contacts.revision+1,verified_at=excluded.verified_at,updated_at=clock_timestamp();
insert into ambassadors_local_context.profiles(customer_id,org_id,source,message_preference)
  values('maya','northline','workflow-regression','proactive')
  on conflict(customer_id) do update set message_preference='proactive';
update ambassadors_local_workflow_jobs.config set enabled=false,bot_digest=repeat('a',64);
insert into proof values('legacy',pg_temp.purchase());
select pg_temp.assert((select mode='legacy' from ambassadors_local_workflow_jobs.dispatches where source_receipt_id=(select id from proof where label='legacy')),'disabled records permanent legacy choice');
update ambassadors_local_workflow_jobs.config set enabled=true;
select pg_temp.assert((public.ambassadors_local_workflow_job_dispatch('northline','maya',(select id from proof where label='legacy'))->>'mode')='legacy','reenable preserves old dispatch');
select pg_temp.assert(not exists(select 1 from ambassadors_local_workflow_jobs.jobs),'no historical backfill');
insert into proof values('active',pg_temp.purchase());
select pg_temp.assert((select count(*)=2 and count(contact_id)=2 and count(contact_revision)=2 and count(contact_purpose)=2
  from ambassadors_local_workflow_jobs.jobs where source_receipt_id=(select id from proof where label='active')),'two contact-bound atomic jobs despite run not completed yet');
select pg_temp.assert((public.ambassadors_local_workflow_job_dispatch('northline','maya',(select id from proof where label='active'))->'jobs') @> '[{"workflowId":"purchase_confirmation"},{"workflowId":"personalized_followup"}]','dispatch returns saved jobs');
update ambassadors_local_workflow_jobs.config set enabled=false;
select pg_temp.assert((public.ambassadors_local_workflow_job_dispatch('northline','maya',(select id from proof where label='active'))->>'mode')='durable','disabled flag cannot steal durable receipt');
update ambassadors_local_workflow_jobs.config set enabled=true;
update ambassadors_local_workflow_jobs.jobs set state='cancelled';
update ambassadors_local_workflows.rules set enabled=false;
insert into proof values('disabled',pg_temp.purchase());
update ambassadors_local_workflows.rules set enabled=true;
select pg_temp.assert((select count(*)=2 from ambassadors_local_workflow_jobs.jobs where source_receipt_id=(select id from proof where label='disabled') and state='skipped' and reason_code='WORKFLOW_DISABLED'),'disabled decision immutable');
select pg_temp.assert(public.ambassadors_local_workflow_jobs_claim(gen_random_uuid()) is null,'reenable never queues skipped purchases');
-- Queue ordering prioritizes transactional confirmation over an older marketing follow-up.
do $$ declare receipt uuid:=pg_temp.purchase();claimed jsonb; begin
  update ambassadors_local_workflow_jobs.jobs set created_at=clock_timestamp()-interval '1 hour' where source_receipt_id=receipt and workflow_id='personalized_followup';
  claimed:=public.ambassadors_local_workflow_jobs_claim(gen_random_uuid());
  perform pg_temp.assert(claimed->'job'->>'workflowId'='purchase_confirmation','transactional confirmation precedes older marketing');
  update ambassadors_local_workflow_jobs.jobs set state='cancelled' where source_receipt_id=receipt;
end $$;
-- Contact policy is captured at event time and never expanded on reenabling outreach.
do $$ declare receipt uuid; begin
  insert into ambassadors_local_context.profiles(customer_id,org_id,source,message_preference) values('maya','northline','workflow-regression','transactional') on conflict(customer_id) do update set message_preference='transactional';
  receipt:=pg_temp.purchase();
  perform pg_temp.assert((select state='skipped' and reason_code='CONTACT_POLICY' from ambassadors_local_workflow_jobs.jobs where source_receipt_id=receipt and workflow_id='personalized_followup'),'transactional purchase skips promotional workflow');
  perform pg_temp.assert((select state='queued' from ambassadors_local_workflow_jobs.jobs where source_receipt_id=receipt and workflow_id='purchase_confirmation'),'transactional confirmation remains eligible');
  update ambassadors_local_workflow_jobs.jobs set state='cancelled' where source_receipt_id=receipt and state='queued';
  update ambassadors_local_context.profiles set message_preference='none' where org_id='northline' and customer_id='maya';
  receipt:=pg_temp.purchase();
  perform pg_temp.assert((select count(*)=2 from ambassadors_local_workflow_jobs.jobs where source_receipt_id=receipt and state='skipped' and reason_code='CONTACT_POLICY'),'none excludes both workflows');
  update ambassadors_local_context.profiles set message_preference='proactive' where org_id='northline' and customer_id='maya';
end $$;
-- Cross-tenant/role denial and manager-only controls.
do $$ begin
  begin perform public.ambassadors_local_workflow_jobs_list('other','manager_demo'); raise exception 'unexpected authorization'; exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  begin perform public.ambassadors_local_workflow_job_control('northline','operator_demo',(select id from ambassadors_local_workflow_jobs.jobs limit 1),'cancel',1,'workflow-control-denied'); raise exception 'unexpected authorization'; exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
end $$;
-- Ready model settlement happened, then worker died before its job checkpoint.
do $$
declare receipt uuid:=pg_temp.purchase();j ambassadors_local_workflow_jobs.jobs%rowtype;agent uuid;task uuid:=gen_random_uuid();reasoning uuid:=gen_random_uuid();brain bigint;claimed jsonb;owner uuid:=gen_random_uuid();old_fence bigint;
begin
  select id,brain_revision into agent,brain from public.customer_agents where org_id='northline' and customer_id='maya';
  insert into public.agent_tasks(id,org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,checkpoint_json,receipt_json,idempotency_key)
    values(task,'northline',agent,'maya','prepare_recommendations','input_required',2,brain,'{"step":"proposals_ready"}','{}','workflow-regression-'||task);
  select * into j from ambassadors_local_workflow_jobs.jobs where source_receipt_id=receipt and workflow_id='personalized_followup';
  update ambassadors_local_workflow_jobs.jobs set state='cancelled' where source_receipt_id=receipt and workflow_id='purchase_confirmation';
  update ambassadors_local_workflow_jobs.jobs set state='running',step='reasoning',model_started=true,effect_inflight=true,lease_owner=owner,lease_until=clock_timestamp()-interval '1 second',fence=1,
    checkpoint_data=jsonb_build_object('taskId',task,'taskVersion',2) where id=j.id;
  insert into ambassadors_local_reasoning.receipts(id,org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status,result_json)
    values(reasoning,'northline','maya',task,2,brain,'job-'||j.id||'-reasoning',repeat('a',64),'ready','{"message":"model fixture","summary":"fixture"}');
  claimed:=public.ambassadors_local_workflow_jobs_claim(gen_random_uuid());
  perform pg_temp.assert(claimed->'job'->>'id'=j.id::text and claimed->'data'->>'reasoningReady'='true' and claimed->'data'->>'reasoningReceiptId'=reasoning::text,'ready model reconciles without regeneration');
  begin perform public.ambassadors_local_workflow_job_guard(j.id,owner,1); raise exception 'stale owner accepted'; exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  update ambassadors_local_workflow_jobs.jobs set state='cancelled' where id=j.id;
end $$;
-- Verified exact required child receipts recover acceptance; arbitrary extra children never substitute.
do $$
declare receipt uuid:=pg_temp.purchase();j ambassadors_local_workflow_jobs.jobs%rowtype;parent uuid:=gen_random_uuid();task uuid:=gen_random_uuid();reasoning uuid:=gen_random_uuid();agent uuid;brain bigint;data jsonb;
begin
  select id,brain_revision into agent,brain from public.customer_agents where org_id='northline' and customer_id='maya';
  insert into public.agent_tasks(id,org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,checkpoint_json,receipt_json,idempotency_key)
    values(task,'northline',agent,'maya','prepare_recommendations','input_required',2,brain,'{"step":"proposals_ready"}','{}','workflow-regression-'||task);
  select * into j from ambassadors_local_workflow_jobs.jobs where source_receipt_id=receipt and workflow_id='personalized_followup';
  update ambassadors_local_workflow_jobs.jobs set state='cancelled' where source_receipt_id=receipt and workflow_id='purchase_confirmation';
  insert into ambassadors_local_reasoning.receipts(id,org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status,result_json)
    values(reasoning,'northline','maya',task,2,brain,'job-'||j.id||'-reasoning',repeat('a',64),'ready','{"message":"model fixture","summary":"fixture","candidateRationales":[{"productId":"tee-black-01","rationale":"fixture"}]}');
  data:=jsonb_build_object('taskId',task,'taskVersion',2,'reasoningReceiptId',reasoning,'reasoningReady',true,'requiredProductIds',jsonb_build_array('tee-black-01'),'requiredCardCount',1);
  update ambassadors_local_workflow_jobs.jobs set state='running',step='delivery',delivery_started=true,effect_inflight=true,lease_owner=gen_random_uuid(),lease_until=clock_timestamp()-interval '1 second',checkpoint_data=data where id=j.id;
  insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status,message_id)
    values(parent,'northline','maya',task,2,'job-'||j.id||'-telegram',repeat('a',64),encode(public.digest('987654321','sha256'),'hex'),j.contact_id,j.contact_revision,j.contact_purpose,'sending','intro-fixture');
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id)
    values(parent,'northline','maya',task,2,'cardigan-cream-01',encode(public.digest('987654321','sha256'),'hex'),'workflow-extra-'||parent,repeat('c',64),j.contact_id,j.contact_revision,j.contact_purpose,'accepted','extra-message');
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status)
    values(parent,'northline','maya',task,2,'tee-black-01',encode(public.digest('987654321','sha256'),'hex'),'workflow-unknown-'||parent,repeat('c',64),j.contact_id,j.contact_revision,j.contact_purpose,'unknown');
  perform public.ambassadors_local_workflow_jobs_claim(gen_random_uuid());
  perform pg_temp.assert((select state='needs_attention' from ambassadors_local_workflow_jobs.jobs where id=j.id),'unrelated accepted extra child cannot prove required delivery');
  update ambassadors_local_telegram.children set status='accepted',message_id='required-message' where parent_id=parent and product_id='tee-black-01';
  update ambassadors_local_telegram.children set status='failed',message_id=null where parent_id=parent and product_id='cardigan-cream-01';
  perform public.ambassadors_local_workflow_jobs_claim(gen_random_uuid());
  perform pg_temp.assert((select state='accepted' and checkpoint_data->>'deliveryReceiptId'=parent::text from ambassadors_local_workflow_jobs.jobs where id=j.id),'late complete provider evidence reconciles without resend');
end $$;
-- Twenty-five unresolved old provider steps cannot starve a later expired local step.
do $$ declare receipt uuid;j uuid;target uuid;claimed jsonb;i integer; begin
  for i in 1..25 loop
    receipt:=pg_temp.purchase();
    update ambassadors_local_workflow_jobs.jobs set state='cancelled' where source_receipt_id=receipt and workflow_id='purchase_confirmation';
    update ambassadors_local_workflow_jobs.jobs set state='needs_attention',reason_code='EXPIRED_PROVIDER_STEP',delivery_started=true,created_at=clock_timestamp()-interval '1 day' where source_receipt_id=receipt and workflow_id='personalized_followup';
  end loop;
  receipt:=pg_temp.purchase();
  update ambassadors_local_workflow_jobs.jobs set state='cancelled' where source_receipt_id=receipt and workflow_id='purchase_confirmation';
  update ambassadors_local_workflow_jobs.jobs set state='running',step='preparing',lease_until=clock_timestamp()-interval '1 second',lease_owner=gen_random_uuid() where source_receipt_id=receipt and workflow_id='personalized_followup' returning id into target;
  claimed:=public.ambassadors_local_workflow_jobs_claim(gen_random_uuid());
  perform pg_temp.assert(claimed->'job'->>'id'=target::text,'expired running job is not starved by attention backlog');
end $$;
-- Manager transitions use CAS/idempotency; ambiguous provider states cannot be retried.
do $$ declare receipt uuid:=pg_temp.purchase();j ambassadors_local_workflow_jobs.jobs%rowtype;one jsonb;two jsonb;owner uuid:=gen_random_uuid(); begin
  select * into j from ambassadors_local_workflow_jobs.jobs where source_receipt_id=receipt and workflow_id='personalized_followup';
  update ambassadors_local_workflow_jobs.jobs set state='failed',reason_code='CONFIGURATION_REQUIRED' where id=j.id;
  one:=public.ambassadors_local_workflow_job_control('northline','manager_demo',j.id,'retry',j.version,'workflow-regression-retry');
  two:=public.ambassadors_local_workflow_job_control('northline','manager_demo',j.id,'retry',j.version,'workflow-regression-retry');
  perform pg_temp.assert(one=two and one->'job'->>'state'='queued','safe retry is idempotent');
  begin perform public.ambassadors_local_workflow_job_control('northline','manager_demo',j.id,'cancel',j.version,'workflow-regression-stale'); raise exception 'stale accepted'; exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  update ambassadors_local_workflow_jobs.jobs set state='needs_attention',delivery_started=true where id=j.id;
  begin perform public.ambassadors_local_workflow_job_control('northline','manager_demo',j.id,'retry',j.version+1,'workflow-regression-unsafe'); raise exception 'unsafe accepted'; exception when raise_exception then if sqlerrm<>'APPROVAL_REQUIRED' then raise; end if; end;
  update ambassadors_local_workflow_jobs.jobs set state='running',lease_owner=owner,lease_until=clock_timestamp()+interval '1 minute',fence=42 where id=j.id;
  begin perform public.ambassadors_local_workflow_job_checkpoint(j.id,owner,42,'preparing','{"rawMessage":"not allowed"}'); raise exception 'raw allowed'; exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
  perform public.ambassadors_local_workflow_job_control('northline','manager_demo',j.id,'cancel',j.version+1,'workflow-regression-cancel');
  begin perform public.ambassadors_local_workflow_job_guard(j.id,owner,42,'delivery'); raise exception 'cancelled owner accepted'; exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
end $$;
-- Canonical reset cascades to all private jobs, dispatches, and events (rollback only).
truncate public.action_receipts cascade;
select pg_temp.assert(not exists(select 1 from ambassadors_local_workflow_jobs.jobs) and not exists(select 1 from ambassadors_local_workflow_jobs.events) and not exists(select 1 from ambassadors_local_workflow_jobs.dispatches),'reset leaves no phantom jobs or events');
rollback;
select 'workflow SQL regression passed';
