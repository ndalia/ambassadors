-- C15 uses real storage RPCs and offline provider fixtures only; all changes roll back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
 if exists(select 1 from ambassadors_local_customer_experiences.commands where state in ('queued','running','needs_attention')) then raise exception 'Run C15 rollback regression only with an idle manual queue';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'experience-product-'||gen_random_uuid() product,'experience-product-'||gen_random_uuid() second_product;
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) select id,'northline','Experience fixture','shirts','olive',array['technical'],5000,false from fixture cross join lateral(values(product),(second_product)) ids(id);
insert into public.inventory(id,org_id,product_id,location_id,qty) select id||'-online','northline',id,'ONLINE',10 from fixture cross join lateral(values(product),(second_product)) ids(id);
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('a',64);
create function pg_temp.customer() returns text language plpgsql as $$ declare v_id text:='experience-customer-'||gen_random_uuid();begin
 insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(v_id,'northline','Experience fixture','new','M',10000,true);
 insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision) values('northline',v_id,repeat('a',64),'929911','shared_demo','active','transactional_and_proactive',1);
 return v_id;
end $$;
create function pg_temp.enqueue(p_customer text,p_key text default null,p_enabled boolean default true) returns jsonb language sql as $$
 select public.ambassadors_local_customer_experience_enqueue('northline','manager_demo',p_customer,coalesce(p_key,'experience-'||gen_random_uuid()),p_enabled,repeat('a',64));
