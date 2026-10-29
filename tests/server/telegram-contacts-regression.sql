begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong contact test database'; end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label; end if; end $$;
create function pg_temp.reject(q text,expected text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then if sqlerrm=expected then return; end if; raise; end;
  raise exception 'Expected rejection %',expected;
end $$;
-- Fixture contacts are isolated and all changes roll back; never use real token/destination values.
delete from ambassadors_local_contacts.contacts where customer_id in ('maya','jordan','priya');
delete from ambassadors_local_contacts.challenges where customer_id in ('maya','jordan','priya');
select public.ambassadors_local_telegram_contact_seed_demo('northline',repeat('a',64),'100001');
select pg_temp.assert((select count(*)=3 from ambassadors_local_contacts.contacts where bot_digest=repeat('a',64) and mode='shared_demo' and revision=1),'explicit seed only three demo customers');
create temporary table link_ids(label text primary key,id uuid);
insert into link_ids select 'maya-one',(public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('b',64),repeat('1',64),'transactional_and_proactive',1,'contacts-test-issue-one')->>'id')::uuid;
select pg_temp.assert((public.ambassadors_local_telegram_contact_workspace('northline','maya',repeat('b',64))->'pendingLink'->>'state')='waiting_for_telegram','origin browser sees pending');
select pg_temp.assert(not(public.ambassadors_local_telegram_contact_workspace('northline','maya',repeat('c',64)) ? 'pendingLink'),'other browser cannot inspect pending metadata');
select pg_temp.assert((public.ambassadors_local_telegram_contact_workspace('northline','maya',repeat('b',64))->'contact'->>'mode')='shared_demo','issue preserves active contact');
do $$ declare detail text;begin
  begin perform public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('b',64),repeat('2',64),'transactional_and_proactive',1,'contacts-test-issue-one');
  exception when others then
    if sqlerrm<>'CONFLICT' then raise; end if;
    get stacked diagnostics detail=pg_exception_detail;
    perform pg_temp.assert(detail::jsonb->>'reason'='CREDENTIAL_ALREADY_ISSUED' and not(detail::jsonb ? 'deepLink'),'same key never returns deep link twice'); return;
  end; raise exception 'Replay unexpectedly issued credential';
end $$;
select pg_temp.reject($q$select public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('c',64),repeat('2',64),'transactional_and_proactive',1,'contacts-test-issue-one')$q$,'CONFLICT');
select pg_temp.reject($q$select public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('b',64),repeat('2',64),'transactional',1,'contacts-test-issue-one')$q$,'CONFLICT');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('1',64),'12345','12345',false)->>'verified')='false','group proof refused');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('1',64),'12345','99999',true)->>'verified')='false','sender mismatch refused');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('1',64),'12345',null,true)->>'verified')='false','missing sender refused');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('c',64),repeat('1',64),'12345','12345',true)->>'verified')='false','wrong bot refused');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('1',64),'12345','12345',true)->>'verified')='true','matching private proof verified');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('1',64),'54321','54321',true)->>'verified')='false','first private proof cannot be replaced');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('1',64),'12345','12345',true)->>'verified')='true','same proof replay harmless');
select pg_temp.assert((public.ambassadors_local_telegram_contact_workspace('northline','maya',repeat('b',64))->'contact'->>'mode')='shared_demo','proof alone never activates');
do $$ declare link uuid:=(select id from link_ids where label='maya-one');result jsonb;again jsonb;contact uuid;begin
  perform pg_temp.reject(format('select public.ambassadors_local_telegram_link_confirm(''northline'',''maya'',%L,repeat(''c'',64),1,''contacts-confirm-wrong-browser'')',link),'NOT_FOUND');
  perform pg_temp.reject(format('select public.ambassadors_local_telegram_link_confirm(''northline'',''maya'',%L,repeat(''b'',64),2,''contacts-confirm-stale'')',link),'CONFLICT');
  result:=public.ambassadors_local_telegram_link_confirm('northline','maya',link,repeat('b',64),1,'contacts-confirm-first');
  again:=public.ambassadors_local_telegram_link_confirm('northline','maya',link,repeat('b',64),1,'contacts-confirm-first');
  perform pg_temp.assert(result=again and result->'contact'->>'revision'='2' and result->'contact'->>'mode'='customer_linked','confirm CAS and replay');
  perform pg_temp.assert(not(result::text like '%12345%') and not(result::text like '%chatId%') and result->'contact'->>'recipientLabel'='Your connected private Telegram chat','browser DTO destination redacted');
  contact:=(result->'contact'->>'id')::uuid;
  result:=public.ambassadors_local_telegram_contact_change('northline','maya',contact,'purpose','transactional',2,'contacts-purpose-one',repeat('b',64));
  perform pg_temp.assert(result->'contact'->>'revision'='3','purpose increments revision');
  perform pg_temp.assert(public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'proactive') is null,'transactional purpose rejects proactive');
  perform pg_temp.assert(public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'transactional',contact,2) is null,'old revision cannot resolve');
  perform pg_temp.assert(public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'transactional',contact,3) is not null,'current transactional resolves');
  result:=public.ambassadors_local_telegram_contact_change('northline','maya',contact,'revoke',null,3,'contacts-revoke-one',repeat('b',64));
  perform pg_temp.assert(result->'contact'->>'revision'='4' and result->'contact'->>'status'='revoked','revoke increments revision');
  perform public.ambassadors_local_telegram_contact_seed_demo('northline',repeat('a',64),'100001');
  perform pg_temp.assert(public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'transactional') is null,'revocation never restores shared demo fallback');
