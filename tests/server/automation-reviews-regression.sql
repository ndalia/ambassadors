-- Offline evidence fixtures exercise actual review/projection RPCs; all data rolls back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'review-'||gen_random_uuid() customer,gen_random_uuid() contact,repeat('a',64) bot,repeat('b',64) chat;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select customer,'northline','Automation review fixture','new','M',10000,true from fixture;
insert into ambassadors_local_contacts.contacts(id,org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision) select contact,'northline',customer,bot,'929933','shared_demo','active','transactional_and_proactive',1 from fixture;
update ambassadors_local_workflow_jobs.config set enabled=false;
create temporary table cases(label text primary key,kind text,id uuid);
create function pg_temp.new_source(p_kind text,p_workflow text default 'purchase_confirmation') returns uuid language plpgsql as $$
declare f record;v_id uuid:=gen_random_uuid();v_run uuid:=gen_random_uuid();v_order uuid:=gen_random_uuid();v_receipt uuid:=gen_random_uuid();v_parent uuid:=gen_random_uuid();v_child uuid:=gen_random_uuid();v_task uuid:=gen_random_uuid();begin
 select * into f from fixture;
 if p_kind='purchase_workflow' then
  insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(v_run,'northline',f.customer,'Automation review fixture','customer','completed');
  insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key) values(v_order,'northline',f.customer,'tee-black-01',v_run,1,3200,3200,'simulated_completed','review-'||v_id);
  insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values(v_receipt,'northline',v_run,v_order,'simulated_order',jsonb_build_object('id',v_receipt,'runId',v_run,'productId','tee-black-01','totalCents',3200));
  insert into ambassadors_local_workflow_jobs.jobs(id,org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,contact_id,contact_revision,contact_purpose,delivery_started)
   values(v_id,'northline',f.customer,v_order,v_receipt,v_run,p_workflow,1,'needs_attention','delivery',f.contact,1,'transactional_and_proactive',true);
  if p_workflow='purchase_confirmation' then
   insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,contact_id,contact_revision,contact_purpose,bot_digest)
    values('northline',f.customer,p_workflow,v_receipt,v_order,f.chat,'sending',f.contact,1,'transactional_and_proactive',f.bot);
  end if;
 elsif p_kind='telegram_refresh' then
  insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status,message_id)
   values(v_parent,'northline',f.customer,v_task,2,'review-source-'||v_id,repeat('a',64),f.chat,f.contact,1,'transactional_and_proactive','accepted','501');
  insert into ambassadors_local_telegram.children(id,parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id)
   values(v_child,v_parent,'northline',f.customer,v_task,2,'tee-black-01',f.chat,'review-source-card-'||v_id,repeat('a',64),f.contact,1,'transactional_and_proactive','accepted','502');
  insert into ambassadors_local_telegram_feedback.refreshes(id,org_id,customer_id,source_id,source_task_id,source_product_id,feedback_revision,brain_revision,bot_digest,contact_id,contact_revision,contact_purpose,state,step,expires_at)
   values(v_id,'northline',f.customer,v_child,v_task,'tee-black-01',3,7,f.bot,f.contact,1,'transactional_and_proactive','needs_attention','delivery',clock_timestamp()+interval '15 minutes');
 else
  insert into ambassadors_local_merchant.facts(id,org_id,customer_id,external_order_id,product_id,product_name,quantity,paid_total_cents,currency,occurred_at,fingerprint)
   values(v_order,'northline',f.customer,'review-order-'||v_id,'tee-black-01','Fixture tee',1,3200,'USD',clock_timestamp(),repeat('a',64));
  insert into ambassadors_local_merchant.notifications(id,org_id,customer_id,purchase_fact_id,workflow_id,feedback_revision,brain_revision,bot_digest,contact_id,contact_revision,contact_purpose,expires_at,state,step,checkpoint)
   values(v_id,'northline',f.customer,v_order,p_workflow,3,7,f.bot,f.contact,1,'transactional_and_proactive',clock_timestamp()+interval '15 minutes','needs_attention','delivery','{"deliveryStarted":true}');
  if p_workflow='purchase_confirmation' then
   insert into ambassadors_local_merchant.reservations(notification_id,owner,fence,chat_hash,fingerprint) values(v_id,gen_random_uuid(),1,f.chat,repeat('a',64));
  end if;
 end if;return v_id;
