-- Synthetic reply turns only; every fixture, lease, policy change and event rolls back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) then raise exception 'Wrong operator reply test database';end if;
  if exists(select 1 from ambassadors_local_replies.responses where status in ('queued','running','needs_attention')) then raise exception 'Run response regression when the live response queue is idle';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create temporary table fixture as select 'operator-reply-test-'||gen_random_uuid()::text customer,'operator-reply-other-'||gen_random_uuid()::text other_customer,repeat('c',64) bot,'899991'::text chat;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) select id,'northline','Synthetic reply test','new','M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,source,message_preference) select id,'northline','Private notes unchanged','operator_demo','transactional' from public.customers where id in(select customer from fixture union all select other_customer from fixture);
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
  select 'northline',id,bot,chat,'shared_demo','active','transactional',1 from fixture cross join lateral(values(customer),(other_customer)) ids(id);
update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=(select bot from fixture) where id;
create temporary table turns(label text primary key,id uuid);
insert into ambassadors_local_replies.replies(org_id,customer_id,bot_digest,chat_hash,message_id,reply_message_id,contact_id,contact_revision,contact_purpose,text,source_kind,source_id,reference_id)
  select 'northline',f.customer,f.bot,encode(digest(f.chat,'sha256'),'hex'),(1000+n)::text,'999',c.id,1,'transactional','Immutable incoming '||n,'recommendation',gen_random_uuid(),null
  from fixture f join ambassadors_local_contacts.contacts c on c.customer_id=f.customer cross join generate_series(1,12) n;
insert into turns select 'turn-'||substr(text,20),id from ambassadors_local_replies.replies where customer_id=(select customer from fixture);
create temporary table accepted_response(id uuid,source_id uuid);
-- Exact command receipt, resolved source, immutable text, independent review and accepted evidence.
do $$ declare f record;v_reply uuid;v_other uuid;v_response jsonb;v_again jsonb;v_claim jsonb;v_owner uuid:=gen_random_uuid();v_id uuid;v_fence bigint;v_source jsonb;begin
  select * into f from fixture;select id into v_reply from turns where label='turn-1';
  perform pg_temp.assert(v_reply is not null,'source fixture bound');
  perform public.ambassadors_local_customer_reply_review('northline','operator_demo',v_reply,'resolved','The request was reviewed before responding.',1,'resolve-'||v_reply::text);
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_get('northline','operator_demo',v_reply)->>'canRespond'='true','resolved incoming reply can receive support');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_get('northline','manager_demo',v_reply)->>'blockedReason'='OPERATOR_REQUIRED','manager read-only');
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','manager_demo',v_reply,2,'Support response.','manager-'||v_reply::text,f.bot);raise exception 'Manager queued response';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Support response.','stale-'||v_reply::text,f.bot);raise exception 'Stale source version queued';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  v_response:=public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,2,E'  Thanks for the support request.\n','enqueue-'||v_reply::text,f.bot);
  v_id:=(v_response->>'id')::uuid;insert into accepted_response values(v_id,v_reply);
  v_again:=public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,2,E'  Thanks for the support request.\n','enqueue-'||v_reply::text,f.bot);
  perform pg_temp.assert(v_response=v_again and v_response->>'text'=E'  Thanks for the support request.\n','exact command replay and whitespace');
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,2,'Changed response.','enqueue-'||v_reply::text,f.bot);raise exception 'Changed command accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,2,'Second response.','another-'||v_reply::text,f.bot);raise exception 'Second key bypassed one response';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin update ambassadors_local_replies.responses set text='Rewritten response' where id=v_id;raise exception 'Response text changed';exception when raise_exception then if sqlerrm<>'IMMUTABLE_OPERATOR_REPLY' then raise;end if;end;
  v_claim:=public.ambassadors_local_customer_reply_response_claim(v_owner,120);v_fence:=(v_claim->>'fence')::bigint;
  perform pg_temp.assert(v_claim->'response'->>'id'=v_id::text and v_claim->>'replyMessageId'='1001','claim derives exact incoming message');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_claim(gen_random_uuid(),120) is null,'second owner cannot claim leased turn');
  begin perform public.ambassadors_local_customer_reply_response_reserve(v_id,gen_random_uuid(),v_fence);raise exception 'Foreign worker reserved';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence)->>'newlyReserved'='true','first send reservation');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence)->>'newlyReserved'='false','no second provider reservation');
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'accepted','8001',null);
  perform pg_temp.assert((select status='running' from ambassadors_local_replies.responses where id=v_id),'settlement does not advance lease');
  -- Accepted provider evidence anchors the next incoming turn even before worker finish.
  v_source:=public.ambassadors_local_customer_reply_intake(f.bot,88001,f.chat,f.chat,'9001','8001',true,true,'Thanks, this answers my question.');
  perform pg_temp.assert(v_source->>'disposition'='accepted','reply to accepted support response is recognized before finish');
  perform pg_temp.assert((select source_kind='operator_reply' and source_id=v_id and reference_id=v_reply::text and customer_id=f.customer from ambassadors_local_replies.replies where id=(v_source->>'replyId')::uuid),'next turn retains exact shared-chat persona');
  v_again:=public.ambassadors_local_customer_reply_response_finish(v_id,v_owner,v_fence);
  perform pg_temp.assert(v_again->>'status'='accepted' and v_again->'acceptedAt'<>'null'::jsonb,'current owner completes accepted turn');
  perform pg_temp.assert((select status='resolved' and version=2 from ambassadors_local_replies.replies where id=v_reply),'sending does not change review lifecycle');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,2,E'  Thanks for the support request.\n','enqueue-'||v_reply::text,f.bot)=v_response,'late command replay returns original queued receipt');
  perform pg_temp.assert(not(v_again ? 'chatId') and not(v_again ? 'messageId') and not(v_again ? 'botDigest'),'public response hides transport identifiers');
