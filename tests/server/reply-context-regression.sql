-- All synthetic evidence, edits and audit rows roll back. No provider calls.
begin;
do $$ begin
 if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false) or inet_server_port() is distinct from 54329 then raise exception 'Wrong reply-context regression database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
create function pg_temp.denied(statement text,expected text) returns void language plpgsql as $$ begin
 execute statement;raise exception 'Expected denial: %',expected;
 exception when raise_exception then if sqlerrm<>expected then raise;end if;
end $$;
create temporary table fixture as select 'reply-context-'||gen_random_uuid()::text customer,'reply-context-new-'||gen_random_uuid()::text other_customer,repeat('e',64) bot,'891234567'::text chat;
insert into public.customers(id,org_id,name,segment,preferred_styles,preferred_colors,size,budget_cents,consented)
 select id,'northline','Private context fixture','new',array['formal'],array['navy'],'M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into ambassadors_local_context.profiles(customer_id,org_id,notes,source,message_preference)
 select customer,'northline',repeat('L',3001),'operator_demo','none' from fixture;
select public.ambassadors_resolve_customer_agent('northline',customer) from fixture;
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
 select 'northline',id,bot,chat,'shared_demo','active','transactional',1 from fixture cross join lateral(values(customer),(other_customer)) ids(id);
create temporary table turns(label integer primary key,id uuid);
with inserted as(
 insert into ambassadors_local_replies.replies(org_id,customer_id,bot_digest,chat_hash,message_id,reply_message_id,contact_id,contact_revision,contact_purpose,text,source_kind,source_id)
 select 'northline',case when n=10 then f.other_customer else f.customer end,f.bot,encode(digest(f.chat,'sha256'),'hex'),(771000+n)::text,'771000',c.id,1,'transactional','PRIVATE immutable reply '||n,'recommendation',gen_random_uuid()
 from fixture f cross join generate_series(1,10) n join ambassadors_local_contacts.contacts c on c.customer_id=case when n=10 then f.other_customer else f.customer end
 returning id,message_id)
 insert into turns select message_id::integer-771000,id from inserted;
create temporary table saved(label text primary key,value jsonb);
insert into saved select 'brain',to_jsonb(brain_revision) from public.customer_agents where customer_id=(select customer from fixture);
insert into saved select 'replies',jsonb_agg(to_jsonb(r) order by r.id) from ambassadors_local_replies.replies r where r.id in(select id from turns);
insert into saved values('effects',jsonb_build_object('orders',(select count(*) from public.orders),'jobs',(select count(*) from ambassadors_local_workflow_jobs.jobs),
 'reasoning',(select count(*) from ambassadors_local_reasoning.receipts),'telegram',(select count(*) from ambassadors_local_telegram.receipts),'responses',(select count(*) from ambassadors_local_replies.responses)));
