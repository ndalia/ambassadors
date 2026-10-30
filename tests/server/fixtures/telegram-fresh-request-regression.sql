-- Helpers exist only in the explicitly disposable C39 verifier database.
do $$ begin
 if current_database()<>'ambassadors_telegram_fresh_test' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;
end $$;
create or replace function public.fr_test_assert(ok boolean,label text) returns void language plpgsql as $$ begin
 if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;
end $$;
create or replace function public.fr_test_denied(statement text,expected text) returns void language plpgsql as $$ begin
 begin execute statement;exception when others then if sqlerrm=expected then return;end if;raise exception 'Expected %, got %',expected,sqlerrm;end;
 raise exception 'Expected denial: %',expected;
end $$;
create or replace function public.fr_test_card(label text,suffix text default 'one') returns jsonb language plpgsql as $$
declare customer text:='fr-'||label;agent uuid;task uuid;contact ambassadors_local_contacts.contacts%rowtype;parent uuid;child uuid;msg text;handle text;begin
 select id into strict agent from public.customer_agents where customer_id=customer;
 select * into strict contact from ambassadors_local_contacts.contacts where customer_id=customer;
 msg:=(1001+(select count(*) from ambassadors_local_telegram.children where customer_id=customer))::text;
 handle:=encode(public.digest(label||':'||suffix||':fresh','sha256'),'hex');
 insert into public.agent_tasks(org_id,customer_agent_id,customer_id,kind,state,version,brain_revision,checkpoint_json,receipt_json,idempotency_key)
  values('northline',agent,customer,'prepare_recommendations','input_required',2,3,'{"step":"proposals_ready"}','{}','fr-source-'||label||'-'||suffix) returning id into task;
 insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,contact_id,contact_revision,contact_purpose,status)
  values('northline',customer,task,2,'fr-parent-'||label||'-'||suffix,repeat('a',64),encode(public.digest(contact.chat_id,'sha256'),'hex'),contact.id,contact.revision,contact.purpose,'unknown') returning id into parent;
 insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,contact_id,contact_revision,contact_purpose,status,message_id,feedback_revision,brain_revision)
  values(parent,'northline',customer,task,2,'tee-black-01',encode(public.digest(contact.chat_id,'sha256'),'hex'),'fr-child-'||label||'-'||suffix,repeat('c',64),contact.id,contact.revision,contact.purpose,'accepted',msg,0,3) returning id into child;
 insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose)
  values(handle,child,'fresh-recommendations-0','request_fresh_recommendations',clock_timestamp()+interval '29 days',contact.id,contact.revision,contact.purpose);
 insert into ambassadors_local_telegram.product_callbacks(handle_hash,child_id,source_component_id,action_name,expires_at,contact_id,contact_revision,contact_purpose,expected_feedback_revision)
  values(encode(public.digest(label||':'||suffix||':legacy','sha256'),'hex'),child,'show-updated-picks-0','show_updated_picks',clock_timestamp()+interval '10 minutes',contact.id,contact.revision,contact.purpose,0);
 return jsonb_build_object('customer',customer,'task',task,'contact',contact.id,'parent',parent,'child',child,'handle',handle,'messageId',msg,'chatHash',encode(public.digest(contact.chat_id,'sha256'),'hex'));
end $$;
create or replace function public.fr_test_seed(label text) returns jsonb language plpgsql as $$ declare customer text:='fr-'||label;chat text;begin
 chat:=(400000000+(select count(*) from public.customers))::text;
 insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(customer,'northline','Fresh Customer','new','M',50000,true);
 insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference) values(customer,'northline','PRIVATE NOTE',7,'operator_demo','proactive');
 insert into public.customer_agents(org_id,customer_id,brain_revision) values('northline',customer,3);
 insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
  values('northline',customer,repeat('b',64),chat,chat,'customer_linked','active','transactional_and_proactive',1,clock_timestamp());
 return public.fr_test_card(label);