$$;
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
create function pg_temp.stage(p_customer text) returns jsonb language plpgsql as $$ declare r jsonb;c jsonb;t jsonb;begin
 r:=pg_temp.enqueue(p_customer);c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 perform pg_temp.assert(c->'command'->>'id'=r->>'id','queued command claimed');
 t:=pg_temp.prepare(p_customer,c->>'taskKey');
 return public.ambassadors_local_customer_experience_checkpoint((r->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint,jsonb_build_object('taskId',t->>'id','taskVersion',2,'modelStarted',true));
end $$;
create function pg_temp.ready(c jsonb) returns jsonb language plpgsql as $$ declare r jsonb;begin
 r:=pg_temp.reason(c->'command'->>'customerId',(c->'checkpoint'->>'taskId')::uuid,c->>'reasoningKey');
 return public.ambassadors_local_customer_experience_checkpoint((c->'command'->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint,jsonb_build_object('reasoningReceiptId',r->>'id'));
end $$;
create function pg_temp.delivery(c jsonb) returns jsonb language plpgsql as $$ declare r jsonb;v_products jsonb;begin
 select jsonb_build_array(product,second_product) into v_products from fixture;
 r:=public.ambassadors_local_customer_experience_checkpoint((c->'command'->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint,jsonb_build_object('deliveryStarted',true,'requiredProductIds',v_products));
 return public.ambassadors_local_telegram_reserve('northline',c->'command'->>'customerId',(c->'checkpoint'->>'taskId')::uuid,2,c->>'deliveryKey',repeat('b',64),encode(public.digest('929911','sha256'),'hex'),'[]',repeat('a',64),(c->>'contactId')::uuid,1,'transactional_and_proactive');
end $$;
create function pg_temp.card(c jsonb,p_parent uuid,p_product text,p_settle boolean default true) returns uuid language plpgsql as $$ declare r jsonb;v_key text;begin
 v_key:='telegram-card-'||encode(public.digest(convert_to(p_parent::text,'UTF8')||decode('00','hex')||convert_to(p_product,'UTF8'),'sha256'),'hex');
 r:=public.ambassadors_local_telegram_child_reserve('northline',c->'command'->>'customerId',(c->'checkpoint'->>'taskId')::uuid,p_parent,2,p_product,v_key,repeat('c',64),encode(public.digest('929911','sha256'),'hex'),'[]',repeat('a',64),(c->>'contactId')::uuid,1,'transactional_and_proactive');
 if p_settle then perform public.ambassadors_local_telegram_child_settle('northline',c->'command'->>'customerId',(c->'checkpoint'->>'taskId')::uuid,(r->>'id')::uuid,'accepted','offline-card-'||p_product,null,(c->>'contactId')::uuid,1,'transactional_and_proactive');end if;
 return (r->>'id')::uuid;
end $$;
create temporary table saved(label text primary key,claim jsonb);
-- Enqueue decisions persist and exact replay precedes changed consent/config.
do $$ declare u text;r jsonb;v_detail text;begin
 u:=pg_temp.customer();r:=pg_temp.enqueue(u,'experience-disabled',false);
 perform pg_temp.assert(r->>'state'='skipped' and r->>'reasonCode'='TRANSPORT_DISABLED','disabled transport is durable');
 perform pg_temp.assert(not exists(select 1 from public.customer_agents where customer_id=u),'disabled command does not bootstrap agent');
 update public.customers set consented=false where id=u;
 perform pg_temp.assert(pg_temp.enqueue(u,'experience-disabled',true)->>'id'=r->>'id','exact replay before changed policy');
 r:=pg_temp.enqueue(u);perform pg_temp.assert(r->>'reasonCode'='CONSENT_REQUIRED','no grant from enqueue');
 update public.customers set consented=true where id=u;
 update ambassadors_local_contacts.contacts set status='revoked' where customer_id=u;
 r:=pg_temp.enqueue(u);perform pg_temp.assert(r->>'reasonCode'='CONTACT_UNAVAILABLE','missing contact durable skip');
 u:=pg_temp.customer();r:=pg_temp.enqueue(u,'experience-active');
 perform pg_temp.assert(exists(select 1 from public.customer_agents where customer_id=u),'eligible command canonically creates missing agent');
 begin perform pg_temp.enqueue(u,'experience-new-key');raise exception 'active bypass';exception when raise_exception then get stacked diagnostics v_detail=PG_EXCEPTION_DETAIL;perform pg_temp.assert(sqlerrm='CONFLICT' and v_detail::jsonb->>'commandId'=r->>'id','fresh key cannot bypass active');end;
 begin perform pg_temp.enqueue(pg_temp.customer(),'experience-active');raise exception 'key owner changed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 update ambassadors_local_customer_experiences.commands set expires_at=clock_timestamp()-interval '1 second' where id=(r->>'id')::uuid;
 r:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 r:=public.ambassadors_local_customer_experience_guard((r->'command'->>'id')::uuid,(r->>'owner')::uuid,(r->>'fence')::bigint);
 perform pg_temp.assert(r->'command'->>'reasonCode'='REQUEST_EXPIRED' and r->'command'->>'state'='skipped','deadline stops new work');
end $$;
-- Safe task prep resumes; unknown model does not receive another lease until exact ready proof.
do $$ declare u text;c jsonb;r jsonb;t jsonb;v_id uuid;v_owner uuid;v_fence bigint;begin
 u:=pg_temp.customer();r:=pg_temp.enqueue(u);c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);v_id:=(r->>'id')::uuid;v_owner:=(c->>'owner')::uuid;v_fence:=(c->>'fence')::bigint;
 perform pg_temp.assert(public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120) is null,'second worker cannot claim live lease');
 t:=pg_temp.prepare(u,c->>'taskKey');
 update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()-interval '1 second' where id=v_id;
 c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 perform pg_temp.assert(c->'command'->>'id'=v_id::text and c->'command'->>'attempt'='2' and c->>'taskKey'='customer-experience-task-'||v_id,'reclaim keeps stable task key and actual attempt');
 begin perform public.ambassadors_local_customer_experience_guard(v_id,v_owner,v_fence);raise exception 'stale owner';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 c:=public.ambassadors_local_customer_experience_checkpoint(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint,jsonb_build_object('taskId',t->>'id','taskVersion',2,'modelStarted',true));
 update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()-interval '1 second' where id=v_id;
 perform pg_temp.assert(public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120) is null,'unknown model is never rerun');
 r:=public.ambassadors_local_customer_experience_get('northline','operator_demo',v_id);perform pg_temp.assert(r->>'state'='needs_attention','unknown model visible');
 perform pg_temp.reason(u,(t->>'id')::uuid,c->>'reasoningKey');
 update ambassadors_local_customer_experiences.commands set reason_code='INTERNAL_ERROR' where id=v_id;
 c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 perform pg_temp.assert(c->'command'->>'id'=v_id::text and c->'checkpoint'->>'reasoningReceiptId' is not null,'late exact ready proof resumes after transient internal error');
 perform public.ambassadors_local_customer_experience_finish(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint,'failed','INTERNAL_ERROR');
end $$;
-- Exact model key and immutable checkpoint binding are required.
do $$ declare u text;c jsonb;r jsonb;begin
 u:=pg_temp.customer();c:=pg_temp.stage(u);r:=pg_temp.reason(u,(c->'checkpoint'->>'taskId')::uuid,'experience-wrong-model-'||gen_random_uuid());
 begin perform public.ambassadors_local_customer_experience_checkpoint((c->'command'->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint,jsonb_build_object('reasoningReceiptId',r->>'id'));raise exception 'wrong model proof';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()-interval '1 second' where id=(c->'command'->>'id')::uuid;
 perform pg_temp.assert(public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120) is null,'unrelated ready receipt does not recover');
 insert into saved values('wrong-model',c);
