-- All purchases, offers, approvals, queue entries and audit fixtures roll back. No providers are called.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then raise exception 'Wrong recovery test database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
update ambassadors_local_workflow_jobs.config set enabled=false;
update public.customers set consented=true,budget_cents=greatest(budget_cents,10000) where org_id='northline' and id='maya';
update public.inventory set qty=greatest(qty,100) where org_id='northline' and product_id='tee-black-01' and location_id='ONLINE';
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale) values
  ('recovery-test-black','northline','Recovery test accessory','accessories','black',array['minimal'],1001,false),
  ('recovery-test-red','northline','Wrong color accessory','accessories','red',array['minimal'],1000,false);
insert into public.inventory(id,org_id,product_id,location_id,qty) values
  ('recovery-test-online','northline','recovery-test-black','ONLINE',100),('recovery-test-red-online','northline','recovery-test-red','ONLINE',100);
create function pg_temp.purchase(p_product text default 'tee-black-01') returns jsonb language plpgsql as $$
declare v_key text:='recovery-regression-'||gen_random_uuid();v_consent jsonb;v_price integer;begin
  select price_cents into v_price from public.products where id=p_product and org_id='northline';
  v_consent:=public.ambassadors_consent('northline','maya',jsonb_build_object('customerId','maya','productId',p_product,'maxPriceCents',v_price,'idempotencyKey',v_key||'-consent'));
  return public.ambassadors_order('northline','maya',jsonb_build_object('customerId','maya','productId',p_product,'qty',1,'authorizationToken',v_consent->>'authorizationToken','idempotencyKey',v_key),false);
end $$;
create function pg_temp.proposal() returns jsonb language plpgsql as $$
declare v_order jsonb:=pg_temp.purchase();v_case jsonb;v_key text:='recovery-proposal-'||gen_random_uuid();begin
  v_case:=public.ambassadors_local_recovery_case_report('northline','operator_demo',(v_order->>'orderId')::uuid,'Customer reported a shipment delay.',v_key||'-report');
  return public.ambassadors_local_recovery_offer_propose('northline','operator_demo',(v_case->>'id')::uuid,'recovery-test-black',(v_case->>'version')::integer,v_key);
end $$;
create function pg_temp.approved() returns jsonb language plpgsql as $$
declare v_case jsonb:=pg_temp.proposal();begin
  return public.ambassadors_local_recovery_offer_decide('northline','manager_demo',(v_case->'offer'->>'id')::uuid,'approve',(v_case->'offer'->>'version')::integer,'Reviewed the reported delay and fixed goodwill amount.','recovery-approve-'||gen_random_uuid());
end $$;
create function pg_temp.consent(p_case jsonb) returns jsonb language sql as $$
  select public.ambassadors_local_recovery_offer_consent('northline','maya',(p_case->'offer'->>'id')::uuid,(p_case->'offer'->>'version')::integer,'recovery-consent-'||gen_random_uuid());
$$;
create function pg_temp.payload(p_consent jsonb,p_key text) returns jsonb language sql as $$
  select jsonb_build_object('customerId','maya','productId',p_consent->>'productId','qty',1,'authorizationToken',p_consent->>'authorizationToken','idempotencyKey',p_key);
$$;
-- Explicit original order, duplicate reporting and role/scope boundaries.
do $$ declare v_order jsonb:=pg_temp.purchase();v_case jsonb;v_again jsonb;v_key text:='recovery-report-'||gen_random_uuid();begin
  v_case:=public.ambassadors_local_recovery_case_report('northline','operator_demo',(v_order->>'orderId')::uuid,'Customer reported an unreceived shipment.',v_key);
  v_again:=public.ambassadors_local_recovery_case_report('northline','operator_demo',(v_order->>'orderId')::uuid,'Customer reported an unreceived shipment.',v_key);
  perform pg_temp.assert(v_case=v_again and v_case->>'customerId'='maya','report derives owner and exact replay');
  v_again:=public.ambassadors_local_recovery_case_report('northline','operator_demo',(v_order->>'orderId')::uuid,'Same original order reported a second time.',v_key||'-again');
  perform pg_temp.assert(v_case->>'id'=v_again->>'id','one case per explicit original order');
  begin perform public.ambassadors_local_recovery_case_report('northline','manager_demo',(v_order->>'orderId')::uuid,'Manager cannot act as the reporting operator.',v_key||'-manager');raise exception 'Manager reported case';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_recovery_offer_propose('northline','operator_demo',(v_case->>'id')::uuid,'recovery-test-red',1,v_key||'-red');raise exception 'Wrong color proposed';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
  begin perform public.ambassadors_local_recovery_offer_propose('northline','operator_demo',(v_case->>'id')::uuid,'tee-black-01',1,v_key||'-same');raise exception 'Original product proposed';exception when raise_exception then if sqlerrm<>'INVALID_INPUT' then raise;end if;end;