end $$;
create or replace function public.fr_test_request(label text,suffix text default 'one',callback text default null,p_update bigint default null) returns jsonb language sql as $$
 select public.ambassadors_local_telegram_feedback_fresh_request('northline',repeat('b',64),r.chat_hash,b.handle_hash,r.message_id,
  coalesce(callback,'fr-callback-'||label||'-'||suffix),coalesce(p_update,('x'||substr(md5(coalesce(callback,'fr-callback-'||label||'-'||suffix)),1,12))::bit(48)::bigint))
 from ambassadors_local_telegram.product_callbacks b join ambassadors_local_telegram.children r on r.id=b.child_id
 where b.handle_hash=encode(public.digest(label||':'||suffix||':fresh','sha256'),'hex');
$$;
create or replace function public.fr_test_attention(label text) returns uuid language plpgsql as $$ declare id uuid;begin
 update ambassadors_local_telegram_feedback.refreshes set state='needs_attention',step='delivery',reason_code='PROVIDER_OUTCOME_UNKNOWN',version=version+1,
  checkpoint=checkpoint||'{"deliveryStarted":true}',owner=null,lease_until=null where customer_id='fr-'||label and origin='fresh_request' returning refreshes.id into id;
 return id;
end $$;
create or replace function public.fr_test_release(label text,key text default null) returns jsonb language sql as $$
 select public.ambassadors_local_telegram_feedback_refresh_release('northline','manager_demo',r.customer_id,r.id,
  coalesce((select original_version from ambassadors_local_telegram_feedback.dispositions where command_id=r.id),r.version),coalesce(key,'fr-release-'||label))
 from ambassadors_local_telegram_feedback.refreshes r where r.customer_id='fr-'||label and r.origin='fresh_request' order by r.created_at limit 1;
$$;
create or replace function public.fr_test_prepare_proof(label text,complete boolean default false,p_callbacks jsonb default '[]') returns jsonb language plpgsql as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;claim jsonb;t jsonb;model jsonb;parent jsonb;child jsonb;products jsonb;
 owner uuid:=gen_random_uuid();contact ambassadors_local_contacts.contacts%rowtype;fingerprint text:=repeat('e',64);begin
 select * into strict r from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-'||label and origin='fresh_request';
 update ambassadors_local_telegram_feedback.refreshes set created_at='1990-01-01' where id=r.id;
 claim:=public.ambassadors_local_telegram_feedback_refresh_claim(owner);
 perform public.fr_test_assert(claim->'command'->>'id'=r.id::text,'proof fixture claims exact request');
 select * into strict contact from ambassadors_local_contacts.contacts where id=r.contact_id;
 t:=public.ambassadors_create_agent_task('northline',r.customer_id,jsonb_build_object('kind','prepare_recommendations','idempotencyKey',claim->>'taskKey'));
 t:=public.ambassadors_advance_agent_task('northline',r.customer_id,(t->>'id')::uuid,jsonb_build_object('expectedVersion',0,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
  'state','running','checkpoint',jsonb_build_object('step','profile_loaded','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId'),'idempotencyKey','fr-proof-running-'||r.id));
 products:=jsonb_build_array(jsonb_build_object('productId','tee-black-01','priceCents',3200,'rationale','Catalog-backed offline verification fixture.'));
 t:=public.ambassadors_advance_agent_task('northline',r.customer_id,(t->>'id')::uuid,jsonb_build_object('expectedVersion',1,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
  'state','input_required','checkpoint',jsonb_build_object('step','proposals_ready','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
   'proposals',jsonb_build_object('proposals',products,'requiresCustomerApproval',true,'simulated',true)),'idempotencyKey','fr-proof-ready-'||r.id));
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(r.id,owner,(claim->>'fence')::bigint,jsonb_build_object('taskId',t->>'id','taskVersion',2));
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(r.id,owner,(claim->>'fence')::bigint,'{"modelStarted":true}');
 model:=public.ambassadors_local_reasoning_reserve('northline',r.customer_id,(t->>'id')::uuid,2,claim->>'reasoningKey',fingerprint);
 model:=public.ambassadors_local_reasoning_settle('northline',r.customer_id,(t->>'id')::uuid,claim->>'reasoningKey',fingerprint,'ready',
  jsonb_build_object('summary','Offline receipt fixture.','message','No provider is called by this fixture.','candidateRationales',products),null);
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(r.id,owner,(claim->>'fence')::bigint,jsonb_build_object('reasoningReceiptId',model->>'id'));
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(r.id,owner,(claim->>'fence')::bigint,'{"deliveryStarted":true,"requiredProductIds":["tee-black-01"]}');
 parent:=public.ambassadors_local_telegram_reserve('northline',r.customer_id,(t->>'id')::uuid,2,claim->>'deliveryKey',fingerprint,
  encode(public.digest(contact.chat_id,'sha256'),'hex'),'[]',r.bot_digest,r.contact_id,r.contact_revision,r.contact_purpose);
 perform public.ambassadors_local_telegram_note_intro('northline',r.customer_id,(t->>'id')::uuid,claim->>'deliveryKey',fingerprint,'7100');
 claim:=public.ambassadors_local_telegram_feedback_refresh_checkpoint(r.id,owner,(claim->>'fence')::bigint,jsonb_build_object('deliveryReceiptId',parent->>'id'));
 child:=public.ambassadors_local_telegram_child_reserve('northline',r.customer_id,(t->>'id')::uuid,(parent->>'id')::uuid,2,'tee-black-01','fr-proof-child-'||r.id,
  fingerprint,encode(public.digest(contact.chat_id,'sha256'),'hex'),p_callbacks,r.bot_digest,r.contact_id,r.contact_revision,r.contact_purpose);
 if complete then perform public.ambassadors_local_telegram_child_settle('northline',r.customer_id,(t->>'id')::uuid,(child->>'id')::uuid,'accepted','7101',null,r.contact_id,r.contact_revision,r.contact_purpose);end if;
 return jsonb_build_object('commandId',r.id,'owner',owner,'fence',claim->'fence','taskId',t->>'id','parentId',parent->>'id','childId',child->>'id');
