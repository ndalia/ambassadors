-- Canonical simulated purchases and contact fencing. Everything rolls back; no provider calls.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong workflow contact test database'; end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin
  if ok is distinct from true then raise exception 'Assertion failed: %',label; end if;
end $$;
create function pg_temp.purchase() returns uuid language plpgsql as $$
declare k text:='workflow-contact-'||gen_random_uuid();consent jsonb;result jsonb;price integer;
begin
  select price_cents into price from public.products where org_id='northline' and id='tee-black-01';
  consent:=public.ambassadors_consent('northline','maya',jsonb_build_object('customerId','maya','productId','tee-black-01','maxPriceCents',price,'idempotencyKey',k||'-consent'));
  result:=public.ambassadors_order('northline','maya',jsonb_build_object('customerId','maya','productId','tee-black-01','qty',1,'authorizationToken',consent->>'authorizationToken','idempotencyKey',k),false);
  perform pg_temp.assert(result->'receipt'->>'status'='completed','canonical order produces completed receipt');
  return (result->'receipt'->>'id')::uuid;
end $$;
update ambassadors_local_workflow_jobs.config set enabled=false;
update public.inventory set qty=greatest(qty,100) where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';
update public.customers set consented=true where org_id='northline' and id='maya';
insert into ambassadors_local_context.profiles(customer_id,org_id,source,message_preference) values('maya','northline','workflow-contact-regression','proactive')
  on conflict(customer_id) do update set message_preference='proactive';
update ambassadors_local_workflows.rules set enabled=true;
-- Use a synthetic contact only, restoring any existing contact at rollback.
insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,mode,status,purpose,revision)
  values('northline','maya',repeat('a',64),'100001','shared_demo','active','transactional',1)
  on conflict(org_id,customer_id) do update set bot_digest=excluded.bot_digest,chat_id=excluded.chat_id,mode='shared_demo',status='active',purpose='transactional',revision=contacts.revision+1;
do $$ declare c ambassadors_local_contacts.contacts%rowtype;receipt uuid:=pg_temp.purchase();r jsonb;again jsonb;begin
  select * into c from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
  r:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  perform pg_temp.assert(r->>'status'='sending' and r->>'contactId'=c.id::text and r->>'contactPurpose'='transactional','transactional confirmation snapshots contact');
  perform pg_temp.assert(public.ambassadors_local_workflow_authorize('northline','maya',(r->>'id')::uuid),'current transactional confirmation authorized');
  again:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  perform pg_temp.assert(again->>'id'=r->>'id' and again->>'newlyReserved'='false','reservation replay cannot send twice');
  r:=public.ambassadors_local_workflow_reserve('northline','maya','personalized_followup',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  perform pg_temp.assert(r->>'status'='skipped','transactional contact cannot authorize proactive followup');
  begin
    perform public.ambassadors_local_workflow_reserve('northline','jordan','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
    raise exception 'Cross-customer receipt accepted';
  exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise; end if; end;
end $$;
update ambassadors_local_contacts.contacts set purpose='transactional_and_proactive',revision=revision+1 where org_id='northline' and customer_id='maya';
do $$ declare c ambassadors_local_contacts.contacts%rowtype;receipt uuid:=pg_temp.purchase();r jsonb;begin
  select * into c from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
  r:=public.ambassadors_local_workflow_reserve('northline','maya','personalized_followup',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  perform pg_temp.assert(r->>'status'='sending' and public.ambassadors_local_workflow_authorize('northline','maya',(r->>'id')::uuid),'proactive contact permits followup');
  update ambassadors_local_contacts.contacts set status='revoked',revision=revision+1 where id=c.id;
  perform pg_temp.assert(not public.ambassadors_local_workflow_authorize('northline','maya',(r->>'id')::uuid),'revocation fences queued effect');
  perform pg_temp.assert((select status='skipped' from ambassadors_local_workflows.deliveries where id=(r->>'id')::uuid),'revoked work has visible skipped outcome');
  update ambassadors_local_contacts.contacts set status='active',revision=revision+1,chat_id='100002' where id=c.id;
  perform pg_temp.assert(not public.ambassadors_local_workflow_authorize('northline','maya',(r->>'id')::uuid),'relink never revives old work');
  receipt:=pg_temp.purchase();
  r:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  perform pg_temp.assert(r->>'status'='skipped','stale contact revision is not retargeted');
end $$;
do $$ declare c ambassadors_local_contacts.contacts%rowtype;receipt uuid; r jsonb;again jsonb;begin
  select * into c from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
  receipt:=pg_temp.purchase();
  r:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  perform public.ambassadors_local_workflow_settle('northline','maya',(r->>'id')::uuid,'accepted',null,'synthetic-message',null);
  update ambassadors_local_contacts.contacts set revision=revision+1,chat_id='100003' where id=c.id;
  again:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,null,null,null,null);
  perform pg_temp.assert(again->>'status'='accepted' and again->>'contactRevision'=c.revision::text,'accepted historical receipt preserves original evidence');
  receipt:=pg_temp.purchase();
  r:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,null,null,null,null);
  perform pg_temp.assert(r->>'status'='skipped','unbound reservation never falls back to shared chat');
  select * into c from ambassadors_local_contacts.contacts where id=c.id;
  receipt:=pg_temp.purchase();
  r:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  update ambassadors_local_contacts.contacts set purpose='transactional',revision=revision+1 where id=c.id;
  perform pg_temp.assert(not public.ambassadors_local_workflow_authorize('northline','maya',(r->>'id')::uuid),'purpose revision invalidates pending confirmation even when new purpose remains eligible');
end $$;
do $$ declare c ambassadors_local_contacts.contacts%rowtype;receipt uuid; r jsonb;begin
  select * into c from ambassadors_local_contacts.contacts where org_id='northline' and customer_id='maya';
  receipt:=pg_temp.purchase();
  r:=public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',receipt,encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,c.purpose);
  update ambassadors_local_context.profiles set message_preference='none' where org_id='northline' and customer_id='maya';
  perform pg_temp.assert(not public.ambassadors_local_workflow_authorize('northline','maya',(r->>'id')::uuid),'message preference intersects contact purpose');
  begin
    perform public.ambassadors_local_workflow_reserve('northline','maya','purchase_confirmation',pg_temp.purchase(),encode(digest(c.chat_id,'sha256'),'hex'),c.id,c.revision,'proactive');
    raise exception 'Intent accepted as contact purpose';
  exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise; end if; end;
end $$;
select pg_temp.assert(to_regprocedure('public.ambassadors_local_workflow_reserve(text,text,text,uuid,text)') is null,'old unbound overload removed');
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_workflow_reserve(text,text,text,uuid,text,uuid,integer,text)','execute'),'reserve service only');
rollback;
select 'Telegram workflow contact regression passed';
