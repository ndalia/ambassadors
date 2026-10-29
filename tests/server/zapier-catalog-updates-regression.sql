-- Real catalog and authority RPCs; offline reservations only; every fixture rolls back.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong isolated database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'catalog-customer-'||gen_random_uuid() customer,'catalog-other-'||gen_random_uuid() other_customer,'catalog-no-agent-'||gen_random_uuid() no_agent,
 'catalog-product-'||gen_random_uuid() product,'catalog-drift-'||gen_random_uuid() drift_product,'catalog-other-product-'||gen_random_uuid() other_product,date_trunc('milliseconds',clock_timestamp()-interval '1 minute') occurred;
insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
 select id,'northline','Catalog fixture','new',array['technical'],array['olive'],'M',10000,true from fixture cross join lateral(values(customer),(other_customer),(no_agent)) ids(id);
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
 select id,'northline','Catalog fixture shirt','shirts','olive',array['technical'],5000,false from fixture cross join lateral(values(product),(drift_product),(other_product)) ids(id);
insert into public.inventory(id,org_id,product_id,location_id,qty)
 select id||'-online','northline',id,'ONLINE',10 from fixture cross join lateral(values(product),(drift_product),(other_product)) ids(id);
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,source,message_preference)
 select customer,'northline','PRIVATE catalog regression notes','operator_demo','proactive' from fixture;
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
 select 'northline',customer,repeat('a',64),'929944','shared_demo','active','transactional_and_proactive',1 from fixture;
select public.ambassadors_resolve_customer_agent('northline',customer),public.ambassadors_resolve_customer_agent('northline',other_customer) from fixture;
update ambassadors_local_workflow_jobs.config set enabled=false;
create temporary table saved(label text primary key,body jsonb);
create temporary table catalog_delete_probe(receipt_id uuid);
create function pg_temp.catalog_delete_attempt() returns trigger language plpgsql as $$ begin
 delete from ambassadors_local_catalog.receipts where id=new.receipt_id;
 return new;
end $$;
create trigger catalog_delete_attempt after insert on catalog_delete_probe for each row execute function pg_temp.catalog_delete_attempt();
create function pg_temp.task(p_ready boolean) returns jsonb language plpgsql as $$
declare f record;t jsonb;k text:='catalog-task-'||gen_random_uuid();v_result jsonb;begin
 select * into f from fixture;
 t:=public.ambassadors_create_agent_task('northline',f.customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey',k));
 t:=public.ambassadors_advance_agent_task('northline',f.customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',0,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','running',
  'checkpoint',jsonb_build_object('step','profile_loaded','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId'),'idempotencyKey',k||'-running'));
 v_result:=jsonb_build_object('summary','Offline catalog fixture.','message','Offline analysis; no provider call.',
  'candidateRationales',jsonb_build_array(jsonb_build_object('productId',f.product,'priceCents',5000,'rationale','Technical olive shirt.')));
 t:=public.ambassadors_advance_agent_task('northline',f.customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',1,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','state','input_required',
  'checkpoint',jsonb_build_object('step','proposals_ready','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId','proposals',jsonb_build_object('proposals',v_result->'candidateRationales','requiresCustomerApproval',true,'simulated',true)),'idempotencyKey',k||'-ready'));
 perform public.ambassadors_local_reasoning_reserve('northline',f.customer,(t->>'id')::uuid,2,k||'-model',repeat('f',64));
 if p_ready then perform public.ambassadors_local_reasoning_settle('northline',f.customer,(t->>'id')::uuid,k||'-model',repeat('f',64),'ready',v_result,null);end if;
 return t||jsonb_build_object('reasoningKey',k||'-model','result',v_result);