end $$;
create function pg_temp.cards(p_kind text,p_id uuid) returns uuid language plpgsql as $$
declare f record;v_task uuid:=gen_random_uuid();v_model uuid:=gen_random_uuid();v_parent uuid:=gen_random_uuid();v_model_key text;v_send_key text;v_data jsonb;begin
 select * into f from fixture;
 v_model_key:=case p_kind when 'purchase_workflow' then 'job-'||p_id||'-reasoning' when 'telegram_refresh' then 'telegram-feedback-model-'||p_id else 'merchant-order-model-'||p_id end;
 v_send_key:=case p_kind when 'purchase_workflow' then 'job-'||p_id||'-telegram' when 'telegram_refresh' then 'telegram-feedback-send-'||p_id else 'merchant-order-send-'||p_id end;
 insert into ambassadors_local_reasoning.receipts(id,org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status,result_json)
  values(v_model,'northline',f.customer,v_task,2,7,v_model_key,repeat('a',64),'ready','{"message":"fixture","summary":"fixture","candidateRationales":[{"productId":"tee-black-01"},{"productId":"cardigan-cream-01"}]}');
 insert into ambassadors_local_telegram.receipts(id,org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status,message_id)
  values(v_parent,'northline',f.customer,v_task,2,v_send_key,repeat('a',64),f.chat,f.contact,1,'transactional_and_proactive','sending','601');
 insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id,feedback_revision,brain_revision)
  select v_parent,'northline',f.customer,v_task,2,product,f.chat,'review-card-'||gen_random_uuid(),repeat('a',64),f.contact,1,'transactional_and_proactive',case when product='tee-black-01' then 'accepted' else 'sending' end,case when product='tee-black-01' then '602' else null end,3,7 from unnest(array['tee-black-01','cardigan-cream-01']) product;
 v_data:=jsonb_build_object('taskId',v_task,'taskVersion',2,'reasoningReceiptId',v_model,'reasoningReady',true,'requiredProductIds',jsonb_build_array('tee-black-01','cardigan-cream-01'),'deliveryStarted',true,'deliveryReceiptId',v_parent);
 if p_kind='purchase_workflow' then update ambassadors_local_workflow_jobs.jobs set checkpoint_data=v_data-'deliveryStarted',model_started=true where id=p_id;
 elsif p_kind='telegram_refresh' then update ambassadors_local_telegram_feedback.refreshes set task_id=v_task,task_version=2,reasoning_receipt_id=v_model,delivery_receipt_id=v_parent,checkpoint=v_data where id=p_id;
 else update ambassadors_local_merchant.notifications set task_id=v_task,task_version=2,reasoning_receipt_id=v_model,delivery_receipt_id=v_parent,checkpoint=v_data where id=p_id;end if;
 return v_parent;
end $$;
create function pg_temp.prove(p_kind text,p_id uuid) returns void language plpgsql as $$
declare f record;d record;p uuid;t uuid;begin
 select * into f from fixture;
 if p_kind='purchase_workflow' then
  select x.* into d from ambassadors_local_workflows.deliveries x join ambassadors_local_workflow_jobs.jobs j on j.source_receipt_id=x.receipt_id where j.id=p_id and x.workflow_id='purchase_confirmation';
  perform public.ambassadors_local_workflow_settle('northline',f.customer,d.id,'accepted','{}','701',null);
 elsif p_kind='merchant_notification' then
  select * into d from ambassadors_local_merchant.reservations where notification_id=p_id;
  perform public.ambassadors_local_merchant_order_confirmation_settle(p_id,d.owner,d.fence,d.id,'accepted','702',null);
 else
  select delivery_receipt_id,task_id into p,t from ambassadors_local_telegram_feedback.refreshes where id=p_id;
  select * into d from ambassadors_local_telegram.children where parent_id=p and product_id='cardigan-cream-01';
  perform public.ambassadors_local_telegram_child_settle('northline',f.customer,t,d.id,'accepted','703',null,f.contact,1,'transactional_and_proactive');
 end if;
