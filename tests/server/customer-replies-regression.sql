-- Reply-bound intake and operator review; all synthetic contacts/messages/activity roll back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong reply test database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
update ambassadors_local_workflow_jobs.config set enabled=false;
update public.customers set consented=true where org_id='northline' and id in ('maya','jordan');
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
  values('northline','maya',repeat('a',64),'100099','shared_demo','active','transactional_and_proactive',1),
    ('northline','jordan',repeat('a',64),'100099','shared_demo','active','transactional_and_proactive',1)
  on conflict(org_id,customer_id) do update set bot_digest=excluded.bot_digest,chat_id=excluded.chat_id,mode='shared_demo',status='active',purpose=excluded.purpose,revision=contacts.revision+1;
create temporary table source_ids(label text primary key,id uuid,reference_id text);
create temporary table context_before as select c.id,c.preferred_styles,c.preferred_colors,c.size,c.budget_cents,c.consented,p.notes,p.message_preference,p.revision,a.brain_revision
  from public.customers c left join ambassadors_local_context.profiles p on p.customer_id=c.id left join public.customer_agents a on a.customer_id=c.id where c.id='maya';
-- Receipt fixtures contain only synthetic provider IDs, bound to the rollback-only contact snapshots.
insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose)
  select 'northline','maya',gen_random_uuid(),1,'reply-parent-'||gen_random_uuid(),repeat('b',64),encode(digest('100099','sha256'),'hex'),'accepted','5001',id,revision,purpose
    from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
insert into source_ids select 'parent',id,task_id::text from ambassadors_local_telegram.receipts where chat_hash=encode(digest('100099','sha256'),'hex') and message_id='5001';
insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,provider_status,contact_id,contact_revision,contact_purpose)
  select 'northline','maya',gen_random_uuid(),1,'reply-partial-'||gen_random_uuid(),repeat('b',64),encode(digest('100099','sha256'),'hex'),'unknown','5002','unknown',id,revision,purpose
    from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
insert into ambassadors_local_telegram.children(parent_id,org_id,customer_id,task_id,task_version,product_id,chat_hash,idempotency_key,fingerprint,status,message_id,contact_id,contact_revision,contact_purpose)
  select id,org_id,customer_id,task_id,task_version,'tee-black-01',chat_hash,'reply-child-'||gen_random_uuid(),repeat('c',64),'accepted','5003',contact_id,contact_revision,contact_purpose
    from ambassadors_local_telegram.receipts where id=(select id from source_ids where label='parent');
insert into source_ids select 'child',id,task_id::text from ambassadors_local_telegram.children where message_id='5003' and chat_hash=encode(digest('100099','sha256'),'hex');
-- Use a canonical purchase for confirmation/recovery source order identity.
do $$ declare v_key text:='reply-purchase-'||gen_random_uuid();v_consent jsonb;v_order jsonb;v_price integer;v_contact ambassadors_local_contacts.contacts%rowtype;v_job uuid;v_offer uuid:=gen_random_uuid();begin
  update public.inventory set qty=greatest(qty,10) where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';
  select price_cents into v_price from public.products where id='tee-black-01';
  v_consent:=public.ambassadors_consent('northline','maya',jsonb_build_object('customerId','maya','productId','tee-black-01','maxPriceCents',v_price,'idempotencyKey',v_key||'-consent'));
  v_order:=public.ambassadors_order('northline','maya',jsonb_build_object('customerId','maya','productId','tee-black-01','qty',1,'authorizationToken',v_consent->>'authorizationToken','idempotencyKey',v_key),false);
  select * into v_contact from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
  insert into ambassadors_local_workflows.deliveries(org_id,customer_id,workflow_id,receipt_id,order_id,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose,bot_digest)
    values('northline','maya','purchase_confirmation',(v_order->'receipt'->>'id')::uuid,(v_order->>'orderId')::uuid,encode(digest('100099','sha256'),'hex'),'accepted','5004',v_contact.id,v_contact.revision,v_contact.purpose,repeat('a',64));
  insert into ambassadors_local_workflow_jobs.jobs(org_id,customer_id,order_id,source_receipt_id,source_run_id,workflow_id,rule_revision,state,step,contact_id,contact_revision,contact_purpose,source_offer_id,source_offer_version)
    values('northline','maya',(v_order->>'orderId')::uuid,(v_order->'receipt'->>'id')::uuid,(v_order->'run'->>'id')::uuid,'shipment_recovery_offer',1,'accepted','done',v_contact.id,v_contact.revision,v_contact.purpose,v_offer,2) returning id into v_job;
  insert into ambassadors_local_workflow_jobs.recovery_deliveries(job_id,org_id,customer_id,offer_id,offer_version,contact_id,contact_revision,contact_purpose,bot_digest,chat_hash,idempotency_key,fingerprint,status,message_id)
    values(v_job,'northline','maya',v_offer,2,v_contact.id,v_contact.revision,v_contact.purpose,repeat('a',64),encode(digest('100099','sha256'),'hex'),'reply-recovery-'||gen_random_uuid(),repeat('d',64),'accepted','5005');
