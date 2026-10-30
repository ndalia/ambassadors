-- Signed card feedback and real refresh RPCs; offline model/provider fixtures, all rolled back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'tg-feedback-'||gen_random_uuid() customer,'tg-feedback-other-'||gen_random_uuid() other_customer,'tg-feedback-product-'||gen_random_uuid() product,'tg-feedback-product-'||gen_random_uuid() second_product;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select id,'northline','Telegram feedback fixture','new','M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) select id,'northline','Feedback card fixture','shirts','olive',array['technical'],5000,false from fixture cross join lateral(values(product),(second_product)) ids(id);
insert into public.inventory(id,org_id,product_id,location_id,qty) select id||'-online','northline',id,'ONLINE',10 from fixture cross join lateral(values(product),(second_product)) ids(id);
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
 select 'northline',id,repeat('a',64),'929911','shared_demo','active','transactional_and_proactive',1 from fixture cross join lateral(values(customer),(other_customer)) ids(id);
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('a',64);
create function pg_temp.prepare(p_customer text,p_key text) returns jsonb language plpgsql as $$
declare t jsonb;v_products jsonb;begin
 t:=public.ambassadors_create_agent_task('northline',p_customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey',p_key));
 t:=public.ambassadors_advance_agent_task('northline',p_customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',0,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','running','checkpoint',jsonb_build_object('step','profile_loaded','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId'),'idempotencyKey',p_key||'-running'));
 select jsonb_build_array(jsonb_build_object('productId',product,'priceCents',5000,'rationale','Catalog-backed offline fixture.'),jsonb_build_object('productId',second_product,'priceCents',5000,'rationale','Catalog-backed offline fixture.')) into v_products from fixture;
 t:=public.ambassadors_advance_agent_task('northline',p_customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',1,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','input_required','checkpoint',jsonb_build_object('step','proposals_ready','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','proposals',jsonb_build_object('proposals',v_products,'requiresCustomerApproval',true,'simulated',true)),'idempotencyKey',p_key||'-ready'));
 return t;
end $$;
create function pg_temp.reason(p_customer text,p_task uuid,p_key text) returns jsonb language plpgsql as $$
declare v_products jsonb;r jsonb;begin
 select jsonb_build_array(jsonb_build_object('productId',product,'priceCents',5000,'rationale','Catalog-backed offline fixture.'),jsonb_build_object('productId',second_product,'priceCents',5000,'rationale','Catalog-backed offline fixture.')) into v_products from fixture;
 r:=public.ambassadors_local_reasoning_reserve('northline',p_customer,p_task,2,p_key,repeat('f',64));
 return public.ambassadors_local_reasoning_settle('northline',p_customer,p_task,p_key,repeat('f',64),'ready',jsonb_build_object('summary','Offline model fixture.','message','Fixture picks, never sent.','candidateRationales',v_products),null);
end $$;
create function pg_temp.callbacks(p_start integer,p_revision integer) returns jsonb language sql as $$
 select jsonb_agg(jsonb_build_object('handleHash',lpad((p_start+n)::text,64,'0'),'sourceComponentId','feedback-'||n,'actionName',action,'expiresAt',clock_timestamp()+interval '30 minutes','expectedFeedbackRevision',p_revision) order by n)
 from (values(0,'feedback_more_like_this'),(1,'feedback_not_for_me'),(2,'feedback_clear'),(3,'show_updated_picks')) a(n,action);