end $$;
insert into saved values('ready-task',pg_temp.task(true)),('inflight-task',pg_temp.task(false));
do $$ declare f record;t jsonb;v_parent jsonb;v_child jsonb;v_contact uuid;begin
 select * into f from fixture;select body into t from saved where label='ready-task';select id into v_contact from ambassadors_local_contacts.contacts where customer_id=f.customer;
 v_parent:=public.ambassadors_local_telegram_reserve('northline',f.customer,(t->>'id')::uuid,2,'catalog-draft-parent',repeat('b',64),encode(public.digest('929944','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 v_child:=public.ambassadors_local_telegram_child_reserve('northline',f.customer,(t->>'id')::uuid,(v_parent->>'id')::uuid,2,f.product,'catalog-draft-child',repeat('c',64),encode(public.digest('929944','sha256'),'hex'),'[]',repeat('a',64),v_contact,1,'transactional_and_proactive');
 insert into saved values('parent',v_parent),('child',v_child);
 perform pg_temp.assert(public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,(t->>'id')::uuid,2,(v_parent->>'id')::uuid,repeat('b',64),false),'current intro initially authorized');
 perform pg_temp.assert(public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,(t->>'id')::uuid,2,(v_child->>'id')::uuid,repeat('c',64),true),'current card initially authorized');
 insert into saved values('consent',public.ambassadors_consent('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'maxPriceCents',5000,'idempotencyKey','catalog-old-price-consent')));
end $$;
create temporary table brains_before as select id,brain_revision from public.customer_agents where org_id='northline';
create temporary table unchanged_before as
 select 'customer' kind,id::text id,to_jsonb(c) body from public.customers c
 union all select 'profile',customer_id,to_jsonb(p) from ambassadors_local_context.profiles p
 union all select 'stock',id,to_jsonb(i) from public.inventory i
 union all select 'task',id::text,to_jsonb(t) from public.agent_tasks t
 union all select 'model',id::text,to_jsonb(r) from ambassadors_local_reasoning.receipts r
 union all select 'parent',id::text,to_jsonb(r) from ambassadors_local_telegram.receipts r
 union all select 'child',id::text,to_jsonb(r) from ambassadors_local_telegram.children r
 union all select 'consent',id::text,to_jsonb(c) from public.demo_consents c;
create temporary table counts_before as select (select count(*) from public.orders) orders,(select count(*) from public.agent_runs) runs,(select count(*) from ambassadors_local_workflow_jobs.jobs) jobs,(select count(*) from ambassadors_local_feedback.votes) votes;
-- Baseline initialization does not grant authority. One effective event has one brain tick.
do $$ declare f record;r jsonb;v_replay jsonb;v_task jsonb;v_parent jsonb;v_child jsonb;v_consent jsonb;begin
 select * into f from fixture;
 perform pg_temp.assert((public.ambassadors_local_zapier_catalog_revision('northline',f.product)->>'revision')='0','new product trigger initializes revision zero');
 perform pg_temp.assert((select count(*)=3 from ambassadors_local_catalog.products where product_id in(f.product,f.drift_product,f.other_product)),'insert trigger captured fixture baselines');
 r:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-effective',f.product,f.occurred,0,'{"priceCents":5500,"isSale":true,"tags":[" Urban ","technical","URBAN"]}');
 insert into saved values('applied',r);
 perform pg_temp.assert(r->>'status'='applied' and r->>'revision'='1' and r->'appliedFields' @> '["priceCents","isSale","tags"]' and jsonb_array_length(r->'appliedFields')=3
  and not(r ? 'patch') and not(r ? 'fingerprint'),'effective update reports exact changed fields without raw inputs');
 perform pg_temp.assert((select price_cents=5500 and is_sale and tags=array['technical','urban'] and name='Catalog fixture shirt' and color='olive' and category='shirts' from public.products where id=f.product),'only allowed catalog metadata changed');
 perform pg_temp.assert(not exists(select 1 from brains_before b join public.customer_agents a using(id) where a.brain_revision<>b.brain_revision+1),'all preexisting customer agents tick exactly once');
 perform pg_temp.assert(not exists(select 1 from public.customer_agents where customer_id=f.no_agent),'catalog event never bootstraps an agent');
 select body into v_task from saved where label='ready-task';select body into v_parent from saved where label='parent';select body into v_child from saved where label='child';select body into v_consent from saved where label='consent';
 perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,(v_task->>'id')::uuid,(v_task->>'version')::integer,(v_parent->>'id')::uuid,repeat('b',64),false),'effective catalog change rejects the old introduction');
 perform pg_temp.assert(not public.ambassadors_local_recommendation_dispatch_guard('northline',f.customer,(v_task->>'id')::uuid,(v_task->>'version')::integer,(v_child->>'id')::uuid,repeat('c',64),true),'effective catalog change rejects the old product card');
 begin perform public.ambassadors_local_telegram_select_product('northline',f.customer,(v_task->>'id')::uuid,(v_task->>'version')::integer,f.product,'catalog-stale-card-select');raise exception 'stale card selection accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_reasoning_get('northline',f.customer,(v_task->>'id')::uuid);raise exception 'stale model result exposed';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
 perform pg_temp.assert(exists(select 1 from ambassadors_local_reasoning.receipts where task_id=(v_task->>'id')::uuid and idempotency_key=v_task->>'reasoningKey' and status='ready' and result_json->>'summary'='Offline catalog fixture.'),'old ready model receipt remains immutable evidence');
 select body into v_task from saved where label='inflight-task';
 perform pg_temp.assert(exists(select 1 from ambassadors_local_reasoning.receipts where task_id=(v_task->>'id')::uuid and idempotency_key=v_task->>'reasoningKey' and status='generating'),'in-flight model receipt remains untouched');
 begin perform public.ambassadors_consent('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'maxPriceCents',5000,'idempotencyKey','catalog-old-price-consent-after-update'));raise exception 'old-price consent accepted';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_order('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'qty',1,'authorizationToken',v_consent->>'authorizationToken','idempotencyKey','catalog-old-price-order'),false);raise exception 'old-price purchase consent accepted';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
 v_replay:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-effective',f.product,f.occurred,0,'{"tags":["URBAN","technical"],"isSale":true,"priceCents":5500}');
 perform pg_temp.assert(v_replay=r,'normalized same-event replay is exact');
 begin perform public.ambassadors_local_zapier_catalog_update('northline','catalog-event-effective',f.product,f.occurred,0,'{"priceCents":5501}');raise exception 'changed replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin update ambassadors_local_catalog.receipts set status='conflict' where id=(r->>'id')::uuid;raise exception 'receipt update accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin delete from ambassadors_local_catalog.receipts where id=(r->>'id')::uuid;raise exception 'receipt delete accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin insert into catalog_delete_probe values((r->>'id')::uuid);raise exception 'nested unrelated receipt delete accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 -- No-op is a newer source observation, not new recommendation authority.
 r:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-noop',f.product,f.occurred+interval '1 millisecond',1,'{"tags":["urban","technical","technical"],"priceCents":5500}');
 perform pg_temp.assert(r->>'status'='applied' and r->>'revision'='2' and r->'appliedFields'='[]'::jsonb and r->>'appliedAt' is not null
  and (select revision=2 and last_source_at=f.occurred+interval '1 millisecond' from ambassadors_local_catalog.products where product_id=f.product),'accepted no-op advances source revision and watermark only');
 r:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-stale',f.product,f.occurred,2,'{"priceCents":1}');
 perform pg_temp.assert(r->>'status'='ignored_stale' and r->>'reason'='SOURCE_EVENT_NOT_NEWER' and r->>'revision'='2','older event cannot overwrite catalog');
 r:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-cas',f.product,f.occurred+interval '2 milliseconds',1,'{"priceCents":1}');
 perform pg_temp.assert(r->>'status'='conflict' and r->>'reason'='REVISION_MISMATCH','competing event with stale revision denied');
 perform pg_temp.assert(public.ambassadors_local_zapier_catalog_update('northline','catalog-event-cas',f.product,f.occurred+interval '2 milliseconds',1,'{"priceCents":1}')=r,'conflict receipt is replayable');
 r:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-future',f.product,clock_timestamp()+interval '1 minute',2,'{"priceCents":1}');
 perform pg_temp.assert(r->>'reason'='EVENT_TIME_IN_FUTURE' and r->>'status'='conflict','future event conflicts durably');
 perform pg_temp.assert((select revision=2 and last_source_at=f.occurred+interval '1 millisecond' from ambassadors_local_catalog.products where product_id=f.product),'stale and conflict events never advance source watermark');
 perform pg_temp.assert(not exists(select 1 from brains_before b join public.customer_agents a using(id) where a.brain_revision<>b.brain_revision+1),'no-op replay stale conflict never tick brains');
 perform pg_temp.assert(exists(select 1 from pg_locks where pid=pg_backend_pid() and relation='public.customers'::regclass and mode='ExclusiveLock' and granted),'customer insertion barrier is held through commit');
