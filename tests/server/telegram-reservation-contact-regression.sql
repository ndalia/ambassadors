-- Real RPC regression, fake Telegram identities, no provider calls. Everything rolls back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong isolated loopback database'; end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin
  if ok is distinct from true then raise exception 'Assertion failed: %',label; end if;
end $$;
create function pg_temp.denied(q text,label text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then
    if sqlerrm in ('INVALID_INPUT','CONSENT_REQUIRED','CONFLICT','NOT_FOUND') then return; end if; raise;
  end; raise exception 'Unexpected success: %',label;
end $$;
create function pg_temp.chat_hash(chat text) returns text language sql immutable as $$ select encode(sha256(convert_to(chat,'utf8')),'hex'); $$;
-- Use canonical customer-agent transitions; only model output is a local storage fixture.
create function pg_temp.ready_task(customer text) returns jsonb language plpgsql as $$
declare t jsonb;p jsonb;product_ids jsonb;result jsonb;reserved jsonb;k text:='contact-storage-'||gen_random_uuid(); begin
  perform public.ambassadors_bootstrap_customer_agent('northline',customer,k||'-bootstrap');
  t:=public.ambassadors_create_agent_task('northline',customer,jsonb_build_object('kind','prepare_recommendations','idempotencyKey',k||'-task'));
  t:=public.ambassadors_advance_agent_task('northline',customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',0,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
    'state','running','checkpoint',jsonb_build_object('step','profile_loaded','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId'),'idempotencyKey',k||'-step0'));
  select jsonb_agg(jsonb_build_object('productId',id,'priceCents',price_cents,'rationale','A catalog-backed fixture recommendation.') order by price_cents,id) into p from (
    select p.id,p.price_cents from public.products p join public.customers c on c.id=customer and c.org_id=p.org_id
      where p.org_id='northline' and p.price_cents<=c.budget_cents and exists(select 1 from public.inventory i where i.product_id=p.id and i.org_id=p.org_id and i.qty>0)
      order by p.price_cents,p.id limit 2) eligible;
  perform pg_temp.assert(jsonb_array_length(p)=2,'fixture has two in-stock budget-eligible products');
  t:=public.ambassadors_advance_agent_task('northline',customer,(t->>'id')::uuid,jsonb_build_object('expectedVersion',1,'brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
    'state','input_required','checkpoint',jsonb_build_object('step','proposals_ready','brainRevision',t->'brainRevision','memoryConsentId',t->'memoryConsentId',
      'proposals',jsonb_build_object('proposals',p,'requiresCustomerApproval',true,'simulated',true)),'idempotencyKey',k||'-step1'));
  reserved:=public.ambassadors_local_reasoning_reserve('northline',customer,(t->>'id')::uuid,2,k||'-reasoning',repeat('f',64));
  result:=jsonb_build_object('summary','Offline storage fixture only.','topProductId',p->0->>'productId','message','Offline storage fixture only; no provider call.',
    'candidateRationales',p,'metadata',jsonb_build_object('model','fixture','responseId','fixture-only','inputTokens',0,'outputTokens',0));
  perform public.ambassadors_local_reasoning_settle('northline',customer,(t->>'id')::uuid,k||'-reasoning',repeat('f',64),'ready',result,null);
  return t||jsonb_build_object('fixtureProducts',p);
end $$;
-- Override only the two fixture owners transaction-locally; preserve their IDs and all other customer bindings.
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
  values('northline','maya',repeat('a',64),'927001','shared_demo','active','transactional_and_proactive',1),
    ('northline','jordan',repeat('a',64),'927001','shared_demo','active','transactional_and_proactive',1)
  on conflict(org_id,customer_id) do update set bot_digest=excluded.bot_digest,chat_id=excluded.chat_id,mode=excluded.mode,
    status=excluded.status,purpose=excluded.purpose,revision=excluded.revision;
set local role service_role;
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference)
  values('maya','northline','',1,'reservation-regression','proactive'),('jordan','northline','',1,'reservation-regression','proactive')
  on conflict(customer_id) do update set message_preference='proactive';
select public.ambassadors_local_telegram_contact_seed_demo('northline',repeat('a',64),'927001');
do $$
declare maya jsonb:=pg_temp.ready_task('maya');jordan jsonb:=pg_temp.ready_task('jordan');t uuid:=(maya->>'id')::uuid;jt uuid:=(jordan->>'id')::uuid;
  contact jsonb;other_contact jsonb;cid uuid;rev integer;parent jsonb;child jsonb;again jsonb;mapping jsonb;historical jsonb;changed jsonb;
  chat text:=pg_temp.chat_hash('927001');cb jsonb;pcb jsonb;k text:='contact-parent-'||gen_random_uuid();ck text:='contact-child-'||gen_random_uuid();
  first_product text:=maya->'fixtureProducts'->0->>'productId';second_product text:=maya->'fixtureProducts'->1->>'productId';
  parent_handle text:=repeat('1',64);child_handle text:=repeat('2',64);jordan_parent jsonb;challenge jsonb;new_contact jsonb;