end $$;
create or replace function public.fr_test_complete_proof(label text) returns void language plpgsql as $$
declare r ambassadors_local_telegram_feedback.refreshes%rowtype;c ambassadors_local_telegram.children%rowtype;begin
 select * into strict r from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-'||label and origin='fresh_request';
 select * into strict c from ambassadors_local_telegram.children where idempotency_key='fr-proof-child-'||r.id;
 perform public.ambassadors_local_telegram_child_settle('northline',r.customer_id,c.task_id,c.id,'accepted','7101',null,r.contact_id,r.contact_revision,r.contact_purpose);
end $$;

begin;
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
do $$ declare f jsonb;r jsonb;again jsonb;blocked jsonb;released jsonb;cmd uuid;label text;grant_id uuid:=gen_random_uuid();before_count bigint;begin
 f:=public.fr_test_seed('happy');
 update public.agent_tasks set state='canceled',version=99 where id=(f->>'task')::uuid;
 update public.customer_agents set brain_revision=9 where customer_id='fr-happy';
 insert into ambassadors_local_feedback.revisions(customer_id,org_id,revision) values('fr-happy','northline',5);
 insert into public.agent_memory_consents(id,org_id,customer_agent_id,customer_id,purpose,granted_by,expires_at)
  select grant_id,'northline',id,'fr-happy','recommendations','fr-happy',clock_timestamp()+interval '1 hour' from public.customer_agents where customer_id='fr-happy';
 update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()-interval '1 day' where child_id=(f->>'child')::uuid and action_name='show_updated_picks';
 r:=public.fr_test_request('happy');
 perform public.fr_test_assert(r->>'outcome'='requested' and r->'command'->>'origin'='fresh_request' and r->'command'->>'brainRevision'='9' and r->'command'->>'feedbackRevision'='5','old accepted card captures current context');
 perform public.fr_test_assert((select memory_consent_id=grant_id from ambassadors_local_telegram_feedback.refreshes where id=(r->'command'->>'id')::uuid),'current memory captured');
 perform public.fr_test_assert((r->'command'->>'expiresAt')::timestamptz>clock_timestamp()+interval '14 minutes 59 seconds' and (r->'command'->>'expiresAt')::timestamptz<=clock_timestamp()+interval '15 minutes','fresh deadline bounded');
 again:=public.fr_test_request('happy');perform public.fr_test_assert(again=r,'exact callback replay');
 update public.customer_agents set brain_revision=10,status='disabled' where customer_id='fr-happy';
 update ambassadors_local_context.profiles set message_preference='none' where customer_id='fr-happy';
 again:=public.fr_test_request('happy','one','fr-new-callback-happy');
 perform public.fr_test_assert(again->>'outcome'='already_requested' and again->'command'->>'id'=r->'command'->>'id' and again->'command'->>'brainRevision'='9','consumed handle historical replay');
 perform public.fr_test_denied(format('select public.ambassadors_local_telegram_feedback_fresh_request(%L,%L,%L,%L,%L,%L,1)','northline',repeat('b',64),f->>'chatHash',f->>'handle','9999','fr-wrong-message'),'CONFLICT');
 f:=public.fr_test_seed('gate');perform public.fr_test_card('gate','two');r:=public.fr_test_request('gate');
 blocked:=public.fr_test_request('gate','two');perform public.fr_test_assert(blocked->>'outcome'='request_in_progress' and blocked->'command'='null'::jsonb,'unresolved gate no command');
 perform public.fr_test_assert((select count(*)=1 from ambassadors_local_telegram_feedback.consumed_handles where customer_id='fr-gate'),'blocked handle not consumed');
 cmd:=public.fr_test_attention('gate');released:=public.fr_test_release('gate');
 perform public.fr_test_assert(released->'command'->'disposition'=released->'disposition' and released->'command'->>'state'='needs_attention','disposition mirrors preserved uncertainty');
 perform public.fr_test_assert(released->'disposition'->>'originalStep'='delivery' and released->'disposition'->>'originalReasonCode'='PROVIDER_OUTCOME_UNKNOWN','original uncertain stage retained');
 again:=public.fr_test_request('gate','two');perform public.fr_test_assert(again=blocked,'blocked callback replay remains blocked');
 again:=public.fr_test_request('gate','two','fr-gate-distinct-tap');perform public.fr_test_assert(again->>'outcome'='requested','distinct tap admits unused handle after release');
 perform public.fr_test_assert(public.fr_test_release('gate')=released,'manager exact receipt replay');
 perform public.fr_test_denied(format('select public.ambassadors_local_telegram_feedback_refresh_release(%L,%L,%L,%L,1,%L)','northline','operator_demo','fr-gate',cmd,'fr-operator-release'),'UNAUTHORIZED');
 perform public.fr_test_denied(format('select public.ambassadors_local_telegram_feedback_refresh_release(%L,%L,%L,%L,1,%L)','northline','manager_demo','fr-gate',cmd,'fr-release-gate'),'CONFLICT');
 foreach label in array array['none','withdrawn','shared','contact','expired','agent'] loop
  f:=public.fr_test_seed(label);
  if label='none' then update ambassadors_local_context.profiles set message_preference='none' where customer_id='fr-'||label;
  elsif label='withdrawn' then update public.customers set consented=false where id='fr-'||label;
  elsif label='shared' then update ambassadors_local_contacts.contacts set mode='shared_demo' where customer_id='fr-'||label;
  elsif label='contact' then update ambassadors_local_contacts.contacts set revision=2 where customer_id='fr-'||label;
  elsif label='expired' then update ambassadors_local_telegram.product_callbacks set expires_at=clock_timestamp()-interval '1 second' where handle_hash=f->>'handle';
  else update public.customer_agents set status='disabled' where customer_id='fr-'||label;end if;
  perform public.fr_test_denied(format('select public.fr_test_request(%L)',label),case when label in ('none','withdrawn','agent') then 'CONSENT_REQUIRED' else 'NOT_FOUND' end);
  perform public.fr_test_assert(not exists(select 1 from ambassadors_local_telegram_feedback.refreshes where customer_id='fr-'||label),'denied no command');
 end loop;
 perform public.fr_test_assert(not has_function_privilege('anon','public.ambassadors_local_telegram_feedback_fresh_request(text,text,text,text,text,text,bigint)','execute'),'anon fresh denied');
 perform public.fr_test_assert(not has_table_privilege('service_role','ambassadors_local_telegram_feedback.dispositions','update'),'immutable disposition ACL');
end $$;
rollback;
