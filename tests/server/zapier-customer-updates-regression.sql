-- All synthetic customers, integration events and preference changes roll back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) then raise exception 'Wrong Zapier test database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'zapier-regression-'||gen_random_uuid()::text as customer,'zapier-optout-'||gen_random_uuid()::text as optout,'zapier-first-'||gen_random_uuid()::text as first_update,date_trunc('milliseconds',clock_timestamp()-interval '1 hour') as occurred;
insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
  select id,'northline','Synthetic Zapier regression','new',array['casual'],array['black'],'M',10000,false from fixture cross join lateral(values(customer),(optout),(first_update)) ids(id);
insert into public.customer_agents(org_id,customer_id,brain_revision) select 'northline',id,10 from public.customers where id in(select customer from fixture union all select optout from fixture union all select first_update from fixture);
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference,updated_at)
  select customer,'northline','Preserve this private staff note.',1,'operator_demo','none',occurred-interval '1 day' from fixture;
create temporary table saved(id uuid,body jsonb);
do $$ declare v_fixture record;v_result jsonb;v_again jsonb;v_changed jsonb;v_profile ambassadors_local_context.profiles%rowtype;v_customer public.customers%rowtype;v_count integer;v_patch jsonb;begin
  select * into v_fixture from fixture;
  perform pg_temp.assert(public.ambassadors_local_zapier_customer_revision('northline',v_fixture.customer)=jsonb_build_object('customerId',v_fixture.customer,'revision',1),'revision-only snapshot');
  v_patch:='{"preferredStyles":["  TECHNICAL  "],"preferredColors":[" Olive "],"size":" L ","budgetCents":20000}';
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-first-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred,1,v_patch);
  insert into saved values((v_result->>'id')::uuid,v_result);
  perform pg_temp.assert(v_result->>'status'='applied' and v_result->>'revision'='2' and v_result->'reason'='null'::jsonb,'applied receipt');
  perform pg_temp.assert(v_result->'appliedFields'='["budgetCents","preferredColors","preferredStyles","size"]'::jsonb,'sorted applied field names');
  select * into v_customer from public.customers where id=v_fixture.customer;
  select * into v_profile from ambassadors_local_context.profiles where customer_id=v_fixture.customer;
  perform pg_temp.assert(v_customer.preferred_styles=array['technical'] and v_customer.preferred_colors=array['olive'] and v_customer.size='L' and v_customer.budget_cents=20000,'four preferences saved and normalized');
  perform pg_temp.assert(not v_customer.consented and v_customer.name='Synthetic Zapier regression' and v_customer.segment='new' and v_profile.notes='Preserve this private staff note.' and v_profile.message_preference='none','unrelated profile and permission preserved');
  perform pg_temp.assert((select brain_revision=11 from public.customer_agents where customer_id=v_fixture.customer),'brain bumped once');
  v_again:=public.ambassadors_local_zapier_customer_update('northline','event-first-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred,1,'{"budgetCents":20000,"size":"L","preferredColors":["olive"],"preferredStyles":["technical"]}');
  perform pg_temp.assert(v_again=v_result,'canonical replay ignores object key order and normalizes values');
  perform pg_temp.assert((select brain_revision=11 from public.customer_agents where customer_id=v_fixture.customer),'replay does not bump brain');
  begin perform public.ambassadors_local_zapier_customer_update('northline','event-first-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred,1,'{"size":"S"}');raise exception 'Changed event accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-older-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred-interval '1 second',0,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'status'='ignored_stale' and v_result->>'reason'='SOURCE_EVENT_NOT_NEWER' and v_result->'appliedFields'='[]'::jsonb,'stale precedes revision conflict');
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-equal-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred,2,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'status'='ignored_stale','equal source timestamp is stale');
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-cas-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred+interval '1 second',1,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'reason'='REVISION_MISMATCH' and v_result->>'revision'='2','revision conflict durable');
  v_again:=public.ambassadors_local_zapier_customer_update('northline','event-cas-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred+interval '1 second',1,'{"size":"S"}');
  perform pg_temp.assert(v_again=v_result,'conflict replays its saved outcome');
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-future-'||v_fixture.customer,v_fixture.customer,clock_timestamp()+interval '1 hour',2,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'reason'='EVENT_TIME_IN_FUTURE','future event conflicts');
  perform pg_temp.assert((select occurred_at=v_fixture.occurred from ambassadors_local_zapier.watermarks where customer_id=v_fixture.customer),'nonapplied events never advance watermark');
  -- A fresh revision read must not let an old source event overwrite a newer actual staff save.
  perform public.ambassadors_local_context_save('northline','operator_demo',v_fixture.customer,'manual-'||v_fixture.customer,repeat('d',64),jsonb_build_object(
    'name',v_customer.name,'preferredStyles',to_jsonb(v_customer.preferred_styles),'preferredColors',jsonb_build_array('navy'),'size','XL','budgetCents',22000,
    'consented',false,'notes','A newer staff note must survive.','messagePreference','transactional','expectedRevision',2));
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-delayed-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred+interval '10 seconds',3,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'reason'='CONTEXT_CHANGED_AFTER_EVENT','fresh revision cannot clobber newer staff edit');
  -- Same millisecond is intentionally conservative. Move only this rollback fixture's edit clock.
  update ambassadors_local_context.profiles set updated_at=v_fixture.occurred+interval '20 seconds' where customer_id=v_fixture.customer;
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-same-ms-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred+interval '20 seconds',3,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'reason'='CONTEXT_CHANGED_AFTER_EVENT','equal millisecond local-edit barrier');
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-later-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred+interval '21 seconds',3,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'status'='applied' and v_result->>'revision'='4','newer source event may apply after explicit fresh revision');
  perform pg_temp.assert((select notes='A newer staff note must survive.' and message_preference='transactional' from ambassadors_local_context.profiles where customer_id=v_fixture.customer),'later patch preserves staff notes and messaging');
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-noop-'||v_fixture.customer,v_fixture.customer,v_fixture.occurred+interval '22 seconds',4,'{"size":"S"}');
  perform pg_temp.assert(v_result->>'status'='applied' and v_result->>'revision'='5' and v_result->'appliedFields'='["size"]'::jsonb,'new accepted no-op event bumps once consistently');
  perform pg_temp.assert((select brain_revision=14 from public.customer_agents where customer_id=v_fixture.customer),'three integration applies plus one staff save');
  perform pg_temp.assert(not(v_result ? 'patch') and not(v_result ? 'notes') and not(v_result ? 'fingerprint'),'receipt projection contains no raw inputs');
  perform pg_temp.assert(public.ambassadors_local_zapier_customer_source('northline','manager_demo',v_fixture.customer)->>'revision'='5','manager reads safe source panel');
  begin perform public.ambassadors_local_zapier_customer_source('northline',v_fixture.customer,v_fixture.customer);raise exception 'Customer read staff receipts';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin update ambassadors_local_zapier.receipts set status='conflict' where id=(select id from saved);raise exception 'Receipt mutated';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