end $$;
-- A later review version change is independent; an unreserved expired lease is safe to reclaim.
do $$ declare f record;v_reply uuid;v_id uuid;v_owner uuid:=gen_random_uuid();v_next uuid:=gen_random_uuid();v_claim jsonb;v_fence bigint;begin
  select * into f from fixture;select id into v_reply from turns where label='turn-2';
  v_id:=(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Review can continue independently.','queue-'||v_reply::text,f.bot)->>'id')::uuid;
  v_claim:=public.ambassadors_local_customer_reply_response_claim(v_owner,120);v_fence:=(v_claim->>'fence')::bigint;
  perform public.ambassadors_local_customer_reply_review('northline','operator_demo',v_reply,'reviewed','Reviewed after the support response was queued.',1,'review-'||v_reply::text);
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_guard(v_id,v_owner,v_fence)->'response'->>'status'='running','later review does not invalidate support intent');
  update ambassadors_local_replies.responses set lease_until=clock_timestamp()-interval '1 second' where id=v_id;
  v_claim:=public.ambassadors_local_customer_reply_response_claim(v_next,120);
  perform pg_temp.assert(v_claim->'response'->>'id'=v_id::text and (v_claim->>'fence')::bigint>v_fence,'unreserved expired lease safely reclaimed');
  begin perform public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence);raise exception 'Old fence reserved';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform public.ambassadors_local_customer_reply_response_reserve(v_id,v_next,(v_claim->>'fence')::bigint);
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_next,(v_claim->>'fence')::bigint,'failed',null,'PROVIDER_REJECTED');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_finish(v_id,v_next,(v_claim->>'fence')::bigint)->>'status'='failed','known provider rejection is terminal');
end $$;
-- Reserved crash/unknown blocks replay. Only the original reservation can append late proof.
do $$ declare f record;v_reply uuid;v_id uuid;v_owner uuid:=gen_random_uuid();v_claim jsonb;v_fence bigint;v_source jsonb;begin
  select * into f from fixture;select id into v_reply from turns where label='turn-3';
  v_id:=(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'One response even if the network is uncertain.','queue-'||v_reply::text,f.bot)->>'id')::uuid;
  v_claim:=public.ambassadors_local_customer_reply_response_claim(v_owner,120);v_fence:=(v_claim->>'fence')::bigint;
  perform public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence);
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'unknown',null,'PROVIDER_OUTCOME_UNKNOWN');
  update ambassadors_local_replies.responses set lease_until=clock_timestamp()-interval '1 second' where id=v_id;
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_claim(gen_random_uuid(),120) is null,'reserved expired work never reclaims for send');
  perform pg_temp.assert((select status='needs_attention' from ambassadors_local_replies.responses where id=v_id),'unknown remains visible');
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Bypass uncertain result.','new-key-'||v_reply::text,f.bot);raise exception 'New key bypassed unknown';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_settle(v_id,gen_random_uuid(),v_fence,'accepted','8003',null);raise exception 'Foreign owner supplied proof';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'accepted','8003',null);
  perform pg_temp.assert((select status='needs_attention' and lease_owner is null from ambassadors_local_replies.responses where id=v_id),'late proof does not grant or advance lease');
  v_source:=public.ambassadors_local_customer_reply_intake(f.bot,88003,f.chat,f.chat,'9003','8003',true,true,'I received the reply after all.');
  perform pg_temp.assert(v_source->>'disposition'='accepted','late accepted evidence anchors intake before recovery');
  begin perform public.ambassadors_local_customer_reply_response_finish(v_id,v_owner,v_fence);raise exception 'Expired worker advanced response';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform public.ambassadors_local_customer_reply_response_claim(gen_random_uuid(),120);
  perform pg_temp.assert((select status='accepted' from ambassadors_local_replies.responses where id=v_id),'recovery reconciles exact accepted evidence without send');
