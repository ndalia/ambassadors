-- Helpers are installed only by the fresh disposable lane verifier.
do $$ begin
 if current_database()<>'ambassadors_workflow_lanes_test' or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 54329 then raise exception 'Wrong disposable database';end if;
end $$;
create or replace function public.wl_test_assert(ok boolean,label text) returns void language plpgsql as $$ begin
 if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;
end $$;
create or replace function public.wl_test_denied(statement text,expected text) returns void language plpgsql as $$ begin
 begin execute statement;exception when others then if sqlerrm=expected then return;end if;raise exception 'Expected %, got %',expected,sqlerrm;end;
 raise exception 'Expected denial: %',expected;
end $$;
create or replace function public.wl_test_canonical(label text,unbound boolean default false) returns text language plpgsql as $$
declare customer text:='wl-'||label;chat text;run uuid:=gen_random_uuid();ord uuid:=gen_random_uuid();receipt uuid:=gen_random_uuid();k jsonb;o jsonb;begin
 chat:=(400000000+(select count(*) from public.customers))::text;
 insert into public.customers(id,org_id,name,segment,size,budget_cents,consented) values(customer,'northline','Lane Customer','new','M',50000,true);
 insert into public.customer_agents(org_id,customer_id,brain_revision) values('northline',customer,5);
 insert into ambassadors_local_context.profiles(customer_id,org_id,notes,revision,source,message_preference) values(customer,'northline','PRIVATE NOTE',7,'operator_demo','proactive');
 if not unbound then
  insert into ambassadors_local_contacts.contacts(org_id,customer_id,bot_digest,chat_id,sender_id,mode,status,purpose,revision,verified_at)
  values('northline',customer,repeat('b',64),chat,chat,'customer_linked','active','transactional_and_proactive',1,clock_timestamp());
 end if;
 insert into public.agent_runs(id,org_id,customer_id,task,initiator,state) values(run,'northline',customer,'Lane fixture','customer','completed');
 insert into public.orders(id,org_id,customer_id,product_id,run_id,quantity,unit_price_cents,total_cents,status,idempotency_key)
 values(ord,'northline',customer,'tee-black-01',run,1,3200,3200,'simulated_completed','lane-fixture-'||label);
 insert into public.action_receipts(id,org_id,run_id,order_id,kind,dto) values(receipt,'northline',run,ord,'simulated_order',jsonb_build_object('id',receipt,'runId',run,'productId','tee-black-01','totalCents',3200));
 k:=public.ambassadors_local_recovery_case_report('northline','operator_demo',ord,'PRIVATE shipment delay evidence','lane-report-'||label);
 o:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',(k->>'id')::uuid,'pant-black-01',(k->>'version')::integer,'lane-propose-'||label);
 perform public.ambassadors_local_recovery_offer_decide('northline','manager_demo',(o->'offer'->>'id')::uuid,'approve',1,'Manager approved the matching black accessory.','lane-approve-'||label);
 perform public.wl_test_assert((select count(*)=4 and count(*) filter(where state='queued')=case when unbound then 0 else 4 end from ambassadors_local_workflow_jobs.jobs where customer_id=customer),'four real canonical workflow kinds');
 return customer;
end $$;
create or replace function public.wl_test_merchant(label text,unbound boolean default false) returns text language plpgsql as $$
begin
 perform public.md_test_customer(label,'proactive');
 if unbound then update ambassadors_local_contacts.contacts set status='revoked' where customer_id='md-'||label;end if;
 perform public.md_test_purchase(label,clock_timestamp()-interval '2 minutes');perform public.md_test_delay(label,'first',interval '1 minute');
 perform public.wl_test_assert((select count(*)=3 and count(*) filter(where state='queued')=case when unbound then 0 else 3 end from ambassadors_local_merchant.notifications where customer_id='md-'||label),'three real merchant workflow kinds');
 return 'md-'||label;
