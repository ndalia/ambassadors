-- Real SQL commands and canonical task transitions; all fixtures roll back. No providers.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then raise exception 'Wrong feedback test database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'feedback-test-'||gen_random_uuid() customer,'feedback-other-'||gen_random_uuid() other_customer,'feedback-product-'||gen_random_uuid() product;
insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
  select id,'northline','Feedback fixture','new',array['technical'],array['olive'],'M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
  select product,'northline','Feedback shirt','shirts','olive',array['technical'],5000,false from fixture;
insert into public.inventory(id,org_id,product_id,location_id,qty) select product||'-online','northline',product,'ONLINE',10 from fixture;
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
  select customer,'northline','PRIVATE context notes preserved',7,'operator_demo','proactive' from fixture;
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
  select 'northline',customer,repeat('a',64),'929901','customer_linked','active','transactional_and_proactive',1 from fixture;
create function pg_temp.ready_task(p_customer text,p_product text,p_settle boolean default true,p_memory boolean default true) returns jsonb language plpgsql as $$
declare t jsonb;k text:='feedback-task-'||gen_random_uuid();v_result jsonb;begin
  perform public.ambassadors_bootstrap_customer_agent('northline',p_customer,k||'-bootstrap');
  if p_memory and not exists(select 1 from public.agent_memory_consents where customer_id=p_customer and revoked_at is null and expires_at>clock_timestamp()) then
    perform public.ambassadors_grant_memory_consent('northline',p_customer,jsonb_build_object('purpose','recommendations','expiresInSeconds',3600,'idempotencyKey',k||'-consent'));
  end if;
  t:=public.ambassadors_create_agent_task('northline',p_customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey',k));
  t:=public.ambassadors_advance_agent_task('northline',p_customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',0,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','running',
    'checkpoint',jsonb_build_object('step','profile_loaded','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId'),'idempotencyKey',k||'-running'));
  v_result:=jsonb_build_object('summary','Offline feedback regression.','message','Offline model fixture, never sent.',
    'candidateRationales',jsonb_build_array(jsonb_build_object('productId',p_product,'priceCents',5000,'rationale','Matches olive technical items.')));
  t:=public.ambassadors_advance_agent_task('northline',p_customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',1,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','input_required',
    'checkpoint',jsonb_build_object('step','proposals_ready','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
      'proposals',jsonb_build_object('proposals',v_result->'candidateRationales','requiresCustomerApproval',true,'simulated',true)),'idempotencyKey',k||'-ready'));
  perform public.ambassadors_local_reasoning_reserve('northline',p_customer,(t->>'id')::uuid,2,k||'-model',repeat('f',64));
  if p_settle then perform public.ambassadors_local_reasoning_settle('northline',p_customer,(t->>'id')::uuid,k||'-model',repeat('f',64),'ready',v_result,null);end if;
  return t||jsonb_build_object('reasoningKey',k||'-model','reasoningResult',v_result);