end $$;
insert into cases select kind||'-late',kind,pg_temp.new_source(kind) from unnest(array['purchase_workflow','telegram_refresh','merchant_notification']) kind;
insert into cases select kind||'-known',kind,pg_temp.new_source(kind) from unnest(array['purchase_workflow','telegram_refresh','merchant_notification']) kind;
select pg_temp.cards(kind,id) from cases where kind='telegram_refresh';
create temporary table source_before as
 select 'purchase_workflow'::text kind,j.id,to_jsonb(j) body from ambassadors_local_workflow_jobs.jobs j where j.customer_id=(select customer from fixture)
 union all select 'telegram_refresh',r.id,to_jsonb(r) from ambassadors_local_telegram_feedback.refreshes r where r.customer_id=(select customer from fixture)
 union all select 'merchant_notification',r.id,to_jsonb(r) from ambassadors_local_merchant.notifications r where r.customer_id=(select customer from fixture);
-- Manager-only review; source/version/key fences. Disabled transport does not hide history.
do $$ declare c record;v_item jsonb;v_receipt jsonb;v_before jsonb;v_after jsonb;v_customer text;begin
 select customer into v_customer from fixture;
 perform pg_temp.assert(public.ambassadors_local_automation_reviews_list('northline','operator_demo',v_customer)->'counts'->>'needsReview'='6','operator sees all unknown attention independently of permission');
 for c in select * from cases where label like '%-late' loop
  v_item:=public.ambassadors_local_automation_reviews_get('northline','operator_demo',c.kind,c.id);
  perform pg_temp.assert(v_item->'review'->>'blockedReason'='MANAGER_REQUIRED','operator read-only');
  if c.kind='telegram_refresh' then perform pg_temp.assert(v_item->'attempt'='null'::jsonb,'refresh has no persisted attempt counter');end if;
  begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','operator_demo',c.kind,c.id,1,0,'Investigated the uncertain outcome.','review-denied-'||c.id);raise exception 'operator wrote';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,2,0,'Investigated the uncertain outcome.','review-stale-'||c.id);raise exception 'stale wrote';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  v_before:=(select to_jsonb(s) from ambassadors_local_automation_reviews.sources('northline',v_customer) s where source_kind=c.kind and source_id=c.id);
  v_receipt:=public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,1,0,'Investigated the uncertain outcome.','review-command-'||c.id);
  v_after:=(select to_jsonb(s) from ambassadors_local_automation_reviews.sources('northline',v_customer) s where source_kind=c.kind and source_id=c.id);
  perform pg_temp.assert(v_before=v_after and v_receipt->>'reviewVersion'='1','review changes no source projection');
  perform pg_temp.assert(public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,1,0,'Investigated the uncertain outcome.','review-command-'||c.id)=v_receipt,'exact receipt replay');
  begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,1,0,'Changed investigation notes.','review-command-'||c.id);raise exception 'changed replay wrote';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,1,0,'Investigated the uncertain outcome.','review-second-'||c.id);raise exception 'second ack wrote';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform pg_temp.prove(c.kind,c.id);
  v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo',c.kind,c.id);
  perform pg_temp.assert(v_item->>'state'='needs_attention' and v_item->>'effectiveOutcome'='accepted' and v_item->'review'->>'status'='acknowledged' and v_item->'review'->>'blockedReason'='OUTCOME_KNOWN','late proof overlays outcome without worker/review mutation');
  perform pg_temp.assert(public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,1,0,'Investigated the uncertain outcome.','review-command-'||c.id)=v_receipt,'late proof cannot change saved review receipt');
 end loop;
 for c in select * from cases where label like '%-known' loop
  perform pg_temp.prove(c.kind,c.id);
  begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo',c.kind,c.id,1,0,'Investigated the uncertain outcome.','review-known-'||c.id);raise exception 'known outcome acknowledged';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 end loop;
 v_item:=public.ambassadors_local_automation_reviews_list('northline','operator_demo',v_customer,'reviewed');
 perform pg_temp.assert(v_item->>'total'='3' and v_item->'counts'->>'reviewedAttention'='0' and v_item->'counts'->>'needsReview'='0','reviewed discovery retains late known outcomes, counts exclude known proof');
 begin perform public.ambassadors_local_automation_reviews_list('other','manager_demo');raise exception 'foreign org read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_local_automation_reviews_list('northline',v_customer);raise exception 'customer read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_local_automation_reviews_get('northline','manager_demo','invalid',gen_random_uuid());raise exception 'invalid kind read';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
 begin perform public.ambassadors_local_automation_reviews_get('northline','manager_demo','purchase_workflow',gen_random_uuid());raise exception 'missing source read';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