begin
  contact:=public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'proactive');
  other_contact:=public.ambassadors_local_telegram_contact_resolve('northline','jordan',repeat('a',64),'proactive');
  cid:=(contact->>'id')::uuid;rev:=(contact->>'revision')::integer;
  perform pg_temp.assert(cid is not null and rev=1 and contact->>'mode'='shared_demo','explicit demo contact resolved');
  cb:=jsonb_build_array(jsonb_build_object('handleHash',parent_handle,'sourceComponentId','cancel-task','actionName','cancel_task','expiresAt',clock_timestamp()+interval '10 minutes'));
  pcb:=jsonb_build_array(jsonb_build_object('handleHash',child_handle,'sourceComponentId','choose-0','actionName','choose_product','expiresAt',clock_timestamp()+interval '10 minutes'));
  -- Legacy arities may not bypass required binding through an old overload or defaulted arguments.
  perform pg_temp.assert(to_regprocedure('public.ambassadors_local_telegram_reserve(text,text,uuid,integer,text,text,text,jsonb)') is null,'old parent overload removed');
  perform pg_temp.assert(to_regprocedure('public.ambassadors_local_telegram_child_reserve(text,text,uuid,uuid,integer,text,text,text,text,jsonb)') is null,'old child overload removed');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_reserve(''northline'',''maya'',%L,2,%L,%L,%L,''[]''::jsonb)',t,k||'-legacy',repeat('b',64),chat),'unbound default parent call');
  -- A current proactive preference does not expand a transactional-only contact purpose.
  changed:=public.ambassadors_local_telegram_contact_change('northline','maya',cid,'purpose','transactional',rev,k||'-transactional',null);
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_reserve(''northline'',''maya'',%L,2,%L,%L,%L,''[]''::jsonb,%L,%L,2,''transactional_and_proactive'')',t,k||'-purpose-denied',repeat('b',64),chat,repeat('a',64),cid),'transactional contact rejects proactive parent despite proactive preference');
  changed:=public.ambassadors_local_telegram_contact_change('northline','maya',cid,'purpose','transactional_and_proactive',2,k||'-proactive',null);rev:=3;
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_reserve(''northline'',''maya'',%L,2,%L,%L,%L,''[]''::jsonb,%L,%L,1,''transactional_and_proactive'')',t,k||'-old-revision',repeat('b',64),chat,repeat('a',64),cid),'old contact revision cannot reserve');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_reserve(''northline'',''maya'',%L,2,%L,%L,%L,''[]''::jsonb,%L,%L,3,''transactional_and_proactive'')',t,k||'-wrong-chat',repeat('b',64),repeat('9',64),repeat('a',64),cid),'forged destination hash cannot reserve');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_reserve(''northline'',''maya'',%L,2,%L,%L,%L,''[]''::jsonb,%L,%L,1,''transactional_and_proactive'')',t,k||'-other-contact',repeat('b',64),chat,repeat('a',64),other_contact->>'id'),'other customer contact cannot reserve');
  parent:=public.ambassadors_local_telegram_reserve('northline','maya',t,2,k,repeat('b',64),chat,cb,repeat('a',64),cid,rev,'transactional_and_proactive');
  again:=public.ambassadors_local_telegram_reserve('northline','maya',t,2,k,repeat('b',64),chat,cb,repeat('a',64),cid,rev,'transactional_and_proactive');
  perform pg_temp.assert(parent->>'newlyReserved'='true' and again->>'newlyReserved'='false' and parent->>'id'=again->>'id','bound parent replay is idempotent');
  perform pg_temp.assert(parent->>'contactId'=cid::text and parent->>'contactRevision'=rev::text and parent->>'contactPurpose'='transactional_and_proactive','parent snapshots exact binding');
  parent:=public.ambassadors_local_telegram_settle('northline','maya',t,k,repeat('b',64),'accepted','fixture-intro',null,cid,rev,'transactional_and_proactive');
  child:=public.ambassadors_local_telegram_child_reserve('northline','maya',t,(parent->>'id')::uuid,2,first_product,ck,repeat('c',64),chat,pcb,repeat('a',64),cid,rev,'transactional_and_proactive');
  perform pg_temp.assert(child->>'contactId'=cid::text and child->>'contactRevision'=rev::text and child->>'contactPurpose'='transactional_and_proactive','child snapshots exact binding');
  child:=public.ambassadors_local_telegram_child_settle('northline','maya',t,(child->>'id')::uuid,'accepted','fixture-product',null,cid,rev,'transactional_and_proactive');
  mapping:=public.ambassadors_local_telegram_resolve_callback('northline',chat,parent_handle);
  perform pg_temp.assert(mapping->>'customerId'='maya' and mapping->>'contactRevision'=rev::text,'active task callback resolves own binding');
  mapping:=public.ambassadors_local_telegram_product_resolve_callback('northline',chat,child_handle);
  perform pg_temp.assert(mapping->>'customerId'='maya' and mapping->>'productId'=first_product and mapping->>'contactRevision'=rev::text,'active product callback resolves own binding');
  -- Same shared destination is explicit for Jordan, but never transfers owner/task identity.
  jordan_parent:=public.ambassadors_local_telegram_reserve('northline','jordan',jt,2,k||'-jordan',repeat('b',64),chat,'[]'::jsonb,repeat('a',64),(other_contact->>'id')::uuid,1,'transactional_and_proactive');
  perform pg_temp.assert(jordan_parent->>'customerId'='jordan' and jordan_parent->>'contactId'=other_contact->>'id','shared chat keeps independent customer binding');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_child_reserve(''northline'',''jordan'',%L,%L,2,%L,%L,%L,%L,''[]''::jsonb,%L,%L,1,''transactional_and_proactive'')',jt,parent->>'id',first_product,ck||'-foreign',repeat('c',64),chat,repeat('a',64),other_contact->>'id'),'parent from another customer cannot receive children');
  changed:=public.ambassadors_local_telegram_contact_change('northline','maya',cid,'purpose','transactional',rev,k||'-narrow',null);
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_resolve_callback(''northline'',%L,%L)',chat,parent_handle),'purpose change invalidates task callback');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_product_resolve_callback(''northline'',%L,%L)',chat,child_handle),'purpose change invalidates product callback');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_child_reserve(''northline'',''maya'',%L,%L,2,%L,%L,%L,%L,''[]''::jsonb,%L,%L,3,''transactional_and_proactive'')',t,parent->>'id',second_product,ck||'-stale',repeat('c',64),chat,repeat('a',64),cid),'narrowed contact blocks next child');
  changed:=public.ambassadors_local_telegram_contact_change('northline','maya',cid,'revoke',null,4,k||'-revoke',null);
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_resolve_callback(''northline'',%L,%L)',chat,parent_handle),'revoke invalidates old task callback');
  historical:=public.ambassadors_local_telegram_get('northline','maya',t,(parent->>'id')::uuid);
  perform pg_temp.assert(historical->>'status'='accepted' and historical->>'contactRevision'='3','revocation preserves historical acceptance evidence');
  perform pg_temp.assert(not(historical ? 'chatId') and not(historical ? 'chat_hash') and not(historical::text like '%927001%'),'historical receipt has no raw or hashed destination');
  -- Relink to a new fake private chat requires proof + browser confirmation and cannot retarget the old parent.
  challenge:=public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('d',64),repeat('e',64),'transactional_and_proactive',5,k||'-link');
  perform public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('e',64),'927002','927002',true);
  new_contact:=public.ambassadors_local_telegram_link_confirm('northline','maya',(challenge->>'id')::uuid,repeat('d',64),5,k||'-confirm');
  perform pg_temp.assert(new_contact->'contact'->>'revision'='6','relink advances revision');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_product_resolve_callback(''northline'',%L,%L)',chat,child_handle),'relink cannot revive old product callback');
  perform pg_temp.denied(format('select public.ambassadors_local_telegram_child_reserve(''northline'',''maya'',%L,%L,2,%L,%L,%L,%L,''[]''::jsonb,%L,%L,6,''transactional_and_proactive'')',t,parent->>'id',second_product,ck||'-retarget',repeat('c',64),pg_temp.chat_hash('927002'),repeat('a',64),cid),'old parent cannot retarget new contact revision');
  perform pg_temp.assert((select count(*)=1 from ambassadors_local_telegram.children where parent_id=(parent->>'id')::uuid),'all denied new children left no reservation');
  perform pg_temp.assert(not exists(select 1 from ambassadors_local_telegram.receipts where idempotency_key in(k||'-purpose-denied',k||'-old-revision',k||'-wrong-chat',k||'-other-contact',k||'-legacy')),'denied parents left no reservation');
  perform pg_temp.assert(not has_table_privilege('anon','ambassadors_local_contacts.contacts','select') and not has_table_privilege('authenticated','ambassadors_local_telegram.children','select'),'browser roles cannot inspect destination or binding storage');
end $$;
rollback;
select 'PASSED: canonical task parent/child binding, purpose/revision/chat/owner denial, callback invalidation, history redaction; all fixtures rolled back';