do $$ declare f record;r uuid;s uuid;v jsonb;again jsonb;old_brain bigint;bad jsonb;begin
 select * into f from fixture;select id into r from turns where label=1;select id into s from turns where label=2;
 old_brain:=(select (value#>>'{}')::bigint from saved where label='brain');
 v:=public.ambassadors_local_reply_context_get('northline','operator_demo',r);
 perform pg_temp.assert(v->>'canApply'='true' and length(v->'current'->>'notes')=3001,'message opt-out and oversized legacy notes do not prevent explicit context editing');
 perform pg_temp.assert(public.ambassadors_local_reply_context_get('northline','manager_demo',r)->>'blockedReason'='OPERATOR_REQUIRED','manager read only');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''manager_demo'',%L,1,1,''{"size":"L"}'',''manager-apply'',true)',r),'UNAUTHORIZED');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_get(''northline'',%L,%L)',f.customer,r),'UNAUTHORIZED');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_get(''other'',''operator_demo'',%L)',r),'UNAUTHORIZED');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,1,''{"size":"L"}'',''disabled-apply'',false)',r),'NOT_CONFIGURED');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,2,1,''{"size":"L"}'',''stale-reply'',true)',r),'CONFLICT');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,0,''{"size":"L"}'',''stale-profile'',true)',r),'CONFLICT');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,1,''{"size":"M"}'',''no-op-command'',true)',r),'INVALID_INPUT');
 foreach bad in array array['{}'::jsonb,'{"customerId":"other"}','{"consented":true}','{"messagePreference":"proactive"}','{"name":"Changed"}',
  '{"budgetCents":-1}','{"budgetCents":1000001}','{"budgetCents":1.5}','{"size":""}','{"preferredStyles":[1]}','{"preferredColors":[""]}',jsonb_build_object('notes',repeat('X',2001))] loop
  perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,1,%L::jsonb,''invalid-command'',true)',r,bad),'INVALID_INPUT');
 end loop;
 perform pg_temp.assert(not exists(select 1 from ambassadors_local_reply_context.receipts where customer_id=f.customer),'denials create no receipts');
 v:=public.ambassadors_local_reply_context_apply('northline','operator_demo',r,1,1,'{"budgetCents":9000,"size":" M "}','apply-first',true);
 insert into saved values('first',v);
 perform pg_temp.assert(v->'appliedFields'='["budgetCents"]' and v->'previousValues'='{"budgetCents":10000}' and v->'patch'='{"budgetCents":9000}','receipt contains only effectively changed fields');
 perform pg_temp.assert(v->>'previousContextRevision'='1' and v->>'contextRevision'='2' and v->>'replyVersion'='1','receipt binds both revisions');
 perform pg_temp.assert((select budget_cents=9000 and name='Private context fixture' and consented and preferred_styles=array['formal'] and preferred_colors=array['navy'] from public.customers where id=f.customer),'omitted customer authority and preferences preserved');
 perform pg_temp.assert((select notes=repeat('L',3001) and message_preference='none' and revision=2 from ambassadors_local_context.profiles where customer_id=f.customer),'omitted oversized notes and opt-out preserved');
 perform pg_temp.assert((select brain_revision=old_brain+1 from public.customer_agents where customer_id=f.customer),'one effective brain increment');
 again:=public.ambassadors_local_reply_context_apply('northline','operator_demo',r,1,1,'{"size":"M","budgetCents":9000}','apply-first',true);
 perform pg_temp.assert(again=v,'normalized exact replay returns identical immutable receipt');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,1,''{"budgetCents":9000}'',''apply-first'',true)',r),'CONFLICT');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,2,''{"budgetCents":8000}'',''second-key'',true)',r),'CONFLICT');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,1,''{"size":"M","budgetCents":9000}'',''apply-first'',true)',s),'CONFLICT');
 -- An unknown HTTP result can be recovered after the feature/contact/consent changes.
 update public.customers set consented=false where id=f.customer;
 update ambassadors_local_contacts.contacts set status='revoked',revision=2 where customer_id=f.customer;
 again:=public.ambassadors_local_reply_context_apply('northline','operator_demo',r,1,1,'{"size":"M","budgetCents":9000}','apply-first',false);
 perform pg_temp.assert(again=v,'saved receipt precedes current feature and contact checks');
 perform pg_temp.assert(public.ambassadors_local_reply_context_get('northline','operator_demo',s)->>'blockedReason'='CONSENT_WITHDRAWN','fresh consent withdrawal is visible');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,2,''{"size":"L"}'',''withdrawn-apply'',true)',s),'CONSENT_REQUIRED');
 update public.customers set consented=true where id=f.customer;
 perform pg_temp.assert(public.ambassadors_local_reply_context_get('northline','operator_demo',s)->>'blockedReason'='CONTACT_CHANGED','revoked contact is visible');
 perform pg_temp.denied(format('select public.ambassadors_local_reply_context_apply(''northline'',''operator_demo'',%L,1,2,''{"size":"L"}'',''revoked-apply'',true)',s),'CONSENT_REQUIRED');
 update ambassadors_local_contacts.contacts set status='active',revision=1 where customer_id=f.customer;
 -- Later edits remain current; replay still returns its historical before/after.
 update ambassadors_local_context.profiles set notes='Later manual correction',revision=revision+1 where customer_id=f.customer;
 update public.customers set budget_cents=8000 where id=f.customer;
 again:=public.ambassadors_local_reply_context_get('northline','operator_demo',r);
 perform pg_temp.assert(again->'receipt'=v and again->'current'->>'budgetCents'='8000' and again->>'blockedReason'='ALREADY_APPLIED','GET separates history from later current values');
 perform pg_temp.assert(public.ambassadors_local_reply_context_apply('northline','operator_demo',r,1,1,'{"size":"M","budgetCents":9000}','apply-first',true)=v,'later current edits do not alter command replay');
