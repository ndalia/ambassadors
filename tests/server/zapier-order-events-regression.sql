-- Real local SQL paths with synthetic offline provider evidence; every change rolls back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'merchant-'||gen_random_uuid() customer,'merchant-other-'||gen_random_uuid() other_customer,'merchant-none-'||gen_random_uuid() no_customer,
 'merchant-product-'||gen_random_uuid() product,'merchant-product-'||gen_random_uuid() second_product,'merchant-bought-'||gen_random_uuid() purchased_product,date_trunc('milliseconds',clock_timestamp()) occurred;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select id,'northline','Merchant fixture','new','M',10000,true from fixture cross join lateral(values(customer),(other_customer),(no_customer)) ids(id);
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) select id,'northline','Merchant fixture product','shirts','olive',array['technical'],5000,false from fixture cross join lateral(values(product),(second_product),(purchased_product)) ids(id);
insert into public.inventory(id,org_id,product_id,location_id,qty) select id||'-online','northline',id,'ONLINE',10 from fixture cross join lateral(values(product),(second_product),(purchased_product)) ids(id);
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
 select 'northline',id,repeat('a',64),'929922','shared_demo','active',purpose,1 from fixture cross join lateral(values(customer,'transactional_and_proactive'),(other_customer,'transactional'),(no_customer,'transactional_and_proactive')) ids(id,purpose);
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('a',64);
update ambassadors_local_workflows.rules set enabled=true;
select public.ambassadors_resolve_customer_agent('northline',customer) from fixture;
select public.ambassadors_local_context_preference('northline',other_customer,'transactional','merchant-transactional-choice') from fixture;
select public.ambassadors_local_context_preference('northline',no_customer,'none','merchant-none-choice') from fixture;
create temporary table before_profiles as select c.id,to_jsonb(c) profile,coalesce(to_jsonb(p),'null') context from public.customers c left join ambassadors_local_context.profiles p on p.customer_id=c.id where c.id in(select customer from fixture union all select other_customer from fixture union all select no_customer from fixture);
create temporary table saved(label text primary key,body jsonb);
create function pg_temp.ingest(p_event text,p_order text,p_customer text,p_at timestamptz,p_total integer default 7300) returns jsonb language sql as $$
 select public.ambassadors_local_zapier_order_event('northline',p_event,p_order,p_customer,purchased_product,2,p_total,'USD',p_at,true,repeat('a',64)) from fixture;