end $$;
-- Approval is separate, versioned and atomic with exactly one durable notification.
do $$ declare v_case jsonb:=pg_temp.proposal();v_offer uuid:=(v_case->'offer'->>'id')::uuid;v_key text:='recovery-decision-'||gen_random_uuid();v_approved jsonb;v_again jsonb;begin
  begin perform pg_temp.consent(v_case);raise exception 'Unapproved consent issued';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  begin perform public.ambassadors_local_recovery_offer_decide('northline','operator_demo',v_offer,'approve',1,'Operator cannot approve their own proposal.',v_key||'-operator');raise exception 'Operator approved';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  v_approved:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer,'approve',1,'Manager reviewed the evidence and limited discount.',v_key);
  v_again:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer,'approve',1,'Manager reviewed the evidence and limited discount.',v_key);
  perform pg_temp.assert(v_again=v_approved and v_approved->'offer'->>'version'='2' and v_approved->'offer'->>'notificationJobId' is not null,'approval replay preserves one queued notification');
  perform pg_temp.assert((select count(*)=1 from ambassadors_local_workflow_jobs.jobs where source_offer_id=v_offer),'one notification job per approval');
  begin perform public.ambassadors_local_recovery_offer_decide('northline','manager_demo',v_offer,'reject',1,'A stale competing manager decision is refused.',v_key||'-stale');raise exception 'Stale decision accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_recovery_offer_consent('northline','jordan',v_offer,2,v_key||'-jordan');raise exception 'Other customer got consent';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
end $$;
-- A 1001-cent product costs 901 cents under the fixed rounded ten-percent offer.
do $$ declare v_case jsonb:=pg_temp.proposal();v_rejected jsonb;v_new jsonb;begin
  v_rejected:=public.ambassadors_local_recovery_offer_decide('northline','manager_demo',(v_case->'offer'->>'id')::uuid,'reject',1,'Evidence does not support this first proposed item.','recovery-reject-'||gen_random_uuid());
  v_new:=public.ambassadors_local_recovery_offer_propose('northline','operator_demo',(v_case->>'id')::uuid,'recovery-test-black',(v_rejected->>'version')::integer,'recovery-repropose-'||gen_random_uuid());
  perform pg_temp.assert(v_new->'offer'->>'id'<>v_case->'offer'->>'id' and v_new->'offer'->>'status'='proposed','rejected offer permits a separately versioned proposal');
  perform pg_temp.assert((select status='rejected' from ambassadors_local_recovery.offers where id=(v_case->'offer'->>'id')::uuid),'prior rejected proposal remains auditable');
end $$;
do $$ declare v_case jsonb:=pg_temp.approved();v_consent jsonb:=pg_temp.consent(v_case);v_second jsonb:=pg_temp.consent(v_case);v_payload jsonb;v_result jsonb;v_again jsonb;v_stock integer;v_key text:='recovery-checkout-'||gen_random_uuid();begin
  perform pg_temp.assert(v_consent->>'maxPriceCents'='901','discount comes from server snapshot with integer rounding');
  v_payload:=pg_temp.payload(v_consent,v_key);
  select qty into v_stock from public.inventory where id='recovery-test-online';
  v_result:=public.ambassadors_order('northline','maya',v_payload,false);
  v_again:=public.ambassadors_order('northline','maya',v_payload,false);
  perform pg_temp.assert(v_result=v_again and v_result->'receipt'->>'totalCents'='901','discounted order replay returns same canonical receipt');
  perform pg_temp.assert((select unit_price_cents=901 and total_cents=901 and fulfillment_location='ONLINE' from public.orders where id=(v_result->>'orderId')::uuid),'canonical order stores effective price');
  perform pg_temp.assert((select price_cents=1001 from public.products where id='recovery-test-black'),'catalog price never mutated');
  perform pg_temp.assert((select qty=v_stock-1 from public.inventory where id='recovery-test-online'),'single stock decrement');
  perform pg_temp.assert((select status='redeemed' and redemption_receipt_id=(v_result->'receipt'->>'id')::uuid from ambassadors_local_recovery.offers where id=(v_case->'offer'->>'id')::uuid),'redemption and receipt atomically bound');
  begin perform public.ambassadors_order('northline','maya',pg_temp.payload(v_second,v_key||'-second'),false);raise exception 'Offer redeemed twice';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  perform pg_temp.assert((select qty=v_stock-1 from public.inventory where id='recovery-test-online'),'second consent cannot consume stock twice');
  v_result:=pg_temp.purchase('recovery-test-black');
  perform pg_temp.assert(v_result->'receipt'->>'totalCents'='1001','ordinary canonical consent still purchases at full catalog price');
end $$;
-- Special consent follows the existing one-time credential storage/replay policy.
do $$ declare v_case jsonb:=pg_temp.approved();v_consent jsonb;v_key text:='recovery-once-'||gen_random_uuid();v_detail text;begin
  v_consent:=public.ambassadors_local_recovery_offer_consent('northline','maya',(v_case->'offer'->>'id')::uuid,2,v_key);
  perform pg_temp.assert(not exists(select 1 from public.mutation_receipts where idempotency_key=v_key and response_json ? 'authorizationToken'),'no raw credential retained');
  begin perform public.ambassadors_local_recovery_offer_consent('northline','maya',(v_case->'offer'->>'id')::uuid,2,v_key);raise exception 'Credential replayed';
  exception when raise_exception then
    if sqlerrm<>'CONFLICT' then raise;end if;get stacked diagnostics v_detail=pg_exception_detail;
    perform pg_temp.assert(v_detail::jsonb->>'reason'='CREDENTIAL_ALREADY_ISSUED','credential replay returns nonsecret issuance receipt');
  end;