end $$;
create or replace function public.wl_test_snapshot(family text,lane text) returns jsonb language sql stable as $$
 select case when family='canonical' then jsonb_build_object(
 'rows',(select coalesce(jsonb_agg(to_jsonb(j) order by j.id),'[]') from ambassadors_local_workflow_jobs.jobs j where
  (lane='transactional' and j.workflow_id in ('purchase_confirmation','shipment_delay_update')) or (lane='recommendation' and j.workflow_id in ('personalized_followup','shipment_recovery_offer'))),
 'events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]') from ambassadors_local_workflow_jobs.events e join ambassadors_local_workflow_jobs.jobs j on j.id=e.job_id where
  (lane='transactional' and j.workflow_id in ('purchase_confirmation','shipment_delay_update')) or (lane='recommendation' and j.workflow_id in ('personalized_followup','shipment_recovery_offer'))))
 else jsonb_build_object(
 'rows',(select coalesce(jsonb_agg(to_jsonb(n) order by n.id),'[]') from ambassadors_local_merchant.notifications n where
  (lane='transactional' and n.workflow_id in ('purchase_confirmation','shipment_delay_update')) or (lane='recommendation' and n.workflow_id='personalized_followup')),
 'events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]') from public.agent_events e),
 'reservations',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]') from ambassadors_local_merchant.reservations r join ambassadors_local_merchant.notifications n on n.id=r.notification_id where
  (lane='transactional' and n.workflow_id in ('purchase_confirmation','shipment_delay_update')) or (lane='recommendation' and n.workflow_id='personalized_followup')),
 'evidence',(select coalesce(jsonb_agg(to_jsonb(e) order by e.reservation_id,e.status),'[]') from ambassadors_local_merchant.evidence e join ambassadors_local_merchant.reservations r on r.id=e.reservation_id join ambassadors_local_merchant.notifications n on n.id=r.notification_id where
  (lane='transactional' and n.workflow_id in ('purchase_confirmation','shipment_delay_update')) or (lane='recommendation' and n.workflow_id='personalized_followup'))) end;
$$;
create or replace function public.wl_test_claim(family text,lane text,owner uuid default '42000000-0000-4000-8000-000000000001') returns jsonb language plpgsql as $$ begin
 if family='canonical' then return public.ambassadors_local_workflow_jobs_claim_lane(owner,120,lane);end if;
 return public.ambassadors_local_merchant_order_claim_lane(owner,120,lane);
end $$;
create or replace function public.wl_test_quiet() returns void language plpgsql as $$ begin
 update ambassadors_local_workflow_jobs.jobs set state='cancelled',lease_owner=null,lease_until=null;
 update ambassadors_local_merchant.notifications set state='cancelled',owner=null,lease_until=null;
 update ambassadors_local_workflow_jobs.config set enabled=true,bot_digest=repeat('b',64);
 update ambassadors_local_workflows.rules set enabled=true;
end $$;
create or replace function public.wl_test_offer_reserve(customer text) returns jsonb language sql as $$
 select public.ambassadors_local_recovery_offer_delivery_reserve(j.id,j.lease_owner,j.fence,j.source_offer_id,j.source_offer_version,j.org_id,j.customer_id,
 'job-'||j.id::text||'-recovery',repeat('f',64),encode(public.digest(c.chat_id,'sha256'),'hex'),repeat('b',64),j.contact_id,j.contact_revision,j.contact_purpose)
 from ambassadors_local_workflow_jobs.jobs j join ambassadors_local_contacts.contacts c on c.id=j.contact_id where j.customer_id=customer and j.workflow_id='shipment_recovery_offer';
$$;
create or replace function public.wl_test_offer_settle(customer text) returns jsonb language sql as $$
 select public.ambassadors_local_recovery_offer_delivery_settle(j.id,d.reservation_owner,d.reservation_fence,j.org_id,j.customer_id,d.idempotency_key,d.fingerprint,
 j.source_offer_id,j.source_offer_version,d.contact_id,d.contact_revision,d.contact_purpose,'accepted','42001',null)
 from ambassadors_local_workflow_jobs.jobs j join ambassadors_local_workflow_jobs.recovery_deliveries d on d.job_id=j.id where j.customer_id=customer and j.workflow_id='shipment_recovery_offer';
$$;