end $$;
select pg_temp.assert(not exists(select 1 from source_before b join ambassadors_local_workflow_jobs.jobs j on j.id=b.id where b.kind='purchase_workflow' and b.body<>to_jsonb(j))
 and not exists(select 1 from source_before b join ambassadors_local_telegram_feedback.refreshes r on r.id=b.id where b.kind='telegram_refresh' and b.body<>to_jsonb(r))
 and not exists(select 1 from source_before b join ambassadors_local_merchant.notifications r on r.id=b.id where b.kind='merchant_notification' and b.body<>to_jsonb(r)),
 'review and late settlement do not change any source lease/checkpoint/state field');
-- Canonical follow-ups require the exact saved model and its complete initial card set.
do $$ declare v_id uuid:=pg_temp.new_source('purchase_workflow','personalized_followup');v_parent uuid;v_model uuid;v_owner uuid:=gen_random_uuid();j ambassadors_local_workflow_jobs.jobs%rowtype;v_item jsonb;v_original jsonb;f record;begin
 select * into f from fixture;v_parent:=pg_temp.cards('purchase_workflow',v_id);
 select * into j from ambassadors_local_workflow_jobs.jobs where id=v_id;v_model:=(j.checkpoint_data->>'reasoningReceiptId')::uuid;v_original:=j.checkpoint_data;
 perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'partial initial set stays unknown');
 insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id)
 values(v_parent,'northline',f.customer,(j.checkpoint_data->>'taskId')::uuid,2,'unrelated-more-card',f.chat,'review-extra-'||v_id,repeat('a',64),f.contact,1,'transactional_and_proactive','accepted','801');
 perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'extra accepted callback card cannot replace required missing evidence');
 update ambassadors_local_telegram.children set status='accepted',message_id='802' where parent_id=v_parent and product_id='cardigan-cream-01';
 perform pg_temp.assert(ambassadors_local_workflow_jobs.delivery_proven(j),'complete exact initial set proves acceptance');
 j.checkpoint_data:=j.checkpoint_data-'reasoningReceiptId';perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'missing model receipt denies acceptance');
 j.checkpoint_data:=v_original||jsonb_build_object('reasoningReceiptId',gen_random_uuid());perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'unrelated model receipt denies acceptance');
 j.checkpoint_data:=v_original||jsonb_build_object('requiredProductIds',jsonb_build_array('tee-black-01'));perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'subset checkpoint cannot hide an initial required card');
 j.checkpoint_data:=v_original||jsonb_build_object('requiredProductIds',jsonb_build_array('cardigan-cream-01','tee-black-01'));perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'reordered model mapping denied');
 j.checkpoint_data:=v_original;j.contact_id:=null;perform pg_temp.assert(not ambassadors_local_workflow_jobs.delivery_proven(j),'legacy null contact cannot prove accepted follow-up');
 -- Current profile/brain changes do not erase exact historical acceptance.
 perform public.ambassadors_resolve_customer_agent('northline',f.customer);
 update public.customers set consented=false where id=f.customer;
 update public.customer_agents set brain_revision=brain_revision+1 where customer_id=f.customer;
 update ambassadors_local_contacts.contacts set status='revoked',revision=revision+1 where id=f.contact;
 select * into j from ambassadors_local_workflow_jobs.jobs where id=v_id;
 perform pg_temp.assert(ambassadors_local_workflow_jobs.delivery_proven(j),'historical proof survives current brain/consent/contact changes');
 update ambassadors_local_workflow_jobs.jobs set state='running',lease_owner=v_owner,lease_until=clock_timestamp()+interval '1 minute',fence=11 where id=v_id;
 begin perform public.ambassadors_local_workflow_job_checkpoint(v_id,v_owner,11,'delivery',jsonb_build_object('requiredProductIds',jsonb_build_array('tee-black-01')));raise exception 'subset checkpoint persisted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform public.ambassadors_local_workflow_job_checkpoint(v_id,v_owner,11,'done','{}','accepted');
 perform pg_temp.assert((select state='accepted' from ambassadors_local_workflow_jobs.jobs where id=v_id),'valid captured proof still completes canonically');
 update ambassadors_local_workflow_jobs.jobs set contact_id=null where id=v_id;
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','purchase_workflow',v_id);
 perform pg_temp.assert(v_item->>'state'='accepted' and v_item->'effectiveOutcome'='null'::jsonb and v_item->'review'->>'blockedReason'='NOT_UNCERTAIN','legacy accepted without binding remains unconfirmed and not acknowledgeable');