$$;
do $$ declare f record;r jsonb;r2 jsonb;v_brain bigint;begin
 select * into f from fixture;select brain_revision into v_brain from public.customer_agents where customer_id=f.customer;
 r:=pg_temp.ingest('merchant-event-main','merchant-order-main',f.customer,f.occurred);insert into saved values('main',r);
 perform pg_temp.assert(r->>'status'='recorded' and jsonb_array_length(r->'notificationIds')=2,'one fact and two decisions recorded');
 perform pg_temp.assert(pg_temp.ingest('merchant-event-main','merchant-order-main',f.customer,f.occurred)=r,'exact event saved replay');
 r2:=pg_temp.ingest('merchant-event-second','merchant-order-main',f.customer,f.occurred);
 perform pg_temp.assert(r2->>'status'='duplicate_order' and r2->>'purchaseFactId'=r->>'purchaseFactId' and r2->'notificationIds'=r->'notificationIds','different event same order preserves fact and decisions');
 perform pg_temp.assert((select brain_revision=v_brain+1 from public.customer_agents where customer_id=f.customer),'effective fact ticks existing brain once');
 begin perform pg_temp.ingest('merchant-event-main','merchant-order-main',f.customer,f.occurred,1);raise exception 'Changed event accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 r2:=pg_temp.ingest('merchant-order-changed','merchant-order-main',f.other_customer,f.occurred);
 perform pg_temp.assert(r2->>'reason'='ORDER_SCOPE_CHANGED' and r2->'purchaseFactId'='null'::jsonb and r2->'notificationIds'='[]'::jsonb,'cross-customer external order cannot retarget or disclose jobs');
 r2:=pg_temp.ingest('merchant-future-event','merchant-order-future',f.customer,f.occurred+interval '6 minutes');
 perform pg_temp.assert(r2->>'reason'='EVENT_TIME_IN_FUTURE' and r2->'purchaseFactId'='null'::jsonb,'future event saves conflict without fact');
 r2:=pg_temp.ingest('merchant-old-event','merchant-order-old',f.other_customer,f.occurred-interval '1 day');
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and state='skipped' and reason_code='REQUEST_EXPIRED'),'old event records history with skipped messages');
 r2:=pg_temp.ingest('merchant-transactional-event','merchant-order-transactional',f.other_customer,f.occurred);insert into saved values('transactional',r2);
 perform pg_temp.assert((select state='queued' from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and workflow_id='purchase_confirmation'),'transactional confirmation allowed');
 perform pg_temp.assert((select state='skipped' and reason_code='PROMOTIONS_DISABLED' from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and workflow_id='personalized_followup'),'transactional promotion denied');
 perform pg_temp.assert(not exists(select 1 from public.customer_agents where customer_id=f.other_customer),'import never bootstraps agent or grants memory consent');
 r2:=public.ambassadors_local_zapier_order_event('northline','merchant-disabled-event','merchant-disabled-order',f.other_customer,f.purchased_product,1,5000,'USD',f.occurred,false,repeat('a',64));
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and state='skipped' and reason_code='TRANSPORT_DISABLED' and bot_digest is null and contact_id is null),'disabled transport captured before enqueue with no destination');
 perform pg_temp.assert(public.ambassadors_local_zapier_order_event('northline','merchant-disabled-event','merchant-disabled-order',f.other_customer,f.purchased_product,1,5000,'USD',f.occurred,true,repeat('a',64))=r2,'reenabling transport cannot alter exact event receipt');
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and state='skipped' and reason_code='TRANSPORT_DISABLED'),'reenabling never retroactively queues disabled event');
 r2:=public.ambassadors_local_zapier_order_event('northline','merchant-digest-mismatch','merchant-digest-order',f.other_customer,f.purchased_product,1,5000,'USD',f.occurred,true,repeat('b',64));
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and state='skipped' and reason_code='TRANSPORT_DISABLED'),'rotated runtime digest cannot borrow saved DB configuration');
 r2:=public.ambassadors_local_zapier_order_event('northline','merchant-snapshot-omitted','merchant-snapshot-order',f.other_customer,f.purchased_product,1,5000,'USD',f.occurred);
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and state='skipped' and reason_code='TRANSPORT_DISABLED'),'omitted runtime snapshot fails closed');
 perform pg_temp.assert(to_regprocedure('public.ambassadors_local_zapier_order_event(text,text,text,text,text,integer,integer,text,timestamptz)') is null,'unsafe old overload removed');

 r2:=pg_temp.ingest('merchant-none-event','merchant-order-none',f.no_customer,f.occurred);
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(r2->>'purchaseFactId')::uuid and state='skipped' and reason_code='MESSAGING_DISABLED'),'none blocks both decisions with the exact messaging reason');
 perform pg_temp.assert(not exists(select 1 from before_profiles b join public.customers c on c.id=b.id left join ambassadors_local_context.profiles p on p.customer_id=c.id where b.profile is distinct from to_jsonb(c) or b.context is distinct from coalesce(to_jsonb(p),'null')),'profiles and messaging unchanged');
 perform pg_temp.assert((select bool_and(qty=10) from public.inventory where product_id in(f.product,f.second_product,f.purchased_product)) and not exists(select 1 from public.orders where customer_id in(f.customer,f.other_customer,f.no_customer)) and not exists(select 1 from public.demo_consents where customer_id in(f.customer,f.other_customer,f.no_customer)),'facts never move inventory or create commerce consent/orders');
 perform pg_temp.assert(public.ambassadors_local_merchant_order_history('northline',f.customer,f.customer)->0->>'source'='merchant_reported','history explicitly marked');
 begin perform public.ambassadors_local_merchant_order_history('northline',f.other_customer,f.customer);raise exception 'Foreign history exposed';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_local_merchant_order_source('northline',f.customer,f.customer);raise exception 'Customer used staff source';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 -- Isolate fixture work from any existing demo queue without changing persistent rows.
 update ambassadors_local_merchant.notifications set state='skipped' where customer_id in(f.customer,f.other_customer,f.no_customer);
 update ambassadors_local_merchant.notifications set state='queued',created_at='1990-01-01' where purchase_fact_id=(r->>'purchaseFactId')::uuid and workflow_id='purchase_confirmation';