end $$;
-- No reply review or provider/commerce effects from context edits.
select pg_temp.assert((select jsonb_agg(to_jsonb(r) order by r.id) from ambassadors_local_replies.replies r where r.id in(select id from turns))=(select value from saved where label='replies'),'reply evidence and review state unchanged');
select pg_temp.assert(jsonb_build_object('orders',(select count(*) from public.orders),'jobs',(select count(*) from ambassadors_local_workflow_jobs.jobs),
 'reasoning',(select count(*) from ambassadors_local_reasoning.receipts),'telegram',(select count(*) from ambassadors_local_telegram.receipts),'responses',(select count(*) from ambassadors_local_replies.responses))=(select value from saved where label='effects'),'zero purchase, model, job or outbound effects');
do $$ declare f record;r uuid;v jsonb;begin
 select * into f from fixture;select id into r from turns where label=2;
 perform public.ambassadors_local_customer_reply_review('northline','operator_demo',r,'resolved','The immutable evidence remains usable after review.',1,'resolve-context-reply');
 v:=public.ambassadors_local_reply_context_apply('northline','operator_demo',r,2,3,'{"preferredStyles":[" Urban "],"preferredColors":[" Olive "],"size":" L ","notes":" Explicit observation "}','apply-second',true);
 perform pg_temp.assert(v->'patch'='{"preferredStyles":["urban"],"preferredColors":["olive"],"size":"L","notes":"Explicit observation"}','all permitted field normalization');
 perform pg_temp.assert((select status='resolved' and version=2 from ambassadors_local_replies.replies where id=r),'apply preserves terminal review state');
 select id into r from turns where label=10;
 v:=public.ambassadors_local_reply_context_apply('northline','operator_demo',r,1,0,'{"notes":"First explicit observation"}','apply-no-profile',true);
 perform pg_temp.assert(v->>'contextRevision'='1' and v->'previousValues'='{"notes":""}' and not exists(select 1 from public.customer_agents where customer_id=f.other_customer),'first profile created without agent or permission bootstrap');
 perform pg_temp.assert(not exists(select 1 from public.agent_events where event_type='reply_context_applied' and redacted_data->>'customerId' in(f.customer,f.other_customer)
  and (redacted_data::text like '%Explicit observation%' or redacted_data::text like '%PRIVATE%' or redacted_data::text like '%urban%')),'public events contain no reply or patch values');
end $$;
-- Receipts cannot be changed directly or via an unrelated nested trigger.
create temporary table unrelated_delete(reply_id uuid);
create function pg_temp.try_receipt_delete() returns trigger language plpgsql as $$ begin delete from ambassadors_local_reply_context.receipts where reply_id=new.reply_id;return new;end $$;
create trigger unrelated_nested_delete after insert on unrelated_delete for each row execute function pg_temp.try_receipt_delete();
do $$ declare r uuid;begin
 select id into r from turns where label=1;
 perform pg_temp.denied(format('update ambassadors_local_reply_context.receipts set patch=''{}'' where reply_id=%L',r),'CONFLICT');
 perform pg_temp.denied(format('delete from ambassadors_local_reply_context.receipts where reply_id=%L',r),'CONFLICT');
 perform pg_temp.denied(format('insert into unrelated_delete values(%L)',r),'CONFLICT');
 delete from ambassadors_local_replies.replies where id=r;
 perform pg_temp.assert(not exists(select 1 from ambassadors_local_reply_context.receipts where reply_id=r),'actual source deletion cascades private receipt');
end $$;
select pg_temp.assert(not has_table_privilege('anon','ambassadors_local_reply_context.receipts','select') and not has_table_privilege('authenticated','ambassadors_local_reply_context.receipts','select'),'private snapshots are not API-readable');
select pg_temp.assert(not has_function_privilege('authenticated','public.ambassadors_local_reply_context_apply(text,text,uuid,integer,integer,jsonb,text,boolean)','execute'),'apply is service-only');
-- Transactional reset proof only; all live rows are restored by the final rollback.
truncate public.customers cascade;
select pg_temp.assert(not exists(select 1 from ambassadors_local_reply_context.receipts),'canonical reset cascades provenance receipts');
rollback;
select 'Reply context regression passed';