end $$;
-- Known definitive failure is not uncertain; partial failed card sets still are.
do $$ declare v_id uuid;v_parent uuid;v_task uuid:=gen_random_uuid();v_model uuid:=gen_random_uuid();q record;v_item jsonb;f record;begin
 select * into f from fixture;
 v_id:=pg_temp.new_source('merchant_notification');select * into q from ambassadors_local_merchant.reservations where notification_id=v_id;
 perform public.ambassadors_local_merchant_order_confirmation_settle(v_id,q.owner,q.fence,q.id,'failed',null,'PROVIDER_REJECTED');
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','merchant_notification',v_id);
 perform pg_temp.assert(v_item->>'state'='needs_attention' and v_item->>'effectiveOutcome'='failed' and v_item->'review'->>'blockedReason'='OUTCOME_KNOWN','failed evidence overrides stale worker state');
 begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','merchant_notification',v_id,1,0,'Investigated provider failure.','review-failed-'||v_id);raise exception 'failed outcome acknowledged';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 v_id:=pg_temp.new_source('telegram_refresh');v_parent:=pg_temp.cards('telegram_refresh',v_id);
 update ambassadors_local_telegram.receipts set status='failed' where id=v_parent;
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','telegram_refresh',v_id);
 perform pg_temp.assert(v_item->'effectiveOutcome'='null'::jsonb and v_item->'review'->>'canAcknowledge'='true','failed wrapper with in-flight child remains uncertain');
 update ambassadors_local_telegram.children set status='failed' where parent_id=v_parent and product_id='cardigan-cream-01';
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','telegram_refresh',v_id);
 perform pg_temp.assert(v_item->>'effectiveOutcome'='failed','all required child outcomes known permits definitive failure');
 -- A model failure with no delivery attempt is also definitive.
 v_id:=pg_temp.new_source('telegram_refresh');
 insert into ambassadors_local_reasoning.receipts(id,org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status)
  values(v_model,'northline',f.customer,v_task,2,7,'telegram-feedback-model-'||v_id,repeat('a',64),'failed');
 update ambassadors_local_telegram_feedback.refreshes set task_id=v_task,task_version=2,checkpoint='{"modelStarted":true,"deliveryStarted":false}'::jsonb where id=v_id;
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','telegram_refresh',v_id);
 perform pg_temp.assert(v_item->>'effectiveOutcome'='failed','exact known model failure before dispatch is not unknown');
end $$;
-- A reviewed model uncertainty must not hide a later uncertain delivery on the same source.
do $$ declare v_id uuid:=pg_temp.new_source('telegram_refresh');v_receipt jsonb;v_delivery jsonb;v_item jsonb;v_customer text;begin
 select customer into v_customer from fixture;
 update ambassadors_local_telegram_feedback.refreshes set checkpoint='{"modelStarted":true}'::jsonb,step='reasoning' where id=v_id;
 v_receipt:=public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',v_id,1,0,'Investigated uncertain reasoning execution.','review-reasoning-'||v_id);
 -- Simulate late saved ready reasoning and the worker's later delivery checkpoint.
 perform pg_temp.cards('telegram_refresh',v_id);
 update ambassadors_local_telegram_feedback.refreshes set version=version+1,step='delivery' where id=v_id;
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','telegram_refresh',v_id);
 perform pg_temp.assert(v_item->'review'->>'status'='unreviewed' and v_item->'review'->>'version'='0' and v_item->'review'->>'canAcknowledge'='true','new delivery uncertainty requires a new investigation');
 perform pg_temp.assert(v_receipt->>'reviewPhase'='reasoning' and v_item->>'reviewPhase'='delivery','review phase is server-derived');
 perform pg_temp.assert(jsonb_array_length(v_item->'reviewHistory')=1 and v_item->'reviewHistory'->0=v_receipt,'previous reasoning review remains discoverable');
 perform pg_temp.assert(public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',v_id,1,0,'Investigated uncertain reasoning execution.','review-reasoning-'||v_id)=v_receipt,'old-phase command replay returns original receipt');
 begin perform public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',v_id,1,0,'Investigated delivery execution uncertainty.','review-delivery-stale-'||v_id);raise exception 'old source version acknowledged new phase';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 v_delivery:=public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','telegram_refresh',v_id,2,0,'Investigated delivery execution uncertainty.','review-delivery-'||v_id);
 perform pg_temp.assert(v_delivery->>'reviewPhase'='delivery' and v_delivery->>'id'<>v_receipt->>'id','separate immutable review per phase');
 perform pg_temp.prove('telegram_refresh',v_id);
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','telegram_refresh',v_id);
 perform pg_temp.assert(v_item->>'effectiveOutcome'='accepted' and v_item->'review'->>'status'='acknowledged' and jsonb_array_length(v_item->'reviewHistory')=2,'late delivery proof preserves both phase records');
