-- Helpers exist only in the explicitly disposable verifier database.
do $$ begin
  if current_database()<>'ambassadors_telegram_pause_test' or inet_server_addr() is distinct from '127.0.0.1'::inet
    or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database'; end if;
end $$;
create or replace function public.pause_test_assert(ok boolean,label text) returns void language plpgsql as $$ begin
  if ok is distinct from true then raise exception 'Assertion failed: %',label; end if;
end $$;
create or replace function public.pause_test_denied(statement text,expected text) returns void language plpgsql as $$ begin
  begin execute statement; exception when others then
    if sqlerrm=expected then return; end if; raise exception 'Expected %, got %',expected,sqlerrm;
  end; raise exception 'Expected denial: %',expected;
end $$;
create or replace function public.pause_test_seed(label text) returns jsonb language plpgsql as $$
declare customer text:='tp-'||label;agent uuid;task uuid;contact uuid;parent uuid;child uuid;chat text;handle text;begin
  chat:=(100000000+(select count(*) from public.customers))::text;handle:=encode(public.digest(label,'sha256'),'hex');
  insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(customer,'northline','Pause fixture','new','M',50000,true);
  insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source) values(customer,'northline','PRIVATE NOTE',7,'operator_demo');
  insert into public.customer_agents(org_id,customer_id,brain_revision) values('northline',customer,3) returning id into agent;
  insert into public.agent_tasks(org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,checkpoint_json,receipt_json,idempotency_key)
    values('northline',agent,customer,'prepare_recommendations','input_required',2,3,'{"step":"proposals_ready"}','{}','fixture-task-'||label) returning id into task;
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
    values('northline',customer,repeat('b',64),chat,chat,'customer_linked','active','transactional_and_proactive',1,clock_timestamp()) returning id into contact;
  insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status)
    values('northline',customer,task,2,'fixture-parent-'||label,repeat('a',64),encode(public.digest(chat,'sha256'),'hex'),contact,1,'transactional_and_proactive','unknown') returning id into parent;
  insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id)
    values(parent,'northline',customer,task,2,'denim-wide-01',encode(public.digest(chat,'sha256'),'hex'),'fixture-child-'||label,repeat('c',64),contact,1,'transactional_and_proactive','accepted','1001') returning id into child;
  insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose)
    values(handle,child,'pause-recommendations-0','pause_recommendations',clock_timestamp()+interval '29 days',contact,1,'transactional_and_proactive');
  return jsonb_build_object('customer',customer,'task',task,'contact',contact,'parent',parent,'child',child,'handle',handle,'chatHash',encode(public.digest(chat,'sha256'),'hex'));
end $$;
create or replace function public.pause_test_apply(label text,callback text default 'callback-1',update_id bigint default 1) returns jsonb language sql as $$
  select public.ambassadors_local_telegram_pause_apply('northline',repeat('b',64),c.chat_hash,cb.handle_hash,'1001',callback,update_id)
    from ambassadors_local_telegram.product_callbacks cb join ambassadors_local_telegram.children c on c.id=cb.child_id
    where c.customer_id='tp-'||label and cb.action_name='pause_recommendations';
$$;