end $$;
-- Superseded and expired links cannot activate or replace a current connection.
insert into link_ids select 'superseded',(public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('b',64),repeat('3',64),'transactional_and_proactive',4,'contacts-superseded')->>'id')::uuid;
insert into link_ids select 'expired',(public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('b',64),repeat('4',64),'transactional_and_proactive',4,'contacts-expired')->>'id')::uuid;
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('3',64),'12345','12345',true)->>'verified')='false','superseded proof refused');
update ambassadors_local_contacts.challenges set expires_at=clock_timestamp()-interval '1 second' where id=(select id from link_ids where label='expired');
select pg_temp.assert((public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('4',64),'12345','12345',true)->>'verified')='false','expired proof refused');
insert into link_ids select 'relink',(public.ambassadors_local_telegram_link_issue('northline','maya',repeat('a',64),repeat('b',64),repeat('5',64),'transactional_and_proactive',4,'contacts-relink')->>'id')::uuid;
select public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('5',64),'12345','12345',true);
select public.ambassadors_local_telegram_link_confirm('northline','maya',(select id from link_ids where label='relink'),repeat('b',64),4,'contacts-relink-confirm');
select pg_temp.assert((public.ambassadors_local_telegram_contact_workspace('northline','maya',repeat('b',64))->'contact'->>'revision')='5','revision stays monotonic across revoke and relink');
insert into link_ids select 'jordan',(public.ambassadors_local_telegram_link_issue('northline','jordan',repeat('a',64),repeat('c',64),repeat('6',64),'transactional_and_proactive',1,'contacts-jordan')->>'id')::uuid;
select public.ambassadors_local_telegram_link_proof(repeat('a',64),repeat('6',64),'12345','12345',true);
do $$ begin perform pg_temp.reject(format('select public.ambassadors_local_telegram_link_confirm(''northline'',''jordan'',%L,repeat(''c'',64),1,''contacts-jordan-confirm'')',(select id from link_ids where label='jordan')),'CONFLICT'); end $$;
-- Profile/contact preference intersection and service-only table/function grants.
insert into ambassadors_local_context.profiles(customer_id,org_id,source,message_preference) values('maya','northline','contacts-regression','none') on conflict(customer_id) do update set message_preference='none';
select pg_temp.assert(public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'transactional') is null,'none preference denies even active contact');
update ambassadors_local_context.profiles set message_preference='proactive' where customer_id='maya';
update public.customers set consented=false where id='maya';
select pg_temp.assert(public.ambassadors_local_telegram_contact_resolve('northline','maya',repeat('a',64),'transactional') is null,'base consent withdraw denies active contact');
select pg_temp.assert(not has_table_privilege('anon','ambassadors_local_contacts.contacts','select') and not has_table_privilege('authenticated','ambassadors_local_contacts.challenges','select'),'no browser table access');
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_telegram_link_proof(text,text,text,text,boolean)','execute'),'proof RPC service only');
rollback;
select 'Telegram contact SQL regression passed';
