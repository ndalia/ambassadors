begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong recovery notification test database'; end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label; end if; end $$;
create function pg_temp.reject(q text,expected text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then if sqlerrm=expected then return; end if; raise; end;
  raise exception 'Expected rejection %',expected;
end $$;

-- All rows and fixture mutations below roll back.
delete from ambassadors_local_contacts.contacts where customer_id='maya';
insert into ambassadors_local_contacts.contacts(id,org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
  values('33333333-3333-4333-8333-333333333333','northline','maya',repeat('a',64),'987654321','987654321','shared_demo','active','transactional_and_proactive',1,clock_timestamp());
insert into ambassadors_local_context.profiles(customer_id,org_id,source,message_preference)
  values('maya','northline','recovery-notification-regression','proactive')
  on conflict(customer_id) do update set message_preference='proactive';
update ambassadors_local_workflow_jobs.config set enabled=false,bot_digest=repeat('a',64) where id=true;

do $$
declare
  v_run uuid:=gen_random_uuid(); v_order uuid:=gen_random_uuid(); v_receipt uuid:=gen_random_uuid();
  v_case uuid; v_offer uuid; v_job uuid; v_delivery uuid; v_version integer; v_version3 integer; v_case_version integer;
  v_owner uuid:='dddddddd-dddd-4ddd-8ddd-dddddddddddd'; v_claim jsonb; v_guard jsonb; v_reserved jsonb; v_settled jsonb;
  v_hash text:=encode(public.digest('987654321','sha256'),'hex'); v_offer2 uuid; v_offer3 uuid; v_offer4 uuid;
  v_job2 uuid; v_job3 uuid; v_job4 uuid; v_owner2 uuid:='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'; v_owner3 uuid:='ffffffff-ffff-4fff-8fff-ffffffffffff'; v_owner4 uuid:='99999999-9999-4999-8999-999999999999'; v_owner5 uuid:='88888888-8888-4888-8888-888888888888';
  v_case_result jsonb; v_offer_result jsonb;
begin
  insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(v_run,'northline','maya','Recovery notification regression','customer','completed');
  insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,fulfillment_location,status,idempotency_key)
    values(v_order,'northline','maya','trench-cream-01',v_run,1,12800,12800,'ONLINE','simulated_completed','recovery-notification-order');
  insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto)
    values(v_receipt,'northline',v_run,v_order,'simulated_order',jsonb_build_object('id',v_receipt,'runId',v_run,'productId','trench-cream-01','totalCents',12800));
  update ambassadors_local_workflow_jobs.config set enabled=true where id=true;
  v_case_result:=public.ambassadors_local_recovery_case_report('northline','operator_demo',v_order,'A local operator recorded the shipment delay.','recovery-regression-report');
  v_case:=(v_case_result->>'id')::uuid;
  v_case_result:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',v_case,'cardigan-cream-01',1,'recovery-regression-propose-1');
  v_offer:=(v_case_result->'offer'->>'id')::uuid;
  perform pg_temp.assert((v_case_result->'offer'->>'status')='proposed','proposal persisted');
  v_offer_result:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer,'approve',1,'Manager approved the customer-safe offer.','recovery-regression-approve-1');
  v_offer:=(v_offer_result->'offer'->>'id')::uuid; v_version:=(v_offer_result->'offer'->>'version')::integer;
  select notification_job_id into v_job from ambassadors_local_recovery.offers where id=v_offer;
  perform pg_temp.assert(v_job is not null and v_version=2,'approval atomically enqueued notification job');
  perform pg_temp.assert((select workflow_id='shipment_recovery_offer' and source_offer_id=v_offer and source_offer_version=v_version and contact_id is not null
    from ambassadors_local_workflow_jobs.jobs where id=v_job),'job carries offer and proactive contact snapshot');

  v_claim:=public.ambassadors_local_workflow_jobs_claim(v_owner,120);
  perform pg_temp.assert((v_claim->'job'->>'id')=v_job::text,'recovery job claimed');
  v_guard:=public.ambassadors_local_workflow_job_guard(v_job,v_owner,(v_claim->>'fence')::bigint,'delivery');
  update public.products set price_cents=12900 where id='cardigan-cream-01';
  v_guard:=public.ambassadors_local_workflow_job_guard(v_job,v_owner,(v_claim->>'fence')::bigint,'delivery');
  perform pg_temp.assert((v_guard->'job'->>'state')='skipped' and (v_guard->'job'->>'reasonCode')='RECOVERY_OFFER_STALE','catalog price change skips without retargeting');
  update public.products set price_cents=6800 where id='cardigan-cream-01';

  perform public.ambassadors_local_recovery_offer_revoke('northline','manager_demo',v_offer,v_version,'The first approved offer is being replaced for this regression.','recovery-regression-revoke-1');
  select version into v_case_version from ambassadors_local_recovery.cases where id=v_case;
  v_case_result:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',v_case,'tank-cream-01',v_case_version,'recovery-regression-propose-2');
  v_offer2:=(v_case_result->'offer'->>'id')::uuid;
  v_offer_result:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer2,'approve',1,'Manager approved the second customer-safe offer.','recovery-regression-approve-2');
  select notification_job_id into v_job2 from ambassadors_local_recovery.offers where id=v_offer2;
  update ambassadors_local_contacts.contacts set status='revoked',revision=revision+1,updated_at=clock_timestamp() where id='33333333-3333-4333-8333-333333333333';
  v_claim:=public.ambassadors_local_workflow_jobs_claim(v_owner2,120);
  perform pg_temp.assert((v_claim->'job'->>'id')=v_job2::text,'second recovery job claimed');
  v_guard:=public.ambassadors_local_workflow_job_guard(v_job2,v_owner2,(v_claim->>'fence')::bigint,'policy');
  perform pg_temp.assert((v_guard->'job'->>'state')='skipped' and (v_guard->'job'->>'reasonCode')='RECOVERY_OFFER_STALE','contact revoke skips without retargeting');

  update ambassadors_local_contacts.contacts set status='active',revision=revision+1,updated_at=clock_timestamp() where id='33333333-3333-4333-8333-333333333333';
  perform public.ambassadors_local_recovery_offer_revoke('northline','manager_demo',v_offer2,2,'The second approved offer is being replaced for this regression.','recovery-regression-revoke-2');
  select version into v_case_version from ambassadors_local_recovery.cases where id=v_case;
  v_case_result:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',v_case,'shirt-cream-01',v_case_version,'recovery-regression-propose-3');
  v_offer3:=(v_case_result->'offer'->>'id')::uuid;
  v_offer_result:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer3,'approve',1,'Manager approved the third customer-safe offer.','recovery-regression-approve-3');
  v_version3:=(v_offer_result->'offer'->>'version')::integer;
  select notification_job_id into v_job3 from ambassadors_local_recovery.offers where id=v_offer3;
  v_claim:=public.ambassadors_local_workflow_jobs_claim(v_owner3,120);
  perform pg_temp.assert((v_claim->'job'->>'id')=v_job3::text,'third recovery job claimed');
  v_guard:=public.ambassadors_local_workflow_job_guard(v_job3,v_owner3,(v_claim->>'fence')::bigint,'delivery');
  v_reserved:=public.ambassadors_local_recovery_offer_delivery_reserve(v_job3,v_owner3,(v_guard->>'fence')::bigint,v_offer3,v_version3,'northline','maya','job-'||v_job3::text||'-recovery',repeat('b',64),v_hash,repeat('a',64),'33333333-3333-4333-8333-333333333333',3,'transactional_and_proactive');
  perform pg_temp.assert((v_reserved->>'status')='sending' and (v_reserved->>'newlyReserved')='true','recovery send reservation is job and contact bound');
  update ambassadors_local_workflow_jobs.jobs set state='cancelled',fence=fence+1,lease_owner=null,lease_until=null where id=v_job3;
  v_settled:=public.ambassadors_local_recovery_offer_delivery_settle(v_job3,v_owner3,(v_guard->>'fence')::bigint,'northline','maya','job-'||v_job3::text||'-recovery',repeat('b',64),v_offer3,v_version3,'33333333-3333-4333-8333-333333333333',3,'transactional_and_proactive','accepted','known-after-cancel',null);
  perform pg_temp.assert((v_settled->>'status')='accepted','provider acceptance is recorded after job cancellation');
  select id into v_delivery from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=v_job3;
  perform pg_temp.assert((select state='cancelled' from ambassadors_local_workflow_jobs.jobs where id=v_job3),'settling a cancelled job does not advance the job');
  perform pg_temp.assert((select count(*)=1 from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=v_job3),'cancelled acceptance keeps one delivery reservation');

  perform public.ambassadors_local_recovery_offer_revoke('northline','manager_demo',v_offer3,v_version3,'The accepted notification remains historical while this regression creates a fresh offer.','recovery-regression-revoke-3');
  select version into v_case_version from ambassadors_local_recovery.cases where id=v_case;
  v_case_result:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',v_case,'cardigan-cream-01',v_case_version,'recovery-regression-propose-4');
  v_offer4:=(v_case_result->'offer'->>'id')::uuid;
  v_offer_result:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer4,'approve',1,'Manager approved the fourth customer-safe offer.','recovery-regression-approve-4');
  v_version:=(v_offer_result->'offer'->>'version')::integer;
  select notification_job_id into v_job4 from ambassadors_local_recovery.offers where id=v_offer4;
  v_claim:=public.ambassadors_local_workflow_jobs_claim(v_owner4,120);
  perform pg_temp.assert((v_claim->'job'->>'id')=v_job4::text,'fresh recovery job claimed after cancelled predecessor');
  v_guard:=public.ambassadors_local_workflow_job_guard(v_job4,v_owner4,(v_claim->>'fence')::bigint,'delivery');
  v_reserved:=public.ambassadors_local_recovery_offer_delivery_reserve(v_job4,v_owner4,(v_guard->>'fence')::bigint,v_offer4,v_version,'northline','maya','job-'||v_job4::text||'-recovery',repeat('c',64),v_hash,repeat('a',64),'33333333-3333-4333-8333-333333333333',3,'transactional_and_proactive');
  v_settled:=public.ambassadors_local_recovery_offer_delivery_settle(v_job4,v_owner4,(v_guard->>'fence')::bigint,'northline','maya','job-'||v_job4::text||'-recovery',repeat('c',64),v_offer4,v_version,'33333333-3333-4333-8333-333333333333',3,'transactional_and_proactive','unknown',null,'TELEGRAM_PROVIDER_UNKNOWN');
  perform pg_temp.assert((v_settled->>'status')='unknown','unknown provider outcome is persisted');
  select id into v_delivery from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=v_job4;
  update ambassadors_local_workflow_jobs.jobs set state='needs_attention',reason_code='EXPIRED_PROVIDER_STEP',lease_until=clock_timestamp()-interval '1 second' where id=v_job4;
  update ambassadors_local_workflow_jobs.recovery_deliveries set status='accepted',message_id='known-provider-99',provider_status='accepted' where id=v_delivery;
  perform public.ambassadors_local_workflow_jobs_claim(v_owner5,120);
  perform pg_temp.assert((select state='accepted' and checkpoint_data->>'deliveryReceiptId'=v_delivery::text from ambassadors_local_workflow_jobs.jobs where id=v_job4),'known accepted receipt reconciles without resend');
  perform pg_temp.assert((select count(*)=1 from ambassadors_local_workflow_jobs.recovery_deliveries where job_id=v_job4),'reconciliation keeps one delivery reservation');
end $$;
rollback;
select 'Recovery notification SQL regression passed';