end $$;
insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose)
  select 'northline','jordan',gen_random_uuid(),1,'reply-jordan-'||gen_random_uuid(),repeat('b',64),encode(digest('100099','sha256'),'hex'),'accepted','5006',id,revision,purpose
    from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='jordan';
create temporary table received(label text primary key,id uuid);
do $$ declare v_result jsonb;v_again jsonb;i integer;begin
  for i in 1..6 loop
    v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),91000+i,'100099','100099',(92000+i)::text,(5000+i)::text,true,true,'  Reply evidence '||i||' — preserve whitespace.  ');
    perform pg_temp.assert(v_result->>'disposition'='accepted','exact provider source accepted '||i);
    insert into received values('source-'||i,(v_result->>'replyId')::uuid);
  end loop;
  perform pg_temp.assert((select customer_id='jordan' from ambassadors_local_replies.replies where id=(select id from received where label='source-6')),'shared chat reply identifies Jordan only from exact source');
  perform pg_temp.assert((select text='  Reply evidence 1 — preserve whitespace.  ' from ambassadors_local_replies.replies where id=(select id from received where label='source-1')),'raw text remains exact');
  perform pg_temp.assert((select source_kind='product_card' and reference_id=(select reference_id from source_ids where label='child') from ambassadors_local_replies.replies where id=(select id from received where label='source-3')),'product card references its task');
  v_again:=public.ambassadors_local_customer_reply_intake(repeat('a',64),91001,'100099','100099','92001','5001',true,true,'changed duplicate body cannot overwrite');
  perform pg_temp.assert(v_again->>'disposition'='duplicate' and (v_again->>'replyId')::uuid=(select id from received where label='source-1'),'update replay deduplicates before cursor retry');
  v_again:=public.ambassadors_local_customer_reply_intake(repeat('a',64),91999,'100099','100099','92001','5001',true,true,'edited message cannot overwrite');
  perform pg_temp.assert(v_again->>'disposition'='duplicate','incoming provider message deduplicates under another update id');
  perform pg_temp.assert((select count(*)=6 from ambassadors_local_replies.replies where bot_digest=repeat('a',64) and chat_hash=encode(digest('100099','sha256'),'hex')),'six distinct sources, no duplicate intake');
end $$;
-- Invalid sources/envelopes remain consumable and never acquire a customer identity.
do $$ declare v_result jsonb;begin
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('f',64),93001,'100099','100099','94001','5001',true,true,'Wrong bot does not identify anyone.');perform pg_temp.assert(v_result->>'disposition'='ignored','foreign bot');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93002,'100098','100098','94002','5001',true,true,'Wrong chat does not identify anyone.');perform pg_temp.assert(v_result->>'disposition'='ignored','foreign chat');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93003,'-100099','100099','94003','5001',true,false,'Group message never enters customer context.');perform pg_temp.assert(v_result->>'disposition'='ignored','group denied');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93004,'100099','100098','94004','5001',true,true,'Wrong sender never enters customer context.');perform pg_temp.assert(v_result->>'disposition'='ignored','sender mismatch');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93005,'100099','100099','94005',null,true,true,'I am Maya, please change my preferences.');perform pg_temp.assert(v_result->>'disposition'='ignored','plain text never supplies identity');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93006,'100099','100099','94006','5001',false,true,'Reply to a nonbot message.');perform pg_temp.assert(v_result->>'disposition'='ignored','reply bot proof required');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93007,'100099','100099','94007','5999',true,true,'Unknown source.');perform pg_temp.assert(v_result->>'disposition'='ignored','unknown message');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93008,'100099','100099','94008','5001',true,true,repeat('x',4097));perform pg_temp.assert(v_result->>'disposition'='ignored','oversize text');
  v_result:=public.ambassadors_local_customer_reply_intake(repeat('a',64),93009,'100099','100099','94009','5001',true,true,'/start confidential-link-challenge');perform pg_temp.assert(v_result->>'disposition'='ignored','link challenge never stored as raw reply');
end $$;
-- Two accepted source rows with the same provider message never guess between customers.
insert into ambassadors_local_telegram.receipts(org_id,customer_id,task_id,task_version,idempotency_key,fingerprint,chat_hash,status,message_id,contact_id,contact_revision,contact_purpose)
  select 'northline','jordan',gen_random_uuid(),1,'reply-ambiguous-'||gen_random_uuid(),repeat('b',64),encode(digest('100099','sha256'),'hex'),'accepted','5001',id,revision,purpose
    from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='jordan';