begin;
do $$ declare f jsonb;r jsonb;again jsonb;count_before bigint;rev integer;mode text;begin
  f:=public.pause_test_seed('happy');
  select count(*) into count_before from public.agent_events where event_type='messaging_preference_changed';
  r:=public.pause_test_apply('happy');
  perform public.pause_test_assert(r->>'preference'='transactional' and (r->>'changed')::boolean and not (r->>'replayed')::boolean,'pause result');
  perform public.pause_test_assert(r->>'previousContextRevision'='7' and r->>'contextRevision'='8','one context revision');
  perform public.pause_test_assert((select notes='PRIVATE NOTE' from ambassadors_local_context.profiles where customer_id='tp-happy'),'notes preserved');
  perform public.pause_test_assert((select count(*)=count_before+1 from public.agent_events where event_type='messaging_preference_changed'),'one event');
  again:=public.pause_test_apply('happy','different-callback',2);
  perform public.pause_test_assert(again-'replayed'=r-'replayed' and (again->>'replayed')::boolean,'new callback id same receipt');
  perform public.ambassadors_local_context_preference('northline','tp-happy','proactive','storefront-re-enable');
  again:=public.pause_test_apply('happy','after-enable',3);
  perform public.pause_test_assert((again->>'replayed')::boolean and (select message_preference='proactive' and revision=9 from ambassadors_local_context.profiles where customer_id='tp-happy'),'consumed handle cannot undo later choice');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_product_resolve_callback(%L,%L,%L)','northline',f->>'chatHash',f->>'handle'),'NOT_FOUND');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_pause_apply(%L,%L,%L,%L,%L,%L,4)','northline',repeat('b',64),f->>'chatHash',f->>'handle','1002','callback-4'),'CONFLICT');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_pause_resolve(%L,%L,%L,%L)','northline',repeat('c',64),f->>'chatHash',f->>'handle'),'NOT_FOUND');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_pause_resolve(%L,%L,%L,%L)','northline',repeat('b',64),repeat('d',64),f->>'handle'),'NOT_FOUND');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_pause_apply(%L,%L,%L,%L,%L,%L,4)','northline',repeat('b',64),f->>'chatHash',f->>'handle','bad-message','callback-4'),'INVALID_INPUT');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_pause_apply(%L,%L,%L,%L,%L,%L,4)','northline',repeat('b',64),f->>'chatHash',f->>'handle','1001',repeat('x',129)),'INVALID_INPUT');
  perform public.pause_test_denied(format('select public.ambassadors_local_telegram_pause_apply(%L,%L,%L,%L,%L,%L,9007199254740992)','northline',repeat('b',64),f->>'chatHash',f->>'handle','1001','callback-4'),'INVALID_INPUT');
  update ambassadors_local_contacts.contacts set revision=2 where id=(f->>'contact')::uuid;
  perform public.pause_test_denied('select public.pause_test_apply(''happy'')','NOT_FOUND');
  foreach mode in array array['transactional','none'] loop
    f:=public.pause_test_seed(mode);
    update ambassadors_local_context.profiles set message_preference=mode where customer_id=f->>'customer';
    select count(*) into count_before from public.agent_events where event_type='messaging_preference_changed';
    r:=public.pause_test_apply(mode);
    perform public.pause_test_assert(r->>'preference'=mode and not (r->>'changed')::boolean and r->>'contextRevision'='7','no-op preserves downscope');
    perform public.pause_test_assert((select count(*)=count_before from public.agent_events where event_type='messaging_preference_changed'),'no-op emits no event');
    perform public.ambassadors_local_context_preference('northline',f->>'customer','proactive','re-enable-'||mode);
    again:=public.pause_test_apply(mode);
    perform public.pause_test_assert((again->>'replayed')::boolean and (select message_preference='proactive' from ambassadors_local_context.profiles where customer_id=f->>'customer'),'no-op consumed handle');
  end loop;
  f:=public.pause_test_seed('stale-task');
  update public.agent_tasks set version=99,state='canceled' where id=(f->>'task')::uuid;
  update public.customer_agents set brain_revision=99 where customer_id=f->>'customer';
  perform public.pause_test_assert((public.pause_test_apply('stale-task')->>'changed')::boolean,'task freshness does not block downscope');
  foreach mode in array array['shared_demo','revoked','unverified','sender','consent','unaccepted','expired','source','callback-contact'] loop
    f:=public.pause_test_seed(mode);
    if mode='shared_demo' then update ambassadors_local_contacts.contacts set mode='shared_demo' where id=(f->>'contact')::uuid;
    elsif mode='revoked' then update ambassadors_local_contacts.contacts set status='revoked' where id=(f->>'contact')::uuid;
    elsif mode='unverified' then update ambassadors_local_contacts.contacts set verified_at=null where id=(f->>'contact')::uuid;
    elsif mode='sender' then update ambassadors_local_contacts.contacts set sender_id='123' where id=(f->>'contact')::uuid;
    elsif mode='consent' then update public.customers set consented=false where id=f->>'customer';
    elsif mode='unaccepted' then update ambassadors_local_telegram.children set status='unknown' where id=(f->>'child')::uuid;
    elsif mode='expired' then update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()-interval '1 second' where handle_hash=f->>'handle';
    elsif mode='source' then update ambassadors_local_telegram.product_callbacks set source_component_id='pause-recommendations-1' where handle_hash=f->>'handle';
    else update ambassadors_local_telegram.product_callbacks set contact_revision=99 where handle_hash=f->>'handle';end if;
    perform public.pause_test_denied(format('select public.pause_test_apply(%L)',mode),'NOT_FOUND');
    perform public.pause_test_assert(not exists(select 1 from ambassadors_local_telegram_preferences.pauses where customer_id=f->>'customer'),'denied source no receipt');
  end loop;
  perform public.pause_test_assert(not has_function_privilege('anon','public.ambassadors_local_telegram_pause_apply(text,text,text,text,text,text,bigint)','execute'),'anon denied');
  perform public.pause_test_assert(not has_function_privilege('authenticated','public.ambassadors_local_telegram_pause_resolve(text,text,text,text)','execute'),'authenticated denied');
  perform public.pause_test_assert(has_function_privilege('service_role','public.ambassadors_local_telegram_pause_apply(text,text,text,text,text,text,bigint)','execute'),'service execute');
  perform public.pause_test_assert(not has_table_privilege('service_role','ambassadors_local_telegram_preferences.pauses','update'),'receipt immutable to service');