$$;
create temporary table sources(label text primary key,id uuid,task_id uuid,handle_start integer,message_id text);
do $$ declare f record;t jsonb;p jsonb;c jsonb;v_customer text;v_contact uuid;v_start integer;v_index integer:=0;begin
 select * into f from fixture;
 foreach v_customer in array array[f.customer,f.other_customer] loop
  t:=pg_temp.prepare(v_customer,'feedback-source-'||gen_random_uuid());perform pg_temp.reason(v_customer,(t->>'id')::uuid,'feedback-source-model-'||gen_random_uuid());
  select id into v_contact from ambassadors_local_contacts.contacts where customer_id=v_customer;
  p:=public.ambassadors_local_telegram_reserve('northline',v_customer,(t->>'id')::uuid,2,'feedback-source-parent-'||gen_random_uuid(),repeat('b',64),encode(public.digest('929911','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
  -- The fixture's intro and child acceptance are persisted through the actual provider settlement APIs.
  perform public.ambassadors_local_telegram_note_intro('northline',v_customer,(t->>'id')::uuid,(select idempotency_key from ambassadors_local_telegram.receipts where id=(p->>'id')::uuid),repeat('b',64),'source-intro-'||v_index);
  v_start:=1+v_index*10;
  c:=public.ambassadors_local_telegram_child_reserve('northline',v_customer,(t->>'id')::uuid,(p->>'id')::uuid,2,f.product,'feedback-source-child-'||gen_random_uuid(),repeat('c',64),encode(public.digest('929911','sha256'),'hex'),pg_temp.callbacks(v_start,0),repeat('a',64),v_contact,1,'transactional_and_proactive');
  perform public.ambassadors_local_telegram_child_settle('northline',v_customer,(t->>'id')::uuid,(c->>'id')::uuid,'accepted','source-card-'||v_index,null,v_contact,1,'transactional_and_proactive');
  insert into sources values(case when v_index=0 then 'first' else 'other' end,(c->>'id')::uuid,(t->>'id')::uuid,v_start,'source-card-'||v_index);
  if v_index=0 then
   c:=public.ambassadors_local_telegram_child_reserve('northline',v_customer,(t->>'id')::uuid,(p->>'id')::uuid,2,f.second_product,'feedback-second-child-'||gen_random_uuid(),repeat('d',64),encode(public.digest('929911','sha256'),'hex'),pg_temp.callbacks(21,0),repeat('a',64),v_contact,1,'transactional_and_proactive');
   perform public.ambassadors_local_telegram_child_settle('northline',v_customer,(t->>'id')::uuid,(c->>'id')::uuid,'accepted','source-second-card',null,v_contact,1,'transactional_and_proactive');
   insert into sources values('second',(c->>'id')::uuid,(t->>'id')::uuid,21,'source-second-card');
  end if;
  v_index:=v_index+1;
 end loop;
end $$;
create function pg_temp.vote(p_handle integer,p_callback text,p_update bigint,p_message text default 'source-card-0') returns jsonb language sql as $$
 select public.ambassadors_local_telegram_feedback_apply('northline',repeat('a',64),encode(public.digest('929911','sha256'),'hex'),lpad(p_handle::text,64,'0'),p_message,p_callback,p_update);
$$;
create function pg_temp.request(p_callback text,p_update bigint) returns jsonb language sql as $$
 select public.ambassadors_local_telegram_feedback_refresh_request('northline',repeat('a',64),encode(public.digest('929911','sha256'),'hex'),lpad('4',64,'0'),'source-card-0',p_callback,p_update);
$$;
create temporary table commands(label text primary key,id uuid);
do $$ declare f record;r jsonb;v_first jsonb;v_command jsonb;v_brain bigint;v_task jsonb;begin
 select * into f from fixture;select brain_revision into v_brain from public.customer_agents where customer_id=f.customer;
 r:=public.ambassadors_local_telegram_product_resolve_callback('northline',encode(public.digest('929911','sha256'),'hex'),lpad('1',64,'0'));
 perform pg_temp.assert(r->>'customerId'=f.customer and r->>'expectedFeedbackRevision'='0','new action resolver preserves signed displayed revision');
 v_first:=pg_temp.vote(1,'feedback-vote-1',1001);
 perform pg_temp.assert(v_first->>'value'='more_like_this' and v_first->>'revision'='1' and v_first->>'changed'='true','explicit positive vote applied');
 perform pg_temp.assert(pg_temp.vote(1,'feedback-vote-1',1001)=v_first and (select brain_revision=v_brain+1 from public.customer_agents where customer_id=f.customer),'callback replay precedes own stale-task rejection and does not bump brain');
 begin perform pg_temp.vote(2,'feedback-vote-1',1001);raise exception 'Changed callback replay';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform pg_temp.vote(1,'feedback-other-query',1001);raise exception 'Update ID reused';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform pg_temp.vote(21,'feedback-other-card',1002,'source-second-card');raise exception 'Other card inherited continuation';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 r:=pg_temp.vote(11,'feedback-other-customer',1003,'source-card-1');
 perform pg_temp.assert(r->>'customerId'=f.other_customer and (select revision=1 from ambassadors_local_feedback.revisions where customer_id=f.customer),'shared chat never transfers customer identity');
 begin perform pg_temp.vote(11,'feedback-forged-message',1004,'source-card-0');raise exception 'Cross-card message mismatch';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
 v_command:=pg_temp.request('feedback-refresh-1',1005);insert into commands values('obsolete',(v_command->>'id')::uuid);
 perform pg_temp.assert(pg_temp.request('feedback-refresh-1',1005)=v_command and pg_temp.request('feedback-refresh-dedup',1006)->>'id'=v_command->>'id','refresh callback replay and new click deduplicate same source/revisions');
 perform pg_temp.assert(not exists(select 1 from ambassadors_local_reasoning.receipts where idempotency_key='telegram-feedback-model-'||(v_command->>'id')),'enqueue does not call or invent model output');
 -- Simulate the ordinary read invalidating the task because this card changed the brain.
 perform public.ambassadors_get_agent_task('northline',f.customer,(select task_id from sources where label='first'));
 r:=pg_temp.vote(3,'feedback-clear-1',1007);
 perform pg_temp.assert(r->>'value'='clear' and r->>'revision'='2' and r->>'changed'='true','Clear follows exact own-card continuation even after ordinary task invalidation');
 perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'not_for_me',2,'feedback-portal-intervened');
 begin perform pg_temp.vote(1,'feedback-after-portal',1008);raise exception 'Portal mutation bypassed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform pg_temp.assert(pg_temp.vote(1,'feedback-vote-1',1001)=v_first,'historical replay remains its original receipt after later portal changes');
 v_command:=pg_temp.request('feedback-refresh-current',1009);insert into commands values('current',(v_command->>'id')::uuid);
 perform pg_temp.assert(v_command->>'feedbackRevision'='3' and v_command->>'taskId' is null,'explicit refresh captures current scope from historical accepted source');
end $$;
-- Lease fences, receipt-based recovery, and late complete proof across policy changes.
do $$ declare f record;v_owner uuid:=gen_random_uuid();v_next_owner uuid:=gen_random_uuid();claim jsonb;guarded jsonb;r jsonb;t jsonb;model jsonb;
 v_id uuid;v_fence bigint;v_contact uuid;p jsonb;c1 jsonb;c2 jsonb;v_key text;v_saved_ref uuid;v_row ambassadors_local_telegram_feedback.refreshes%rowtype;
begin
 select * into f from fixture;select id into v_contact from ambassadors_local_contacts.contacts where customer_id=f.customer;
 update ambassadors_local_telegram_feedback.refreshes set created_at='2000-01-01' where id=(select id from commands where label='obsolete');
 update ambassadors_local_telegram_feedback.refreshes set created_at='2000-01-02' where id=(select id from commands where label='current');
 claim:=public.ambassadors_local_telegram_feedback_refresh_claim(v_owner);v_id:=(claim->'command'->>'id')::uuid;v_fence:=(claim->>'fence')::bigint;
 perform pg_temp.assert(v_id=(select id from commands where label='obsolete'),'claim selected the fixture queued command');
 guarded:=public.ambassadors_local_telegram_feedback_refresh_guard(v_id,v_owner,v_fence);
 perform pg_temp.assert(guarded->'command'->>'state'='skipped' and guarded->'command'->>'reasonCode'='STALE_RECOMMENDATION','superseded scope skips before any effect');
 claim:=public.ambassadors_local_telegram_feedback_refresh_claim(v_owner);v_id:=(claim->'command'->>'id')::uuid;v_fence:=(claim->>'fence')::bigint;
 perform pg_temp.assert(v_id=(select id from commands where label='current'),'current source owns separate command');
 begin perform public.ambassadors_local_telegram_feedback_refresh_guard(v_id,v_next_owner,v_fence);raise exception 'Foreign owner passed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_telegram_feedback_refresh_guard(v_id,v_owner,v_fence+1);raise exception 'Wrong fence passed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_owner,v_fence,'{"rawMessage":"private"}');raise exception 'Raw checkpoint accepted';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
 t:=pg_temp.prepare(f.customer,claim->>'taskKey');
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_owner,v_fence,jsonb_build_object('taskId',t->>'id','taskVersion',2));
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_owner,v_fence,'{"modelStarted":true}');
 model:=pg_temp.reason(f.customer,(t->>'id')::uuid,claim->>'reasoningKey');
 -- Crash after real ready receipt but before checkpoint adoption: exact saved model proof permits resumption.
 update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()-interval '1 second',checked_at='-infinity' where id=v_id;
 claim:=public.ambassadors_local_telegram_feedback_refresh_claim(v_next_owner);v_fence:=(claim->>'fence')::bigint;
 perform pg_temp.assert(claim->'command'->>'id'=v_id::text and claim->'command'->>'reasoningReceiptId'=model->>'id' and v_fence=2,'expired owner safely recovers exact ready model receipt');
 begin perform public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_owner,1,'{}');raise exception 'Old owner changed checkpoint';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_next_owner,v_fence,jsonb_build_object('deliveryStarted',true,'requiredProductIds',jsonb_build_array(f.product)));raise exception 'Partial initial set accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_next_owner,v_fence,jsonb_build_object('deliveryStarted',true,'requiredProductIds',jsonb_build_array(f.product,f.second_product)));
 v_key:=claim->>'deliveryKey';
 p:=public.ambassadors_local_telegram_reserve('northline',f.customer,(t->>'id')::uuid,2,v_key,repeat('b',64),encode(public.digest('929911','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 perform public.ambassadors_local_telegram_note_intro('northline',f.customer,(t->>'id')::uuid,v_key,repeat('b',64),'refresh-intro');
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,v_next_owner,v_fence,jsonb_build_object('deliveryReceiptId',p->>'id'));
 c1:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,(t->>'id')::uuid,(p->>'id')::uuid,2,f.product,'feedback-refresh-card-one',repeat('c',64),encode(public.digest('929911','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 c2:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,(t->>'id')::uuid,(p->>'id')::uuid,2,f.second_product,'feedback-refresh-card-two',repeat('d',64),encode(public.digest('929911','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 perform public.ambassadors_local_telegram_child_settle('northline',f.customer,(t->>'id')::uuid,(c1->>'id')::uuid,'accepted','refresh-card-one',null,v_contact,1,'transactional_and_proactive');
 begin perform public.ambassadors_local_telegram_feedback_refresh_finish(v_id,v_next_owner,v_fence,'accepted',null);raise exception 'Intro and one child promoted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()-interval '1 second',checked_at='-infinity' where id=v_id;
 perform public.ambassadors_local_telegram_feedback_refresh_claim(v_owner);
 perform pg_temp.assert((select state='needs_attention' and reason_code='PROVIDER_OUTCOME_UNKNOWN' from ambassadors_local_telegram_feedback.refreshes where id=v_id),'partial provider outcome is attention, never auto-resend');
 r:=pg_temp.request('feedback-refresh-no-retry',1010);
 perform pg_temp.assert(r->>'id'=v_id::text and r->>'state'='needs_attention','new callback does not obtain new keys for uncertain command');
 -- Request deadlines stay immutable; late real acceptance survives later contact or context changes.
 begin update ambassadors_local_telegram_feedback.refreshes set expires_at=clock_timestamp()-interval '1 second' where id=v_id;raise exception 'Request deadline mutated';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 update ambassadors_local_contacts.contacts set revision=2,status='revoked' where id=v_contact;
 perform public.ambassadors_local_telegram_child_settle('northline',f.customer,(t->>'id')::uuid,(c2->>'id')::uuid,'accepted','refresh-card-two',null,v_contact,1,'transactional_and_proactive');
 select * into v_row from ambassadors_local_telegram_feedback.refreshes where id=v_id;
 v_saved_ref:=v_row.reasoning_receipt_id;v_row.reasoning_receipt_id:=null;
 perform pg_temp.assert(not ambassadors_local_telegram_feedback.delivery_proven(v_row),'full cards without saved genuine reasoning reference do not prove full command');
 v_row.reasoning_receipt_id:=gen_random_uuid();
 perform pg_temp.assert(not ambassadors_local_telegram_feedback.delivery_proven(v_row),'wrong model reference cannot borrow delivery proof');
 v_row.reasoning_receipt_id:=v_saved_ref;
 perform pg_temp.assert(ambassadors_local_telegram_feedback.delivery_proven(v_row),'complete exact model and card proof survives policy supersession');
 update ambassadors_local_telegram_feedback.refreshes set checked_at='-infinity' where id=v_id;
 perform public.ambassadors_local_telegram_feedback_refresh_claim(v_owner);
 perform pg_temp.assert((select state='accepted' and reasoning_receipt_id=v_saved_ref and delivery_receipt_id=(p->>'id')::uuid from ambassadors_local_telegram_feedback.refreshes where id=v_id),'late complete evidence reconciles accepted without current eligibility');
 begin perform pg_temp.vote(1,'feedback-revoked',1011);raise exception 'Revoked contact applied';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
 update ambassadors_local_contacts.contacts set revision=1,status='active' where id=v_contact;
 update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()-interval '1 second' where handle_hash=lpad('1',64,'0');
 begin perform pg_temp.vote(1,'feedback-expired',1012);raise exception 'Expired callback applied';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
end $$;
-- A crash after the model reservation has no proof: never regenerate under a new key.
do $$ declare f record;r jsonb;claim jsonb;t jsonb;owner uuid:=gen_random_uuid();v_id uuid;v_fence bigint;begin
 select * into f from fixture;
 perform public.ambassadors_local_recommendation_feedback_set('northline',f.customer,f.product,'clear',3,'feedback-clear-for-unknown');
 r:=pg_temp.request('feedback-refresh-unknown-model',1013);v_id:=(r->>'id')::uuid;
 update ambassadors_local_telegram_feedback.refreshes set created_at='2000-01-03' where id=v_id;
 claim:=public.ambassadors_local_telegram_feedback_refresh_claim(owner);v_fence:=(claim->>'fence')::bigint;
 perform pg_temp.assert(claim->'command'->>'id'=v_id::text,'unknown-model fixture claimed');
 t:=pg_temp.prepare(f.customer,claim->>'taskKey');
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(v_id,owner,v_fence,jsonb_build_object('taskId',t->>'id','taskVersion',2,'modelStarted',true));
 perform public.ambassadors_local_reasoning_reserve('northline',f.customer,(t->>'id')::uuid,2,claim->>'reasoningKey',repeat('f',64));
 update ambassadors_local_telegram_feedback.refreshes set lease_until=clock_timestamp()-interval '1 second',checked_at='-infinity' where id=v_id;
 perform public.ambassadors_local_telegram_feedback_refresh_claim(gen_random_uuid());
 perform pg_temp.assert((select state='needs_attention' from ambassadors_local_telegram_feedback.refreshes where id=v_id),'unproven model never automatically replayed');
 perform pg_temp.assert(pg_temp.request('feedback-refresh-unknown-again',1014)->>'id'=v_id::text,'uncertain model command identity remains stable');
 r:=public.ambassadors_local_telegram_feedback_refresh_list('northline','manager_demo',f.customer);
 perform pg_temp.assert(jsonb_array_length(r->'commands')=3 and r::text !~ 'botDigest|chat|fingerprint|taskKey|reasoningKey|deliveryKey|checkpoint|candidateRationales','staff list metadata only');
 begin perform public.ambassadors_local_telegram_feedback_refresh_list('northline',f.customer,f.customer);raise exception 'Customer used staff list';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 perform pg_temp.assert(not has_schema_privilege('anon','ambassadors_local_telegram_feedback','usage') and not has_table_privilege('authenticated','ambassadors_local_telegram_feedback.callbacks','select'),'callback receipts and handles remain private');
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_telegram_feedback_refresh_claim(uuid,integer)','execute'),'browser roles cannot claim refresh effects');
 perform pg_temp.assert((select count(*)=5 from pg_constraint where connamespace='ambassadors_local_telegram_feedback'::regnamespace and contype='f' and confrelid='public.customers'::regclass and confdeltype='c'),'all private feedback tables reset with customer deletion');
 perform pg_temp.assert(not exists(select 1 from public.orders where customer_id in(f.customer,f.other_customer)),'Telegram feedback and refresh fixtures never create commerce');
end $$;
-- The signed source deadline and the bounded request window stop effects, not historical proof.
do $$ declare r jsonb;c jsonb;v_id uuid;v_owner uuid:=gen_random_uuid();v_deadline timestamptz;begin
 update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()+interval '200 milliseconds' where handle_hash=lpad('14',64,'0') returning expires_at into v_deadline;
 r:=public.ambassadors_local_telegram_feedback_refresh_request('northline',repeat('a',64),encode(public.digest('929911','sha256'),'hex'),lpad('14',64,'0'),'source-card-1','feedback-expiring-request',1015);
 v_id:=(r->>'id')::uuid;
 perform pg_temp.assert((select expires_at=v_deadline and expires_at<=created_at+interval '15 minutes' from ambassadors_local_telegram_feedback.refreshes where id=v_id),'request deadline cannot extend source expiry or fifteen minutes');
 update ambassadors_local_telegram_feedback.refreshes set created_at='1999-01-01' where id=v_id;
 perform pg_sleep(0.3);
 c:=public.ambassadors_local_telegram_feedback_refresh_claim(v_owner);
 perform pg_temp.assert(c->'command'->>'id'=v_id::text,'expired fixture command claimed for policy check');
 c:=public.ambassadors_local_telegram_feedback_refresh_guard(v_id,v_owner,(c->>'fence')::bigint);
 perform pg_temp.assert(c->'command'->>'state'='skipped' and c->'command'->>'reasonCode'='REQUEST_EXPIRED','expired request stops before any effect');
 perform pg_temp.assert((select checkpoint='{}'::jsonb and task_id is null and reasoning_receipt_id is null and delivery_receipt_id is null from ambassadors_local_telegram_feedback.refreshes where id=v_id),'expired request has no task/model/delivery checkpoint');
 update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()+interval '2 minutes' where handle_hash=lpad('14',64,'0');
 r:=public.ambassadors_local_telegram_feedback_refresh_request('northline',repeat('a',64),encode(public.digest('929911','sha256'),'hex'),lpad('14',64,'0'),'source-card-1','feedback-expiring-request-repeat',1016);
 perform pg_temp.assert(r->>'id'=v_id::text and r->>'state'='skipped' and (select expires_at<clock_timestamp() from ambassadors_local_telegram_feedback.refreshes where id=v_id),'repeat click cannot renew expired command keys');
end $$;
rollback;
select 'PASSED: signed feedback continuation, callback replay, refresh leases and exact model/card proof, optional memory and private reset boundaries; all fixtures rolled back';