end $$;
-- Both serialization orders, separately from the two-session lock checker.
do $$ declare v_fixture record;v_result jsonb;begin
  select * into v_fixture from fixture;
  perform pg_temp.assert(public.ambassadors_local_zapier_customer_revision('northline',v_fixture.optout)->>'revision'='0','profile initially absent');
  perform public.ambassadors_local_context_preference('northline',v_fixture.optout,'none','optout-first-'||v_fixture.optout);
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-after-optout-'||v_fixture.optout,v_fixture.optout,v_fixture.occurred,0,'{"size":"L"}');
  perform pg_temp.assert(v_result->>'reason'='REVISION_MISMATCH','first profile optout wins against captured revision zero');
  perform pg_temp.assert((select message_preference='none' and revision=1 from ambassadors_local_context.profiles where customer_id=v_fixture.optout),'optout not lost');
  v_result:=public.ambassadors_local_zapier_customer_update('northline','event-before-optout-'||v_fixture.first_update,v_fixture.first_update,v_fixture.occurred,0,'{"size":"L"}');
  perform pg_temp.assert(v_result->>'status'='applied','integration first profile creation');
  perform public.ambassadors_local_context_preference('northline',v_fixture.first_update,'none','optout-after-'||v_fixture.first_update);
  perform pg_temp.assert((select message_preference='none' and revision=2 from ambassadors_local_context.profiles where customer_id=v_fixture.first_update),'later optout preserved');
  perform pg_temp.assert((select size='L' and not consented from public.customers where id=v_fixture.first_update),'optout leaves preference patch intact without consent grant');
end $$;
-- Strict authority and input bounds are enforced in SQL as well as HTTP.
do $$ declare v_fixture record;v_bad jsonb;begin
  select * into v_fixture from fixture;
  foreach v_bad in array array['{}'::jsonb,'{"consented":true}'::jsonb,'{"messagePreference":"proactive"}'::jsonb,'{"notes":"replace"}'::jsonb,'{"name":"replace"}'::jsonb,'{"size":null}'::jsonb,'{"preferredColors":[1]}'::jsonb,'{"budgetCents":1000001}'::jsonb,'{"budgetCents":1.5}'::jsonb] loop
    begin perform public.ambassadors_local_zapier_customer_update('northline','invalid-'||gen_random_uuid(),v_fixture.customer,v_fixture.occurred,5,v_bad);raise exception 'Invalid patch accepted';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
  end loop;
  begin perform public.ambassadors_local_zapier_customer_update('other','wrong-org-event',v_fixture.customer,v_fixture.occurred,5,'{"size":"S"}');raise exception 'Wrong org accepted';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_zapier_customer_update('northline','missing-customer-event','customer-does-not-exist',v_fixture.occurred,0,'{"size":"S"}');raise exception 'Customer created implicitly';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
end $$;
select pg_temp.assert(not has_table_privilege('anon','ambassadors_local_zapier.receipts','select') and not has_table_privilege('authenticated','ambassadors_local_zapier.watermarks','select'),'private storage ACL');
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_zapier_customer_update(text,text,text,timestamp with time zone,integer,jsonb)','execute'),'integration RPC service-only');
select pg_temp.assert(exists(select 1 from pg_constraint where conrelid='ambassadors_local_zapier.receipts'::regclass and confrelid='public.customers'::regclass and contype='f') and exists(select 1 from pg_constraint where conrelid='ambassadors_local_zapier.watermarks'::regclass and confrelid='public.customers'::regclass and contype='f'),'canonical reset owns all integration data');
select pg_temp.assert(not exists(select 1 from public.orders where customer_id in(select customer from fixture union all select optout from fixture union all select first_update from fixture)),'no commerce effects');
select pg_temp.assert(not exists(select 1 from public.agent_tasks where customer_id in(select customer from fixture union all select optout from fixture union all select first_update from fixture)),'no autonomous tasks or model work');
select pg_temp.assert(not exists(select 1 from public.agent_events where event_type like 'zapier_customer_update_%' and redacted_data->>'customerId' in(select customer from fixture union all select optout from fixture union all select first_update from fixture) and (redacted_data ? 'patch' or redacted_data ? 'notes' or redacted_data ? 'preferredColors')),'public events contain metadata only');
rollback;
select 'Zapier customer update regression passed';