end $$;
-- Confirmation reservation and original-owner late evidence, with no effect replay.
do $$ declare f record;c jsonb;q jsonb;r jsonb;v_id uuid;v_owner uuid:=gen_random_uuid();v_fence bigint;v_res uuid;v_contact uuid;v_row ambassadors_local_merchant.notifications%rowtype;begin
 select * into f from fixture;c:=public.ambassadors_local_merchant_order_claim(v_owner);v_id:=(c->'notification'->>'id')::uuid;v_fence:=(c->>'fence')::bigint;v_contact:=(c->>'contactId')::uuid;
 perform pg_temp.assert(c->'notification'->>'customerId'=f.customer and c->'purchase'->>'externalOrderId'='merchant-order-main','claim derives exact private fact');
 begin perform public.ambassadors_local_merchant_order_guard(v_id,gen_random_uuid(),v_fence);raise exception 'Foreign lease accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_merchant_order_guard(v_id,v_owner,v_fence+1);raise exception 'Old fence accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 q:=public.ambassadors_local_merchant_order_confirmation_reserve(v_id,v_owner,v_fence);v_res:=(q->>'reservationId')::uuid;
 perform pg_temp.assert(q->>'newlyReserved'='true' and q->'checkpoint'->>'deliveryStarted'='true','reservation before provider marker');
 perform pg_temp.assert(public.ambassadors_local_merchant_order_confirmation_reserve(v_id,v_owner,v_fence)->>'newlyReserved'='false','same reservation cannot send again');
 perform public.ambassadors_local_merchant_order_confirmation_settle(v_id,v_owner,v_fence,v_res,'unknown',null,'PROVIDER_OUTCOME_UNKNOWN');
 r:=public.ambassadors_local_merchant_order_finish(v_id,v_owner,v_fence,'needs_attention','PROVIDER_OUTCOME_UNKNOWN');
 perform pg_temp.assert(r->>'state'='needs_attention','unknown confirmation visible');
 perform public.ambassadors_local_merchant_order_claim(gen_random_uuid());
 perform pg_temp.assert((select state='needs_attention' and fence=v_fence from ambassadors_local_merchant.notifications where id=v_id),'unknown reservation never reclaimed for resend');
 update ambassadors_local_contacts.contacts set status='revoked',revision=2 where id=v_contact;

 begin perform public.ambassadors_local_merchant_order_confirmation_settle(v_id,gen_random_uuid(),v_fence,v_res,'accepted','991991',null);raise exception 'Foreign evidence accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform public.ambassadors_local_merchant_order_confirmation_settle(v_id,v_owner,v_fence,v_res,'accepted','991991',null);
 perform pg_temp.assert((select state='needs_attention' from ambassadors_local_merchant.notifications where id=v_id),'late evidence does not advance or grant lease');
 select * into v_row from ambassadors_local_merchant.notifications where id=v_id;v_row.expires_at:=clock_timestamp()-interval '1 second';
 perform pg_temp.assert(ambassadors_local_merchant.policy(v_row)='REQUEST_EXPIRED' and ambassadors_local_merchant.delivery_proven(v_row),'confirmation proof remains historical after request expiry');
 perform pg_temp.assert(jsonb_array_length(public.ambassadors_local_merchant_order_reply_sources(repeat('a',64),encode(public.digest('929922','sha256'),'hex'),'991991'))=1,'accepted evidence is a source before job reconciliation');
 perform public.ambassadors_local_merchant_order_claim(gen_random_uuid());
 perform pg_temp.assert((select state='accepted' and delivery_receipt_id=v_res from ambassadors_local_merchant.notifications where id=v_id),'historical proof reconciles after contact revocation and expiry');
 r:=public.ambassadors_local_customer_reply_intake(repeat('a',64),991991,'929922','929922','991992','991991',true,true,'A reply to the merchant confirmation.');
 perform pg_temp.assert(r->>'disposition'='ignored' and r->>'reason'='CONTACT_NOT_CURRENT','revoked contact cannot enter inbox');
 update ambassadors_local_contacts.contacts set status='active',revision=1 where id=v_contact;
 r:=public.ambassadors_local_customer_reply_intake(repeat('a',64),991993,'929922','929922','991994','991991',true,true,'Thanks for recording my merchant purchase.');
 perform pg_temp.assert(r->>'disposition'='accepted' and (select source_kind='merchant_order_confirmation' and customer_id=f.customer and source_id=v_res from ambassadors_local_replies.replies where id=(r->>'replyId')::uuid),'reply binds customer to accepted merchant confirmation');
 perform pg_temp.assert(public.ambassadors_local_customer_reply_intake(repeat('a',64),991993,'929922','929922','991994','991991',true,true,'Thanks for recording my merchant purchase.')->>'disposition'='duplicate','intake remains replay safe');