end $$;
-- Compare unchanged authority and evidence before exercising rejection/commerce paths.
select pg_temp.assert(not exists(select 1 from unchanged_before b join public.customers c on b.kind='customer' and b.id=c.id where b.body<>to_jsonb(c))
 and not exists(select 1 from unchanged_before b join ambassadors_local_context.profiles p on b.kind='profile' and b.id=p.customer_id where b.body<>to_jsonb(p))
 and not exists(select 1 from unchanged_before b join public.inventory i on b.kind='stock' and b.id=i.id where b.body<>to_jsonb(i))
 and not exists(select 1 from unchanged_before b join public.agent_tasks t on b.kind='task' and b.id=t.id::text where b.body<>to_jsonb(t))
 and not exists(select 1 from unchanged_before b join ambassadors_local_reasoning.receipts r on b.kind='model' and b.id=r.id::text where b.body<>to_jsonb(r))
 and not exists(select 1 from unchanged_before b join ambassadors_local_telegram.receipts r on b.kind='parent' and b.id=r.id::text where b.body<>to_jsonb(r))
 and not exists(select 1 from unchanged_before b join ambassadors_local_telegram.children r on b.kind='child' and b.id=r.id::text where b.body<>to_jsonb(r))
 and not exists(select 1 from unchanged_before b join public.demo_consents c on b.kind='consent' and b.id=c.id::text where b.body<>to_jsonb(c)),
 'catalog import preserves profiles stock tasks consent model and provider evidence');