end $$;
-- Canonical tasks may use base consent without an optional memory-storage grant.
do $$ declare f record;t jsonb;v_parent jsonb;v_child jsonb;v_contact uuid;v_hash text:=encode(public.digest('929901','sha256'),'hex');begin
  select * into f from fixture;select id into v_contact from ambassadors_local_contacts.contacts where customer_id=f.customer;
  t:=public.ambassadors_create_agent_task('northline',f.customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey','feedback-queued-no-consent'));
  perform pg_temp.assert(t->>'state'='queued' and t->>'version'='0' and t->>'memoryConsentId' is null,'canonical task starts queued without memory consent');
  v_parent:=public.ambassadors_local_telegram_reserve('northline',f.customer,(t->>'id')::uuid,0,'feedback-queued-parent',repeat('b',64),v_hash,'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
  perform pg_temp.assert(public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,(t->>'id')::uuid,0,(v_parent->>'id')::uuid,repeat('b',64),false),'queued parent consent-request intro remains allowed');
  t:=pg_temp.ready_task(f.customer,f.product,true,false);
  v_parent:=public.ambassadors_local_telegram_reserve('northline',f.customer,(t->>'id')::uuid,2,'feedback-no-memory-parent',repeat('b',64),v_hash,'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
  v_child:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,(t->>'id')::uuid,(v_parent->>'id')::uuid,2,f.product,'feedback-no-memory-child',repeat('c',64),v_hash,'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
  perform pg_temp.assert(public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,(t->>'id')::uuid,2,(v_child->>'id')::uuid,repeat('c',64),true),'canonical proposals with matching absent memory consent authorize a product card');
end $$;
-- Exact snapshot replay and latest vote CAS; customer/profile/commerce authority stays unchanged.
do $$ declare f record;v_first jsonb;v_result jsonb;v_customer jsonb;v_profile jsonb;v_task jsonb;v_task_before jsonb;v_brain bigint;v_events bigint;begin
  select * into f from fixture;
  perform pg_temp.assert(public.ambassadors_local_recommendation_feedback_get('northline',f.customer,f.customer)=jsonb_build_object('customerId',f.customer,'revision',0,'feedback','[]'::jsonb),'empty revision zero');
  select to_jsonb(c) into v_customer from public.customers c where id=f.customer;
  select to_jsonb(p) into v_profile from ambassadors_local_context.profiles p where customer_id=f.customer;
  v_task:=pg_temp.ready_task(f.customer,f.product);select to_jsonb(t) into v_task_before from public.agent_tasks t where id=(v_task->>'id')::uuid;
  select brain_revision into v_brain from public.customer_agents where customer_id=f.customer;
  v_first:=public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'more_like_this',0,'feedback-first');
  perform pg_temp.assert(v_first->>'revision'='1' and v_first->'feedback'->0->>'value'='more_like_this','effective positive vote');
  perform pg_temp.assert((select brain_revision=v_brain+1 from public.customer_agents where customer_id=f.customer),'brain tick exactly once');
  perform pg_temp.assert((select to_jsonb(t)=v_task_before from public.agent_tasks t where id=(v_task->>'id')::uuid),'feedback does not eagerly invalidate or rewrite tasks');
  v_result:=public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'more_like_this',1,'feedback-same-vote');
  perform pg_temp.assert(v_result=v_first and (select brain_revision=v_brain+1 from public.customer_agents where customer_id=f.customer),'new-key same vote no revision/time/brain effect');
  v_result:=public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'clear',1,'feedback-clear');
  perform pg_temp.assert(v_result->>'revision'='2' and v_result->'feedback'='[]'::jsonb,'clear restores empty current feedback');
  perform pg_temp.assert(public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'more_like_this',0,'feedback-first')=v_first,'replay saved snapshot after newer changes');
  begin perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'not_for_me',0,'feedback-first');raise exception 'Changed replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'not_for_me',1,'feedback-stale');raise exception 'Stale revision accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  v_result:=public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'clear',2,'feedback-clear-again');
  perform pg_temp.assert(v_result->>'revision'='2' and (select brain_revision=v_brain+2 from public.customer_agents where customer_id=f.customer),'empty clear no-op');
  v_result:=public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'not_for_me',2,'feedback-negative');
  perform pg_temp.assert(v_result->>'revision'='3' and jsonb_array_length(v_result->'feedback')=1 and v_result->'feedback'->0->>'productId'=f.product,'one exact negative replaces latest vote');
  perform pg_temp.assert((select to_jsonb(c)=v_customer from public.customers c where id=f.customer) and (select to_jsonb(p)=v_profile from ambassadors_local_context.profiles p where customer_id=f.customer),'profile preference notes consent budget untouched');
  perform pg_temp.assert(public.ambassadors_local_recommendation_feedback_get('northline','operator_demo',f.customer)=v_result and public.ambassadors_local_recommendation_feedback_get('northline','manager_demo',f.customer)=v_result,'both staff roles read same safe projection');
  perform pg_temp.assert(v_result::text !~ 'PRIVATE|fingerprint|key|brain|chat|notes','safe workspace has no private ledger/context');
  begin perform public.ambassadors_local_recommendation_feedback_set('northline','operator_demo',f.product,'more_like_this',0,'feedback-staff');raise exception 'Staff voted';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_recommendation_feedback_set('northline','manager_demo',f.product,'more_like_this',0,'feedback-manager');raise exception 'Manager voted';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_recommendation_feedback_get('northline',f.other_customer,f.customer);raise exception 'Foreign customer read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_recommendation_feedback_set('other',f.customer,f.product,'more_like_this',3,'feedback-org');raise exception 'Foreign org';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,'missing-product','clear',3,'feedback-missing');raise exception 'Missing product';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
  update public.customers set consented=false where id=f.customer;
  begin perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'clear',3,'feedback-optout');raise exception 'Opted-out vote';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  perform pg_temp.assert(public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'more_like_this',0,'feedback-first')=v_first,'historical replay is not new consent authority');
  update public.customers set consented=true where id=f.customer;
  perform pg_temp.assert(not exists(select 1 from public.orders where customer_id in(f.customer,f.other_customer)),'feedback created no purchases');
  perform public.ambassadors_local_recommendation_feedback_set('northline',f.other_customer,f.product,'more_like_this',0,'feedback-no-agent');
  perform pg_temp.assert(not exists(select 1 from public.customer_agents where customer_id=f.other_customer),'feedback never bootstraps an agent');