end $$;
-- Every current authority dimension is checked at queue time and again before effects.
do $$ declare f record;v_reply uuid;v_id uuid;v_owner uuid;v_claim jsonb;v_fence bigint;v_case integer;v_reason text;begin
  select * into f from fixture;
  for v_case in 4..9 loop
    select id into v_reply from turns where label='turn-'||v_case;v_owner:=gen_random_uuid();
    v_id:=(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Policy rechecks before a provider request.','queue-'||v_reply::text,f.bot)->>'id')::uuid;
    v_claim:=public.ambassadors_local_customer_reply_response_claim(v_owner,120);v_fence:=(v_claim->>'fence')::bigint;
    if v_case=9 then perform public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence);end if;
    if v_case=4 then update public.customers set consented=false where id=f.customer;v_reason:='CONSENT_WITHDRAWN';
    elsif v_case=5 or v_case=9 then update ambassadors_local_context.profiles set message_preference='none' where customer_id=f.customer;v_reason:='MESSAGING_DISABLED';
    elsif v_case=6 then update ambassadors_local_contacts.contacts set revision=revision+1 where customer_id=f.customer;v_reason:='CONTACT_CHANGED';
    elsif v_case=7 then update ambassadors_local_contacts.contacts set purpose='transactional_and_proactive' where customer_id=f.customer;v_reason:='CONTACT_CHANGED';
    else update ambassadors_local_workflow_jobs.config set enabled=false where id;v_reason:='TRANSPORT_DISABLED';end if;
    v_claim:=public.ambassadors_local_customer_reply_response_guard(v_id,v_owner,v_fence);
    perform pg_temp.assert(v_claim->'response'->>'reasonCode'=v_reason and v_claim->'response'->>'status'=case when v_case=9 then 'needs_attention' else 'skipped' end,'policy guard case '||v_case);
    perform pg_temp.assert(public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence)->>'newlyReserved'='false','blocked policy never creates another reservation');
    if v_case=9 then
      perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'failed',null,'MESSAGING_DISABLED');
      perform public.ambassadors_local_customer_reply_response_finish(v_id,v_owner,v_fence);
    else perform pg_temp.assert(not exists(select 1 from ambassadors_local_replies.response_reservations where response_id=v_id),'pre-reservation policy failure has zero send reservation');end if;
    update public.customers set consented=true where id=f.customer;
    update ambassadors_local_context.profiles set message_preference='transactional' where customer_id=f.customer;
    update ambassadors_local_contacts.contacts set revision=1,purpose='transactional' where customer_id=f.customer;
    update ambassadors_local_workflow_jobs.config set enabled=true where id;
  end loop;
  select id into v_reply from turns where label='turn-10';
  update ambassadors_local_contacts.contacts set status='revoked' where customer_id=f.customer;
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Revoked contact cannot be used.','revoked-'||v_reply::text,f.bot);raise exception 'Revoked queue accepted';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  update ambassadors_local_contacts.contacts set status='active' where customer_id=f.customer;
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Wrong bot cannot be used.','wrongbot-'||v_reply::text,repeat('d',64));raise exception 'Wrong bot queue accepted';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,repeat('x',4097),'oversize-'||v_reply::text,f.bot);raise exception 'Oversize response accepted';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
  perform pg_temp.assert(not exists(select 1 from ambassadors_local_replies.responses where reply_id=v_reply),'denied commands do not persist text');