end $$;
-- Merchant follow-ups use the same phase separation, not the notification step label.
do $$ declare v_id uuid:=pg_temp.new_source('merchant_notification','personalized_followup');v_item jsonb;v_receipt jsonb;begin
 update ambassadors_local_merchant.notifications set checkpoint='{"modelStarted":true}'::jsonb,step='reasoning' where id=v_id;
 v_receipt:=public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','merchant_notification',v_id,1,0,'Investigated merchant reasoning uncertainty.','review-merchant-reasoning-'||v_id);
 perform pg_temp.cards('merchant_notification',v_id);
 update ambassadors_local_merchant.notifications set version=version+1,step='done' where id=v_id;
 v_item:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','merchant_notification',v_id);
 perform pg_temp.assert(v_item->>'reviewPhase'='delivery' and v_item->'review'->>'canAcknowledge'='true' and v_item->'reviewHistory'->0=v_receipt,'merchant later delivery needs separate review despite done step label');
end $$;
-- Bounds, metadata privacy, immutable notes, ACL and cascade ownership.
do $$ declare f record;v_list jsonb;v_before integer;i integer;begin
 select * into f from fixture;
 v_before:=(public.ambassadors_local_automation_reviews_list('northline','manager_demo',f.customer)->>'total')::integer;
 for i in 1..52 loop perform pg_temp.new_source('merchant_notification');end loop;
 v_list:=public.ambassadors_local_automation_reviews_list('northline','operator_demo',f.customer);
 perform pg_temp.assert((v_list->>'total')::integer=v_before+52 and jsonb_array_length(v_list->'items')=50 and (v_list->'counts'->>'needsReview')::integer=v_before+52,'count before limit, bounded oldest queue');
 perform pg_temp.assert(v_list::text not like '%botDigest%' and v_list::text not like '%contactId%' and v_list::text not like '%chat_hash%' and v_list::text not like '%lease%' and v_list::text not like '%candidateRationales%','public metadata excludes dispatch/model payload');
 begin update ambassadors_local_automation_reviews.reviews set notes='Illicit replacement notes' where customer_id=f.customer;raise exception 'review mutable';exception when raise_exception then if sqlerrm='review mutable' then raise;end if;end;
 perform pg_temp.assert(not has_table_privilege('anon','ambassadors_local_automation_reviews.reviews','SELECT') and not has_table_privilege('authenticated','ambassadors_local_automation_reviews.commands','SELECT') and not has_table_privilege('service_role','ambassadors_local_automation_reviews.reviews','UPDATE'),'private immutable ACL');
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_automation_reviews_list(text,text,text,text)','EXECUTE'),'public RPC requires trusted service boundary');
 perform pg_temp.assert((select count(*)=3 from pg_constraint where conrelid='ambassadors_local_automation_reviews.reviews'::regclass and contype='f' and confdeltype='c' and confrelid in('ambassadors_local_workflow_jobs.jobs'::regclass,'ambassadors_local_telegram_feedback.refreshes'::regclass,'ambassadors_local_merchant.notifications'::regclass)),'all three source foreign keys cascade');
end $$;
select pg_temp.assert(not exists(select 1 from public.agent_events where event_type='automation_investigation_acknowledged' and redacted_data->>'customerId'=(select customer from fixture) and (redacted_data ? 'notes' or redacted_data::text like '%Investigated%' or summary like '%Investigated%')),'public audit contains no investigation notes');
truncate public.customers cascade;
select pg_temp.assert(not exists(select 1 from ambassadors_local_automation_reviews.reviews) and not exists(select 1 from ambassadors_local_automation_reviews.commands),'canonical reset removes private notes and command receipts');
rollback;
select 'automation review SQL regression passed';