end $$;
-- Final guard checks real parent/child reservations, then rejects both after one feedback change.
do $$ declare f record;t jsonb;pending jsonb;v_task uuid;v_parent jsonb;v_child jsonb;v_contact uuid;v_hash text:=encode(public.digest('929901','sha256'),'hex');v_before jsonb;begin
  select * into f from fixture;select id into v_contact from ambassadors_local_contacts.contacts where customer_id=f.customer;
  t:=pg_temp.ready_task(f.customer,f.product);v_task:=(t->>'id')::uuid;
  pending:=pg_temp.ready_task(f.customer,f.product,false);
  v_parent:=public.ambassadors_local_telegram_reserve('northline',f.customer,v_task,2,'feedback-parent',repeat('b',64),v_hash,'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
  v_child:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,v_task,(v_parent->>'id')::uuid,2,f.product,'feedback-child',repeat('c',64),v_hash,'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
  perform pg_temp.assert(public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_parent->>'id')::uuid,repeat('b',64),false),'fresh parent authorized');
  perform pg_temp.assert(public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_child->>'id')::uuid,repeat('c',64),true),'fresh child authorized');
  update public.agent_memory_consents set revoked_at=clock_timestamp() where id=(t->>'memoryConsentId')::uuid;
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_child->>'id')::uuid,repeat('c',64),true),'revoked nonnull memory grant no longer matches the task');
  update public.agent_memory_consents set revoked_at=null where id=(t->>'memoryConsentId')::uuid;
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.other_customer,v_task,2,(v_parent->>'id')::uuid,repeat('b',64),false),'other owner denied');
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,1,(v_parent->>'id')::uuid,repeat('b',64),false),'wrong task version denied');
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_parent->>'id')::uuid,repeat('d',64),false),'wrong reservation fingerprint denied');
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_parent->>'id')::uuid,repeat('b',64),true),'parent cannot masquerade as child');
  update ambassadors_local_context.profiles set message_preference='none' where customer_id=f.customer;
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_child->>'id')::uuid,repeat('c',64),true),'preference rechecked after reservation');
  update ambassadors_local_context.profiles set message_preference='proactive' where customer_id=f.customer;
  update ambassadors_local_contacts.contacts set revision=2 where id=v_contact;
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_child->>'id')::uuid,repeat('c',64),true),'contact rechecked after reservation');
  update ambassadors_local_contacts.contacts set revision=1 where id=v_contact;
  perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'clear',3,'feedback-before-dispatch');
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_parent->>'id')::uuid,repeat('b',64),false),'feedback blocks stale intro');
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_child->>'id')::uuid,repeat('c',64),true),'feedback blocks stale card');
  begin perform public.ambassadors_local_reasoning_settle('northline',f.customer,(pending->>'id')::uuid,pending->>'reasoningKey',repeat('f',64),'ready',pending->'reasoningResult',null);raise exception 'Stale model became ready';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_reasoning_get('northline',f.customer,v_task);raise exception 'Stale explanation read';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
  -- Calls authorized before the vote can finish later: immutable real evidence must still settle.
  v_parent:=public.ambassadors_local_telegram_settle('northline',f.customer,v_task,'feedback-parent',repeat('b',64),'accepted','fixture-late-intro',null,v_contact,1,'transactional_and_proactive');
  v_child:=public.ambassadors_local_telegram_child_settle('northline',f.customer,v_task,(v_child->>'id')::uuid,'accepted','fixture-late-card',null,v_contact,1,'transactional_and_proactive');
  perform pg_temp.assert(v_parent->>'status'='accepted' and v_child->>'status'='accepted','late actual provider evidence preserved after feedback');
  perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,v_task,2,(v_child->>'id')::uuid,repeat('c',64),true),'accepted child never grants replay');
end $$;
-- Private ledger and reset graph do not retain customer feedback after reset.
do $$ declare f record;begin
  select * into f from fixture;
  perform pg_temp.assert(not has_schema_privilege('anon','ambassadors_local_feedback','usage') and not has_schema_privilege('authenticated','ambassadors_local_feedback','usage'),'feedback schema private');
  perform pg_temp.assert(not has_table_privilege('authenticated','ambassadors_local_feedback.commands','select') and not has_table_privilege('service_role','ambassadors_local_feedback.commands','update'),'commands private and immutable to service');
  perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_recommendation_feedback_set(text,text,text,text,integer,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_local_recommendation_dispatch_guard(text,text,uuid,integer,uuid,text,boolean)','execute'),'browser RPC execution denied');
  begin update ambassadors_local_feedback.commands set response_json='{}' where customer_id=f.other_customer;raise exception 'Command overwritten';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  delete from public.customers where id=f.other_customer;
  perform pg_temp.assert(not exists(select 1 from ambassadors_local_feedback.commands where customer_id=f.other_customer) and not exists(select 1 from ambassadors_local_feedback.votes where customer_id=f.other_customer) and not exists(select 1 from ambassadors_local_feedback.revisions where customer_id=f.other_customer),'own customer deletion cascades all private vote/receipt state');
end $$;
rollback;
select 'PASSED: feedback CAS/replay/no-op/privacy/preservation and reserved intro/card stale-dispatch/late-evidence checks; all fixtures rolled back';