end $$;
-- Investigation is separate from delivery. Acknowledgment first, then late provider proof.
do $$ declare f record;v_reply uuid;v_id uuid;v_owner uuid:=gen_random_uuid();v_claim jsonb;v_fence bigint;v_before jsonb;v_review jsonb;v_get jsonb;v_key text;begin
  select * into f from fixture;select id into v_reply from turns where label='turn-11';v_key:='investigation-'||v_reply;
  v_id:=(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'An uncertain support response for review.','queue-'||v_reply,f.bot)->>'id')::uuid;
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_get('northline','manager_demo',v_reply)#>>'{review,blockedReason}'='NOT_UNCERTAIN','queued response cannot be acknowledged');
  v_claim:=public.ambassadors_local_customer_reply_response_claim(v_owner,120);v_fence:=(v_claim->>'fence')::bigint;
  perform public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence);
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'unknown',null,'PROVIDER_OUTCOME_UNKNOWN');
  perform public.ambassadors_local_customer_reply_response_finish(v_id,v_owner,v_fence);
  v_get:=public.ambassadors_local_customer_reply_response_get('northline','manager_demo',v_reply);
  perform pg_temp.assert(v_get#>>'{review,version}'='0' and v_get#>>'{review,canAcknowledge}'='true' and v_get#>'{review,notes}'='null'::jsonb,'manager sees independent version zero and uncertainty eligibility');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_get('northline','operator_demo',v_reply)#>>'{review,blockedReason}'='MANAGER_REQUIRED','operator cannot acknowledge');
  begin perform public.ambassadors_local_customer_reply_response_review('northline','operator_demo',v_reply,0,'PRIVATE investigated without evidence.',v_key);raise exception 'Operator acknowledged';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_review('northline',f.customer,v_reply,0,'PRIVATE investigated without evidence.',v_key);raise exception 'Customer acknowledged';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_review('other','manager_demo',v_reply,0,'PRIVATE investigated without evidence.',v_key);raise exception 'Foreign workspace acknowledged';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,1,'PRIVATE investigated without evidence.',v_key);raise exception 'Stale version acknowledged';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'short',v_key);raise exception 'Short notes acknowledged';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',gen_random_uuid(),0,'PRIVATE investigated without evidence.',v_key);raise exception 'Missing response acknowledged';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
  -- Review is not messaging authority and remains available after all send permissions are withdrawn.
  update ambassadors_local_workflow_jobs.config set enabled=false where id;
  update ambassadors_local_contacts.contacts set status='revoked' where customer_id=f.customer;
  update public.customers set consented=false where id=f.customer;
  update ambassadors_local_context.profiles set message_preference='none' where customer_id=f.customer;
  select to_jsonb(r) into v_before from ambassadors_local_replies.responses r where id=v_id;
  v_review:=public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'  PRIVATE investigated without provider proof.  ',v_key);
  perform pg_temp.assert(v_review#>>'{review,version}'='1' and v_review#>>'{review,status}'='acknowledged' and v_review#>>'{review,blockedReason}'='ALREADY_ACKNOWLEDGED' and v_review#>>'{review,notes}'='PRIVATE investigated without provider proof.','immutable review has trimmed notes and no send implication');
  perform pg_temp.assert((select to_jsonb(r)=v_before from ambassadors_local_replies.responses r where id=v_id),'acknowledgment changes no response, lease, fence or attempt field');
  perform pg_temp.assert((select status='open' and version=1 from ambassadors_local_replies.replies where id=v_reply),'acknowledgment does not resolve or review the incoming turn');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE investigated without provider proof.',v_key)=v_review,'exact normalized replay');
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE changed investigation notes.',v_key);raise exception 'Changed replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE investigated without provider proof.',v_key||'-new');raise exception 'Second acknowledgment accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin update ambassadors_local_replies.response_reviews set notes='PRIVATE edited notes' where response_id=v_id;raise exception 'Review edited';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin delete from ambassadors_local_replies.response_reviews where response_id=v_id;raise exception 'Review erased';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  -- Original reservation evidence remains valid after review, even while sending is off.
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'accepted','8011',null);
  v_get:=public.ambassadors_local_customer_reply_response_get('northline','manager_demo',v_reply);
  perform pg_temp.assert(v_get#>>'{response,status}'='accepted' and v_get#>'{response,acceptedAt}'<>'null'::jsonb and v_get#>'{response,reasonCode}'='null'::jsonb and v_get#>>'{review,status}'='acknowledged' and v_get#>>'{review,blockedReason}'='OUTCOME_KNOWN','public projection shows late proof with review history before reconciliation');
  perform pg_temp.assert((select ambassadors_local_replies.response_context(r)#>>'{response,status}'='needs_attention' and to_jsonb(r)=v_before from ambassadors_local_replies.responses r where id=v_id),'public reads and settlement leave private worker DTO unchanged');
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE investigated without provider proof.',v_key)=v_review,'saved acknowledgment replay does not rewrite historical snapshot after proof');
  perform pg_temp.assert((select count(*)=1 from ambassadors_local_replies.response_reviews where response_id=v_id) and (select count(*)=1 from ambassadors_local_replies.response_audit where response_id=v_id and action='investigation_acknowledged'),'one immutable review and audit');
  update ambassadors_local_workflow_jobs.config set enabled=true where id;
  update ambassadors_local_contacts.contacts set status='active' where customer_id=f.customer;
  update public.customers set consented=true where id=f.customer;
  update ambassadors_local_context.profiles set message_preference='transactional' where customer_id=f.customer;
  begin perform public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Attempt a second response after review.','after-review-'||v_reply,f.bot);raise exception 'Review allowed resend';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  perform public.ambassadors_local_customer_reply_response_claim(gen_random_uuid(),120);
  perform pg_temp.assert((select status='accepted' from ambassadors_local_replies.responses where id=v_id),'normal recovery reconciles late proof without another send');
end $$;
-- The other settlement ordering: known failure first must reject review before job finish.
do $$ declare f record;v_reply uuid;v_id uuid;v_owner uuid:=gen_random_uuid();v_claim jsonb;v_fence bigint;v_get jsonb;begin
  select * into f from fixture;select id into v_reply from turns where label='turn-12';
  v_id:=(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'Known failed response remains a delivery fact.','queue-'||v_reply,f.bot)->>'id')::uuid;
  v_claim:=public.ambassadors_local_customer_reply_response_claim(v_owner,120);v_fence:=(v_claim->>'fence')::bigint;
  perform public.ambassadors_local_customer_reply_response_reserve(v_id,v_owner,v_fence);
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'unknown',null,'PROVIDER_OUTCOME_UNKNOWN');
  perform public.ambassadors_local_customer_reply_response_finish(v_id,v_owner,v_fence);
  perform public.ambassadors_local_customer_reply_response_settle(v_id,v_owner,v_fence,'failed',null,'PROVIDER_REJECTED');
  v_get:=public.ambassadors_local_customer_reply_response_get('northline','manager_demo',v_reply);
  perform pg_temp.assert(v_get#>>'{response,status}'='failed' and v_get#>>'{response,reasonCode}'='PROVIDER_REJECTED' and v_get#>>'{review,blockedReason}'='OUTCOME_KNOWN','known failure projected immediately');
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE stale investigation attempt.','review-known-'||v_reply);raise exception 'Known failure acknowledged';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  select source_id into v_reply from accepted_response;
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE stale accepted investigation.','review-accepted-'||v_reply);raise exception 'Known acceptance acknowledged';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  select id into v_reply from turns where label='turn-10';
  v_id:=(public.ambassadors_local_customer_reply_response_enqueue('northline','operator_demo',v_reply,1,'No original reservation exists.','queue-'||v_reply,f.bot)->>'id')::uuid;
  update ambassadors_local_replies.responses set status='needs_attention' where id=v_id;
  perform pg_temp.assert(public.ambassadors_local_customer_reply_response_get('northline','manager_demo',v_reply)#>>'{review,blockedReason}'='NOT_UNCERTAIN','unreserved state is not an uncertain send');
  begin perform public.ambassadors_local_customer_reply_response_review('northline','manager_demo',v_reply,0,'PRIVATE unreserved investigation attempt.','review-unreserved-'||v_reply);raise exception 'Unreserved response acknowledged';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
end $$;
select pg_temp.assert(not exists(select 1 from public.agent_events where event_type='operator_reply_investigation_acknowledged' and redacted_data->>'customerId'=(select customer from fixture) and (redacted_data ? 'notes' or summary like '%PRIVATE%' or redacted_data::text like '%PRIVATE%')),'investigation events contain no private notes');
select pg_temp.assert(not has_table_privilege('authenticated','ambassadors_local_replies.response_reviews','select') and not has_table_privilege('anon','ambassadors_local_replies.response_review_commands','select') and not has_function_privilege('authenticated','public.ambassadors_local_customer_reply_response_review(text,text,uuid,integer,text,text)','execute'),'investigation data and RPC service-only');
select pg_temp.assert((select count(*)=2 from pg_constraint where conrelid in ('ambassadors_local_replies.response_reviews'::regclass,'ambassadors_local_replies.response_review_commands'::regclass) and confrelid='ambassadors_local_replies.responses'::regclass and contype='f' and confdeltype='c'),'investigation notes and command snapshots follow response on reset');
select pg_temp.assert(not exists(select 1 from public.orders where customer_id in(select customer from fixture union all select other_customer from fixture)),'no commerce');
select pg_temp.assert(not exists(select 1 from public.agent_tasks where customer_id in(select customer from fixture union all select other_customer from fixture)),'no model tasks');
select pg_temp.assert((select notes='Private notes unchanged' and message_preference='transactional' from ambassadors_local_context.profiles where customer_id=(select customer from fixture)),'support responses do not alter context');
select pg_temp.assert(not exists(select 1 from public.agent_events where event_type like 'operator_reply_%' and redacted_data->>'customerId'=(select customer from fixture) and (redacted_data ? 'text' or summary like '%Thanks for the support request%')),'public events omit human text');
select pg_temp.assert(not has_table_privilege('authenticated','ambassadors_local_replies.responses','select') and not has_function_privilege('anon','public.ambassadors_local_customer_reply_response_claim(uuid,integer)','execute'),'outbox and worker RPC private');
select pg_temp.assert(exists(select 1 from pg_constraint where conrelid='ambassadors_local_replies.response_commands'::regclass and confrelid='ambassadors_local_replies.responses'::regclass and contype='f'),'raw command replay follows source on reset');
rollback;
select 'Operator reply lifecycle regression passed';