end $$;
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
-- Full follow-up proof requires the exact ready model and every initial child.
do $$ declare f record;c jsonb;t jsonb;m jsonb;p jsonb;x jsonb;y jsonb;r ambassadors_local_merchant.notifications%rowtype;
 v_id uuid;v_owner uuid:=gen_random_uuid();v_next uuid:=gen_random_uuid();v_fence bigint;v_contact uuid;v_key text;begin
 select * into f from fixture;
 update ambassadors_local_merchant.notifications set state='queued',created_at='1990-01-02' where purchase_fact_id=(select (body->>'purchaseFactId')::uuid from saved where label='main') and workflow_id='personalized_followup';
 c:=public.ambassadors_local_merchant_order_claim(v_owner);v_id:=(c->'notification'->>'id')::uuid;v_fence:=(c->>'fence')::bigint;v_contact:=(c->>'contactId')::uuid;
 perform pg_temp.assert(c->'notification'->>'workflowId'='personalized_followup','followup isolated claim');
 t:=pg_temp.prepare(f.customer,c->>'taskKey');
 c:=public.ambassadors_local_merchant_order_checkpoint(v_id,v_owner,v_fence,jsonb_build_object('taskId',t->>'id','taskVersion',2,'modelStarted',true));
 m:=pg_temp.reason(f.customer,(t->>'id')::uuid,c->>'reasoningKey');
 update ambassadors_local_merchant.notifications set lease_until=clock_timestamp()-interval '1 second',checked_at='-infinity' where id=v_id;
 c:=public.ambassadors_local_merchant_order_claim(v_next);v_fence:=(c->>'fence')::bigint;
 perform pg_temp.assert(c->'notification'->>'id'=v_id::text and v_fence=2 and c->'checkpoint'->>'reasoningReceiptId'=m->>'id','exact ready model reused after lease loss');
 begin perform public.ambassadors_local_merchant_order_checkpoint(v_id,v_owner,1,'{"deliveryStarted":true}');raise exception 'Old owner resumed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_merchant_order_checkpoint(v_id,v_next,v_fence,jsonb_build_object('deliveryStarted',true,'requiredProductIds',jsonb_build_array(f.product)));raise exception 'Partial initial set allowed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 c:=public.ambassadors_local_merchant_order_checkpoint(v_id,v_next,v_fence,jsonb_build_object('deliveryStarted',true,'requiredProductIds',jsonb_build_array(f.product,f.second_product)));
 v_key:=c->>'deliveryKey';
 p:=public.ambassadors_local_telegram_reserve('northline',f.customer,(t->>'id')::uuid,2,v_key,repeat('b',64),encode(public.digest('929922','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 perform public.ambassadors_local_telegram_note_intro('northline',f.customer,(t->>'id')::uuid,v_key,repeat('b',64),'992000');
 x:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,(t->>'id')::uuid,(p->>'id')::uuid,2,f.product,'merchant-first-child',repeat('c',64),encode(public.digest('929922','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 y:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,(t->>'id')::uuid,(p->>'id')::uuid,2,f.second_product,'merchant-second-child',repeat('d',64),encode(public.digest('929922','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 perform public.ambassadors_local_telegram_child_settle('northline',f.customer,(t->>'id')::uuid,(x->>'id')::uuid,'accepted','992001',null,v_contact,1,'transactional_and_proactive');
 begin perform public.ambassadors_local_merchant_order_finish(v_id,v_next,v_fence,'accepted',null);raise exception 'Partial send promoted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 update ambassadors_local_merchant.notifications set lease_until=clock_timestamp()-interval '1 second',checked_at='-infinity' where id=v_id;
 perform public.ambassadors_local_merchant_order_claim(v_owner);
 perform pg_temp.assert((select state='needs_attention' from ambassadors_local_merchant.notifications where id=v_id),'partial send not replayed');
 update ambassadors_local_contacts.contacts set status='revoked',revision=2 where id=v_contact;
 update ambassadors_local_merchant.notifications set checked_at='-infinity' where id=v_id;
 perform public.ambassadors_local_telegram_child_settle('northline',f.customer,(t->>'id')::uuid,(y->>'id')::uuid,'accepted','992002',null,v_contact,1,'transactional_and_proactive');
 select * into r from ambassadors_local_merchant.notifications where id=v_id;r.expires_at:=clock_timestamp()-interval '1 second';
 perform pg_temp.assert(ambassadors_local_merchant.delivery_proven(r),'late complete delivery proof survives expiry/contact');
 r.reasoning_receipt_id:=null;perform pg_temp.assert(not ambassadors_local_merchant.delivery_proven(r),'cards alone never borrow missing model proof');
 perform public.ambassadors_local_merchant_order_claim(v_owner);
 perform pg_temp.assert((select state='accepted' and delivery_receipt_id=(p->>'id')::uuid from ambassadors_local_merchant.notifications where id=v_id),'full proof reconciles accepted without new effect');
end $$;
-- An interrupted model reservation cannot obtain a new provider key through event replay.
do $$ declare f record;e jsonb;c jsonb;t jsonb;v_owner uuid:=gen_random_uuid();v_id uuid;v_fence bigint;begin
 select * into f from fixture;
 update ambassadors_local_contacts.contacts set status='active',revision=1 where customer_id=f.customer;
 e:=pg_temp.ingest('merchant-model-unknown','merchant-model-unknown-order',f.customer,f.occurred);
 update ambassadors_local_merchant.notifications set state=case when workflow_id='purchase_confirmation' then 'skipped' else 'queued' end,created_at='1990-01-03'
  where purchase_fact_id=(e->>'purchaseFactId')::uuid;
 c:=public.ambassadors_local_merchant_order_claim(v_owner);v_id:=(c->'notification'->>'id')::uuid;v_fence:=(c->>'fence')::bigint;
 perform pg_temp.assert(c->'notification'->>'workflowId'='personalized_followup','unknown model fixture claimed');
 t:=pg_temp.prepare(f.customer,c->>'taskKey');
 c:=public.ambassadors_local_merchant_order_checkpoint(v_id,v_owner,v_fence,jsonb_build_object('taskId',t->>'id','taskVersion',2,'modelStarted',true));
 perform public.ambassadors_local_reasoning_reserve('northline',f.customer,(t->>'id')::uuid,2,c->>'reasoningKey',repeat('f',64));
 update ambassadors_local_merchant.notifications set lease_until=clock_timestamp()-interval '1 second',checked_at='-infinity' where id=v_id;
 perform public.ambassadors_local_merchant_order_claim(gen_random_uuid());
 perform pg_temp.assert((select state='needs_attention' and reason_code='PROVIDER_OUTCOME_UNKNOWN' and fence=v_fence from ambassadors_local_merchant.notifications where id=v_id),'unproven model reservation never resumes provider work');
 perform pg_temp.assert(pg_temp.ingest('merchant-model-unknown','merchant-model-unknown-order',f.customer,f.occurred)=e,'unknown model exact event replay remains original receipt');
 perform pg_temp.assert((select count(*)=2 from ambassadors_local_merchant.notifications where purchase_fact_id=(e->>'purchaseFactId')::uuid),'unknown model cannot create replacement notifications');
end $$;
-- Guard denial, known failure, private ACL and immutable/reset boundaries.
do $$ declare f record;c jsonb;q jsonb;r jsonb;v_id uuid;v_owner uuid:=gen_random_uuid();v_fence bigint;begin
 select * into f from fixture;
 update ambassadors_local_merchant.notifications set state='queued',created_at='1990-01-03' where purchase_fact_id=(select (body->>'purchaseFactId')::uuid from saved where label='transactional') and workflow_id='purchase_confirmation';
 c:=public.ambassadors_local_merchant_order_claim(v_owner);v_id:=(c->'notification'->>'id')::uuid;v_fence:=(c->>'fence')::bigint;
 update ambassadors_local_context.profiles set message_preference='none' where customer_id=f.other_customer;
 c:=public.ambassadors_local_merchant_order_guard(v_id,v_owner,v_fence);
 perform pg_temp.assert(c->'notification'->>'state'='skipped' and c->'notification'->>'reasonCode'='MESSAGING_DISABLED' and not exists(select 1 from ambassadors_local_merchant.reservations where notification_id=v_id),'optout before effect skips without reservation');
 update ambassadors_local_context.profiles set message_preference='transactional' where customer_id=f.other_customer;
 r:=pg_temp.ingest('merchant-known-failure','merchant-failure-order',f.other_customer,f.occurred);
 update ambassadors_local_merchant.notifications set created_at='1990-01-04' where purchase_fact_id=(r->>'purchaseFactId')::uuid and workflow_id='purchase_confirmation';
 c:=public.ambassadors_local_merchant_order_claim(v_owner);v_id:=(c->'notification'->>'id')::uuid;v_fence:=(c->>'fence')::bigint;
 q:=public.ambassadors_local_merchant_order_confirmation_reserve(v_id,v_owner,v_fence);
 perform public.ambassadors_local_merchant_order_confirmation_settle(v_id,v_owner,v_fence,(q->>'reservationId')::uuid,'failed',null,'PROVIDER_REJECTED');
 r:=public.ambassadors_local_merchant_order_finish(v_id,v_owner,v_fence,'failed','PROVIDER_REJECTED');perform pg_temp.assert(r->>'state'='failed','known rejection remains failed, not ambiguous');
 begin update ambassadors_local_merchant.notifications set contact_revision=999 where id=v_id;raise exception 'Mutable source';exception when raise_exception then if sqlerrm<>'IMMUTABLE_MERCHANT_NOTIFICATION_SOURCE' then raise;end if;end;
 begin update ambassadors_local_merchant.facts set paid_total_cents=1 where customer_id=f.customer;raise exception 'Fact changed';exception when raise_exception then if sqlerrm='Fact changed' then raise;end if;end;
 begin update ambassadors_local_merchant.events set result_json='{}' where customer_id=f.customer;raise exception 'Event changed';exception when raise_exception then if sqlerrm='Event changed' then raise;end if;end;
 perform pg_temp.assert(not has_schema_privilege('anon','ambassadors_local_merchant','usage') and not has_table_privilege('authenticated','ambassadors_local_merchant.events','select'),'private schema inaccessible to browser roles');
 perform pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_merchant_order_claim(uuid,integer)','execute'),'claim service-only');
 perform pg_temp.assert((select count(*)=3 from pg_constraint where connamespace='ambassadors_local_merchant'::regnamespace and contype='f' and confrelid='public.customers'::regclass and confdeltype='c'),'facts/events/notifications cascade from customer reset');
 perform pg_temp.assert((select count(*)=2 from pg_constraint where connamespace='ambassadors_local_merchant'::regnamespace and contype='f' and confrelid in ('ambassadors_local_merchant.notifications'::regclass,'ambassadors_local_merchant.reservations'::regclass) and confdeltype='c'),'reservation/evidence reset through notification chain');
 r:=public.ambassadors_local_merchant_order_source('northline','manager_demo',f.customer);
 perform pg_temp.assert(r::text !~ 'botDigest|chatHash|fingerprint|checkpoint|taskKey|reasoningKey|deliveryKey','staff source excludes private dispatch fields');
end $$;
rollback;
select 'PASSED: merchant facts/replay/scope, independent policies, fenced confirmation and model/card proof, reply intake and private reset boundaries; all fixtures rolled back';