end $$;
rollback;
create or replace function public.pause_test_register(label text,action text,lifetime interval,source text default 'pause-recommendations-0',shared boolean default false)
returns jsonb language plpgsql as $$ declare f jsonb;callbacks jsonb;result jsonb;begin
  f:=public.pause_test_seed(label);
  delete from ambassadors_local_telegram.product_callbacks where child_id=(f->>'child')::uuid;
  delete from ambassadors_local_telegram.children where id=(f->>'child')::uuid;
  update ambassadors_local_telegram.receipts set status='sending' where id=(f->>'parent')::uuid;
  if shared then update ambassadors_local_contacts.contacts set mode='shared_demo' where id=(f->>'contact')::uuid;end if;
  insert into ambassadors_local_reasoning.receipts(org_id,customer_id,task_id,task_version,brain_revision,idempotency_key,fingerprint,status,result_json)
    select 'northline',f->>'customer',(f->>'task')::uuid,2,3,'reasoning-'||label,repeat('d',64),'ready',
      jsonb_build_object('candidateRationales',jsonb_build_array(jsonb_build_object('productId',id,'priceCents',price_cents)))
      from public.products where id='denim-wide-01' and org_id='northline';
  callbacks:=jsonb_build_array(jsonb_build_object('handleHash',f->>'handle','sourceComponentId',source,'actionName',action,'expiresAt',clock_timestamp()+lifetime));
  result:=public.ambassadors_local_telegram_child_reserve('northline',f->>'customer',(f->>'task')::uuid,(f->>'parent')::uuid,2,
    'denim-wide-01','registered-'||label,repeat('e',64),f->>'chatHash',callbacks,repeat('b',64),(f->>'contact')::uuid,1,'transactional_and_proactive');
  return result;
end $$;
begin;
select public.pause_test_register('register-pause','pause_recommendations',interval '2 days');
select public.pause_test_register('register-ordinary','explain_product',interval '59 minutes','explain-product-0');
select public.pause_test_denied('select public.pause_test_register(''register-too-long'',''pause_recommendations'',interval ''30 days 1 second'')','INVALID_INPUT');
select public.pause_test_denied('select public.pause_test_register(''register-ordinary-long'',''explain_product'',interval ''1 hour 1 second'',''explain-product-0'')','INVALID_INPUT');
select public.pause_test_denied('select public.pause_test_register(''register-shared'',''pause_recommendations'',interval ''2 days'',''pause-recommendations-0'',true)','INVALID_INPUT');
select public.pause_test_denied('select public.pause_test_register(''register-wrong-source'',''pause_recommendations'',interval ''2 days'',''pause-recommendations-1'')','INVALID_INPUT');
-- A long-lived pause is readable even when its ordinary sibling has expired.
update ambassadors_local_telegram.children set status='accepted',message_id='1001',created_at=clock_timestamp()-interval '2 days' where customer_id='tp-register-pause';
insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose)
  select repeat('f',64),id,'explain-product-0','explain_product',clock_timestamp()-interval '1 day',contact_id,contact_revision,contact_purpose
  from ambassadors_local_telegram.children where customer_id='tp-register-pause';
select public.pause_test_assert((public.pause_test_apply('register-pause')->>'changed')::boolean,'day-two pause works');
select public.pause_test_denied(format('select public.ambassadors_local_telegram_product_resolve_callback(%L,%L,%L)','northline',chat_hash,repeat('f',64)),'NOT_FOUND')
  from ambassadors_local_telegram.children where customer_id='tp-register-pause';
rollback;