select pg_temp.assert((select count(*) from public.orders)=orders and (select count(*) from public.agent_runs)=runs and (select count(*) from ambassadors_local_workflow_jobs.jobs)=jobs and (select count(*) from ambassadors_local_feedback.votes)=votes,'catalog import creates no commerce runs jobs or votes') from counts_before;
-- Canonical drift stays visible until explicit reconciliation; a newly inserted
-- product gets a baseline without invalidating existing customer agents. The
-- product/receipt FK cascade is exercised entirely inside this rollback-only run.
do $$ declare f record;v_baseline text;v_result jsonb;v_new text:='catalog-trigger-'||gen_random_uuid();begin
 select * into f from fixture;
 select fingerprint into v_baseline from ambassadors_local_catalog.products where product_id=f.drift_product;
 update public.products set name='Catalog fixture shirt drifted' where id=f.drift_product;
 perform pg_temp.assert((select fingerprint=v_baseline from ambassadors_local_catalog.products where product_id=f.drift_product),'canonical edits do not rewrite the insert-only baseline');
 v_result:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-drift',f.drift_product,f.occurred,0,'{"priceCents":5100}');
 perform pg_temp.assert(v_result->>'status'='conflict' and v_result->>'reason'='CATALOG_DRIFT' and v_result->>'revision'='0','canonical drift is a durable conflict');
 insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values(v_new,'northline','Trigger-only shirt','shirts','olive',array['technical'],6100,false);
 perform pg_temp.assert((select revision=0 from ambassadors_local_catalog.products where product_id=v_new),'product insert initializes a zero baseline');
 perform pg_temp.assert(not exists(select 1 from brains_before b join public.customer_agents a using(id) where a.brain_revision<>b.brain_revision+1),'baseline trigger never ticks customer agents');
 v_result:=public.ambassadors_local_zapier_catalog_update('northline','catalog-event-cascade',v_new,f.occurred,0,'{"priceCents":6200}');
 perform pg_temp.assert(v_result->>'status'='applied','new product remains updateable after trigger initialization');
 delete from public.products where id=v_new;
 perform pg_temp.assert(not exists(select 1 from ambassadors_local_catalog.products where product_id=v_new) and not exists(select 1 from ambassadors_local_catalog.receipts where product_id=v_new),'canonical product deletion cascades baseline and source receipts');
end $$;
-- SQL negative paths remain fail-closed even if the HTTP schema is bypassed.
do $$ declare f record;v_bad jsonb;begin
 select * into f from fixture;
 foreach v_bad in array array['{}'::jsonb,'{"name":"outside-source"}'::jsonb,'{"priceCents":0}'::jsonb,'{"priceCents":1000001}'::jsonb,
  '{"priceCents":1.5}'::jsonb,'{"isSale":"true"}'::jsonb,'{"tags":[1]}'::jsonb,'{"tags":[""]}'::jsonb,
  '{"tags":["a","b","c","d","e","f","g","h","i","j","k","l","m"]}'::jsonb] loop
   begin perform public.ambassadors_local_zapier_catalog_update('northline','catalog-invalid-'||gen_random_uuid(),f.product,f.occurred,2,v_bad);raise exception 'invalid catalog patch accepted';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
 end loop;
 begin perform public.ambassadors_local_zapier_catalog_update('other','catalog-wrong-org',f.product,f.occurred,0,'{"priceCents":5100}');raise exception 'wrong org accepted';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_catalog_update('northline','catalog-missing-product','catalog-does-not-exist',f.occurred,0,'{"priceCents":5100}');raise exception 'missing product accepted';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_catalog_source('northline','customer_demo');raise exception 'customer read staff catalog';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_catalog_revision('other',f.product);raise exception 'wrong org revision read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
 begin perform public.ambassadors_local_zapier_catalog_revision('northline','catalog-does-not-exist');raise exception 'missing revision read';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
end $$;
select pg_temp.assert(not has_table_privilege('anon','ambassadors_local_catalog.receipts','select') and not has_table_privilege('authenticated','ambassadors_local_catalog.products','select'),'catalog storage is private to service role');
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_zapier_catalog_update(text,text,text,timestamp with time zone,integer,jsonb)','execute'),'catalog RPC is service-only');
select pg_temp.assert(exists(select 1 from pg_constraint where conrelid='ambassadors_local_catalog.products'::regclass and confrelid='public.products'::regclass and confdeltype='c')
 and exists(select 1 from pg_constraint where conrelid='ambassadors_local_catalog.receipts'::regclass and confrelid='public.products'::regclass and confdeltype='c'),'catalog FKs cascade on canonical reset');
rollback;
select 'Zapier catalog update regression passed';