select pg_temp.assert(public.ambassadors_local_customer_reply_intake(repeat('a',64),95001,'100099','100099','96001','5001',true,true,'Ambiguous source must not be assigned.')->>'reason'='AMBIGUOUS_SOURCE','ambiguous shared source');
update ambassadors_local_contacts.contacts set revision=revision+1 where org_id='northline' and customer_id='maya';
select pg_temp.assert(public.ambassadors_local_customer_reply_intake(repeat('a',64),95002,'100099','100099','96002','5003',true,true,'Old contact revision must not be assigned.')->>'reason'='CONTACT_NOT_CURRENT','relink invalidates old source');
update ambassadors_local_contacts.contacts set status='revoked' where org_id='northline' and customer_id='jordan';
select pg_temp.assert(public.ambassadors_local_customer_reply_intake(repeat('a',64),95003,'100099','100099','96003','5006',true,true,'Revoked contact must not be assigned.')->>'reason'='CONTACT_NOT_CURRENT','revocation blocks new intake');
-- Operator review is versioned; manager is read-only and resolved is terminal.
do $$ declare v_id uuid:=(select id from received where label='source-1');v_result jsonb;v_again jsonb;v_key text:='reply-review-'||gen_random_uuid();begin
  begin perform public.ambassadors_local_customer_replies_list('northline','maya',null);raise exception 'Customer listed staff inbox';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  perform pg_temp.assert(public.ambassadors_local_customer_replies_list('northline','manager_demo','maya')->'replies' is not null,'manager can read');
  begin perform public.ambassadors_local_customer_reply_review('northline','manager_demo',v_id,'reviewed','Manager cannot mutate this inbox.',1,v_key);raise exception 'Manager reviewed';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  v_result:=public.ambassadors_local_customer_reply_review('northline','operator_demo',v_id,'reviewed','Read the message; no preferences changed.',1,v_key);
  v_again:=public.ambassadors_local_customer_reply_review('northline','operator_demo',v_id,'reviewed','Read the message; no preferences changed.',1,v_key);
  perform pg_temp.assert(v_result=v_again and v_result->>'version'='2','exact review receipt replay');
  begin perform public.ambassadors_local_customer_reply_review('northline','operator_demo',v_id,'reviewed','Changed content under the same request key.',1,v_key);raise exception 'Changed replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_review('northline','operator_demo',v_id,'resolved','A stale version cannot resolve this reply.',1,v_key||'-stale');raise exception 'Stale version accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  v_result:=public.ambassadors_local_customer_reply_review('northline','operator_demo',v_id,'resolved','Reviewed and resolved without a commerce action.',2,v_key||'-resolved');
  begin perform public.ambassadors_local_customer_reply_review('northline','operator_demo',v_id,'reviewed','A resolved reply cannot be reopened.',3,v_key||'-terminal');raise exception 'Terminal reply reopened';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform pg_temp.assert((select count(*)=3 from ambassadors_local_replies.audit where reply_id=v_id),'received and two transitions audited once');
  perform pg_temp.assert((select count(*)=2 from ambassadors_local_replies.review_receipts where reply_id=v_id),'private replay receipts bind the source for cascading demo reset');
  perform pg_temp.assert(not(v_result ? 'chat_hash') and not(v_result ? 'contactId') and not(v_result ? 'message_id') and not(v_result ? 'bot_digest'),'public DTO omits transport identity');
  begin update ambassadors_local_replies.replies set text='Rewritten raw evidence' where id=v_id;raise exception 'Raw message rewritten';exception when raise_exception then if sqlerrm<>'IMMUTABLE_CUSTOMER_REPLY' then raise;end if;end;
end $$;
select pg_temp.assert(not exists(select 1 from public.agent_events where event_type like 'customer_reply_%' and (summary like '%Reply evidence%' or redacted_data::text like '%Reply evidence%')),'events contain identifiers, not raw reply text');
select pg_temp.assert(not exists(select 1 from public.mutation_receipts where action='customer_reply_review'),'raw reply replay receipts stay in private schema');
select pg_temp.assert(exists(select 1 from pg_constraint where conrelid='ambassadors_local_replies.review_receipts'::regclass and confrelid='ambassadors_local_replies.replies'::regclass and contype='f'),'canonical demo reset includes private review receipts');
select pg_temp.assert(not has_table_privilege('anon','ambassadors_local_replies.replies','select') and not has_table_privilege('authenticated','ambassadors_local_replies.audit','select'),'reply and audit tables private');
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_customer_reply_intake(text,bigint,text,text,text,text,boolean,boolean,text)','execute'),'intake service only');
select pg_temp.assert(not exists(select 1 from context_before b join public.customers c on c.id=b.id left join ambassadors_local_context.profiles p on p.customer_id=c.id left join public.customer_agents a on a.customer_id=c.id
  where row(c.preferred_styles,c.preferred_colors,c.size,c.budget_cents,c.consented,p.notes,p.message_preference,p.revision,a.brain_revision) is distinct from row(b.preferred_styles,b.preferred_colors,b.size,b.budget_cents,b.consented,b.notes,b.message_preference,b.revision,b.brain_revision)),'intake/review do not change customer context or brain');
rollback;
select 'Customer reply intake and review regression passed';