end $$;
-- Partial cards remain uncertain and C13 acknowledgments confer no retry authority.
do $$ declare u text;c jsonb;p jsonb;v_child uuid;f record;r jsonb;v_review jsonb;v_before jsonb;begin
 select * into f from fixture;u:=pg_temp.customer();c:=pg_temp.ready(pg_temp.stage(u));p:=pg_temp.delivery(c);
 perform public.ambassadors_local_telegram_note_intro('northline',u,(c->'checkpoint'->>'taskId')::uuid,c->>'deliveryKey',repeat('b',64),'offline-intro');
 perform pg_temp.card(c,(p->>'id')::uuid,f.product);v_child:=pg_temp.card(c,(p->>'id')::uuid,f.second_product,false);
 update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()-interval '1 second' where id=(c->'command'->>'id')::uuid;
 perform pg_temp.assert(public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120) is null,'partial cards never resend');
 r:=public.ambassadors_local_customer_experience_get('northline','manager_demo',(c->'command'->>'id')::uuid);
 perform pg_temp.assert(r->>'state'='needs_attention' and r->'effectiveOutcome'='null'::jsonb,'partial delivery not accepted');
 v_before:=to_jsonb(q) from ambassadors_local_customer_experiences.commands q where id=(c->'command'->>'id')::uuid;
 v_review:=public.ambassadors_local_automation_reviews_acknowledge('northline','manager_demo','manual_experience',(c->'command'->>'id')::uuid,(r->>'version')::integer,0,'Provider outcome investigated; await exact saved proof.','experience-review-'||gen_random_uuid());
 perform pg_temp.assert(v_review->>'reviewPhase'='delivery' and (select to_jsonb(q)=v_before from ambassadors_local_customer_experiences.commands q where id=(c->'command'->>'id')::uuid),'review does not mutate source');
 begin perform pg_temp.enqueue(u);raise exception 'review retried';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 -- A response already authorized before opt-out can arrive after expiry/revocation.
 update public.customers set consented=false where id=u;
 update ambassadors_local_customer_experiences.commands set expires_at=clock_timestamp()-interval '1 second' where id=(c->'command'->>'id')::uuid;
 update ambassadors_local_workflow_jobs.config set enabled=false;
 perform public.ambassadors_local_telegram_child_settle('northline',u,(c->'checkpoint'->>'taskId')::uuid,v_child,'accepted','offline-late-card',null,(c->>'contactId')::uuid,1,'transactional_and_proactive');
 r:=public.ambassadors_local_customer_experience_get('northline','manager_demo',(c->'command'->>'id')::uuid);
 perform pg_temp.assert(r->>'effectiveOutcome'='accepted','late complete proof before wrapper recovery wins over revoked policy');
 perform pg_temp.assert(public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120) is null,'historical reconciliation does not start work');
 r:=public.ambassadors_local_customer_experience_get('northline','manager_demo',(c->'command'->>'id')::uuid);perform pg_temp.assert(r->>'state'='accepted','complete proof reconciles after expiry/disabled transport');
 r:=public.ambassadors_local_automation_reviews_get('northline','manager_demo','manual_experience',(c->'command'->>'id')::uuid);
 perform pg_temp.assert(r->>'effectiveOutcome'='accepted' and jsonb_array_length(r->'reviewHistory')=1 and r->'review'->>'canAcknowledge'='false','late proof retains immutable investigation history');
 insert into saved values('accepted',c);update ambassadors_local_workflow_jobs.config set enabled=true;
end $$;
-- Timestamp excludes wrapper reconciliation and later unrelated messages; proof uses canonical card keys.
do $$ declare c jsonb;r ambassadors_local_customer_experiences.commands%rowtype;v_time timestamptz;v_parent uuid;v_count integer;begin
 select claim into c from saved where label='accepted';select * into r from ambassadors_local_customer_experiences.commands where id=(c->'command'->>'id')::uuid;
 v_time:=ambassadors_local_customer_experiences.accepted_at(r);select id into v_parent from ambassadors_local_telegram.receipts where idempotency_key=c->>'deliveryKey';
 update ambassadors_local_telegram.receipts set updated_at=clock_timestamp()+interval '1 hour' where id=v_parent;
 perform pg_temp.assert(ambassadors_local_customer_experiences.accepted_at(r)=v_time,'later parent settlement does not move acceptance');
 select (public.ambassadors_local_relationship_outcomes('northline','manager_demo')->'marketing'->>'promotionsAccepted')::integer into v_count;
 perform pg_temp.assert(v_count>=1,'proven manual command included in promotions');
 update ambassadors_local_telegram.children set idempotency_key='wrong-card-'||id where parent_id=v_parent;
 perform pg_temp.assert(not ambassadors_local_customer_experiences.delivery_proven(r),'noncanonical child keys cannot prove initial send');
 perform pg_temp.assert((public.ambassadors_local_relationship_outcomes('northline','manager_demo')->'marketing'->>'promotionsAccepted')::integer=v_count-1,'command counted exactly once only with exact proof');