end $$;
-- Price/scope changes invalidate proposal approval and previously issued checkout consent.
do $$ declare v_case jsonb:=pg_temp.proposal();v_approved jsonb;v_consent jsonb;begin
  update public.products set price_cents=1101 where id='recovery-test-black';
  begin perform public.ambassadors_local_recovery_offer_decide('northline','manager_demo',(v_case->'offer'->>'id')::uuid,'approve',1,'The changed catalog price must invalidate this scope.','recovery-price-'||gen_random_uuid());raise exception 'Changed price approved';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  update public.products set price_cents=1001 where id='recovery-test-black';
  v_approved:=pg_temp.approved();v_consent:=pg_temp.consent(v_approved);
  update public.products set name='Changed product scope' where id='recovery-test-black';
  begin perform public.ambassadors_order('northline','maya',pg_temp.payload(v_consent,'recovery-scope-'||gen_random_uuid()),false);raise exception 'Changed scope purchased';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  update public.products set name='Recovery test accessory' where id='recovery-test-black';
end $$;
-- Revocation, expiry and quantity widening reject the entire checkout.
do $$ declare v_case jsonb:=pg_temp.approved();v_consent jsonb:=pg_temp.consent(v_case);v_payload jsonb;begin
  v_payload:=pg_temp.payload(v_consent,'recovery-quantity-'||gen_random_uuid())||'{"qty":2}'::jsonb;
  begin perform public.ambassadors_order('northline','maya',v_payload,false);raise exception 'Quantity widened';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  perform public.ambassadors_local_recovery_offer_revoke('northline','manager_demo',(v_case->'offer'->>'id')::uuid,2,'Manager withdrew the still-unused recovery offer.','recovery-revoke-'||gen_random_uuid());
  begin perform public.ambassadors_order('northline','maya',pg_temp.payload(v_consent,'recovery-revoked-'||gen_random_uuid()),false);raise exception 'Revoked offer purchased';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  v_case:=pg_temp.approved();v_consent:=pg_temp.consent(v_case);
  update ambassadors_local_recovery.offers set expires_at=clock_timestamp()-interval '1 second' where id=(v_case->'offer'->>'id')::uuid;
  begin perform public.ambassadors_order('northline','maya',pg_temp.payload(v_consent,'recovery-expired-'||gen_random_uuid()),false);raise exception 'Expired offer purchased';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
end $$;
-- Online stock loss cannot create a discounted pending case or consume the consent.
do $$ declare v_case jsonb:=pg_temp.approved();v_consent jsonb:=pg_temp.consent(v_case);v_payload jsonb:=pg_temp.payload(v_consent,'recovery-stock-'||gen_random_uuid());v_orders bigint;v_cases bigint;begin
  select count(*) into v_orders from public.orders;select count(*) into v_cases from public.human_cases;
  update public.inventory set qty=0 where id='recovery-test-online';
  begin perform public.ambassadors_order('northline','maya',v_payload,false);raise exception 'Stockless offer purchased';exception when raise_exception then if sqlerrm<>'INSUFFICIENT_STOCK' then raise;end if;end;
  perform pg_temp.assert((select count(*)=v_orders from public.orders) and (select count(*)=v_cases from public.human_cases),'stock conflict rolls back order and pending-case creation');
  perform pg_temp.assert((select used_run_id is null from public.demo_consents where token_hash=encode(digest(v_consent->>'authorizationToken','sha256'),'hex')),'stock failure leaves consent unused');
  update public.inventory set qty=10 where id='recovery-test-online';
  perform pg_temp.assert((public.ambassadors_order('northline','maya',v_payload,false)->'receipt'->>'totalCents')='901','restored stock permits the original consent and request');
end $$;
-- Portal projection and private grants. No staff notes or delay evidence reach customers.
do $$ declare v_portal jsonb:=public.ambassadors_local_recovery_portal_offers('northline','maya','maya');begin
  perform pg_temp.assert(not jsonb_path_exists(v_portal,'$.**.reviewNotes') and not jsonb_path_exists(v_portal,'$.**.delayEvidence') and not jsonb_path_exists(v_portal,'$.**.proposedBy'),'portal excludes staff evidence');
  begin perform public.ambassadors_local_recovery_portal_offers('northline','jordan','maya');raise exception 'Customer mismatch accepted';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
end $$;
select pg_temp.assert(not has_table_privilege('anon','ambassadors_local_recovery.offers','select'),'offers are private');
select pg_temp.assert(not has_function_privilege('authenticated','public.ambassadors_local_recovery_offer_consent(text,text,uuid,integer,text)','execute'),'offer consent RPC service only');
rollback;
select 'Shipment recovery canonical commerce regression passed';