end $$;
-- Policy changes block any new model/delivery, including late ready results after the deadline.
do $$ declare u text;c jsonb;r jsonb;begin
 u:=pg_temp.customer();c:=pg_temp.stage(u);perform pg_temp.reason(u,(c->'checkpoint'->>'taskId')::uuid,c->>'reasoningKey');
 update ambassadors_local_customer_experiences.commands set lease_until=clock_timestamp()-interval '1 second',expires_at=clock_timestamp()-interval '1 second' where id=(c->'command'->>'id')::uuid;
 perform pg_temp.assert(public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120) is null,'late ready after deadline starts no delivery');
 r:=public.ambassadors_local_customer_experience_get('northline','manager_demo',(c->'command'->>'id')::uuid);perform pg_temp.assert(r->>'reasonCode'='REQUEST_EXPIRED','expired ready result recorded');
 u:=pg_temp.customer();r:=pg_temp.enqueue(u);c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 update public.customer_agents set brain_revision=brain_revision+1 where customer_id=u;
 c:=public.ambassadors_local_customer_experience_guard((r->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint);
 perform pg_temp.assert(c->'command'->>'reasonCode'='STALE_RECOMMENDATION','catalog/brain drift stops work');
 u:=pg_temp.customer();r:=pg_temp.enqueue(u);c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 update ambassadors_local_contacts.contacts set revision=revision+1 where customer_id=u;
 c:=public.ambassadors_local_customer_experience_guard((r->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint);
 perform pg_temp.assert(c->'command'->>'reasonCode'='CONTACT_CHANGED','contact drift stops work');
end $$;
-- Each independent captured context fence stops new effects; checkpoint input cannot invent acceptance.
do $$ declare u text;c jsonb;r jsonb;v_id uuid;begin
 u:=pg_temp.customer();r:=pg_temp.enqueue(u);c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);v_id:=(r->>'id')::uuid;
 begin perform public.ambassadors_local_customer_experience_checkpoint(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint,'{"entryPoint":"forged"}');raise exception 'extra checkpoint key';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
 begin perform public.ambassadors_local_customer_experience_finish(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint,'accepted',null);raise exception 'unproven acceptance';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 insert into ambassadors_local_feedback.revisions(customer_id,org_id,revision) values(u,'northline',1);
 c:=public.ambassadors_local_customer_experience_guard(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint);
 perform pg_temp.assert(c->'command'->>'reasonCode'='STALE_RECOMMENDATION','feedback revision drift stops work');
 u:=pg_temp.customer();r:=pg_temp.enqueue(u);c:=public.ambassadors_local_customer_experience_claim(gen_random_uuid(),120);
 update ambassadors_local_workflow_jobs.config set enabled=false;
 c:=public.ambassadors_local_customer_experience_guard((r->>'id')::uuid,(c->>'owner')::uuid,(c->>'fence')::bigint);
 perform pg_temp.assert(c->'command'->>'reasonCode'='TRANSPORT_DISABLED','disabled transport after enqueue stops work');
 update ambassadors_local_workflow_jobs.config set enabled=true;
 u:=pg_temp.customer();c:=pg_temp.ready(pg_temp.stage(u));v_id:=(c->'command'->>'id')::uuid;
 begin perform public.ambassadors_local_customer_experience_checkpoint(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint,jsonb_build_object('deliveryStarted',true,'requiredProductIds',jsonb_build_array('forged')));raise exception 'wrong required set';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform public.ambassadors_local_customer_experience_finish(v_id,(c->>'owner')::uuid,(c->>'fence')::bigint,'failed','INTERNAL_ERROR');
end $$;
-- Metadata-only staff boundaries and list count before limit.
do $$ declare u text;r jsonb;begin
 u:=pg_temp.customer();for i in 1..52 loop perform pg_temp.enqueue(u,'experience-bounded-'||i,false);end loop;
 r:=public.ambassadors_local_customer_experience_list('northline','operator_demo',u);
 perform pg_temp.assert(r->>'total'='52' and jsonb_array_length(r->'commands')=50,'list total before newest fifty bound');
 perform pg_temp.assert(not ((r->'commands'->0) ?| array['botDigest','contactId','owner','checkpoint','idempotencyKey']),'public metadata omits private bindings');
 begin perform public.ambassadors_local_customer_experience_list('northline',u,null);raise exception 'customer staff access';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_customer_experience_enqueue(text,text,text,text,boolean,text)','execute'),'anonymous RPC execution denied');
 perform pg_temp.assert(not has_table_privilege('authenticated','ambassadors_local_customer_experiences.commands','select'),'authenticated table reads denied');
end $$;
rollback;
