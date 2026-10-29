-- Canonical pending-order reapproval and fulfillment. Every fixture and effect rolls back.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then raise exception 'Wrong fulfillment approval test database';end if;
end $$;
create function pg_temp.assert(ok boolean,label text) returns void language plpgsql as $$ begin if ok is distinct from true then raise exception 'Assertion failed: %',label;end if;end $$;
update ambassadors_local_workflow_jobs.config set enabled=false;
create temporary table fixture as select 'fulfillment-test-'||gen_random_uuid() customer,'fulfillment-other-'||gen_random_uuid() other_customer,'fulfillment-product-'||gen_random_uuid() product;
insert into public.customers(id,org_id,name,segment,size,budget_cents,consented)
  select id,'northline','Fulfillment approval fixture','new','M',10000,true from fixture cross join lateral(values(customer),(other_customer)) ids(id);
insert into public.products(id,org_id,name,category,color,tags,price_cents,is_sale)
  select product,'northline','Approval test shirt','shirts','olive',array['technical'],5000,false from fixture;
insert into public.inventory(id,org_id,product_id,location_id,qty)
  select product||location,'northline',product,location,case when location='ONLINE' then 0 else 10 end from fixture cross join unnest(array['ONLINE','SF-STORE']) location;
create function pg_temp.pending(p_expired boolean default true) returns uuid language plpgsql as $$
declare f record;v_key text:='fulfillment-regression-'||gen_random_uuid();v_consent jsonb;v_order jsonb;v_case uuid;begin
  select * into f from fixture;
  -- Zero own-fixture stock ensures canonical escalation even if the demo has approved playbooks.
  update public.inventory set qty=0 where product_id=f.product;
  v_consent:=public.ambassadors_consent('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'maxPriceCents',5000,'idempotencyKey',v_key||'-consent'));
  v_order:=public.ambassadors_order('northline',f.customer,jsonb_build_object('customerId',f.customer,'productId',f.product,'qty',1,'authorizationToken',v_consent->>'authorizationToken','idempotencyKey',v_key),false);
  v_case:=(v_order->'humanCase'->>'id')::uuid;
  perform pg_temp.assert(v_case is not null and v_order->'run'->>'state'='needs_human','canonical pending order fixture');
  update public.inventory set qty=10 where product_id=f.product and location_id='SF-STORE';
  if p_expired then update public.demo_consents set expires_at=clock_timestamp()-interval '1 hour' where id=(select consent_id from public.orders where id=(v_order->>'orderId')::uuid);end if;
  update public.human_cases set summary='PRIVATE operational failure summary',evidence='PRIVATE operator evidence' where id=v_case;
  return v_case;
end $$;
create function pg_temp.resolve(p_case uuid,p_key text) returns jsonb language sql as $$
  select public.ambassadors_resolve('northline','operator_demo',p_case,jsonb_build_object('operatorId','operator_demo','storeId','SF-STORE','resolution','Located the exact original item for store fulfillment.','evidence','Confirmed the item and current stock at the store.','idempotencyKey',p_key));
$$;
create temporary table cases(label text primary key,id uuid);
insert into cases values('happy',pg_temp.pending()),('negative',pg_temp.pending()),('active',pg_temp.pending(false));
-- The read DTO is customer-safe and canApprove is business eligibility for either staff role.
do $$ declare f record;v_case uuid;v_view jsonb;v_list jsonb;begin
  select * into f from fixture;select id into v_case from cases where label='happy';
  v_view:=public.ambassadors_local_fulfillment_approval_get('northline','operator_demo',v_case);
  perform pg_temp.assert(v_view=public.ambassadors_local_fulfillment_approval_get('northline','manager_demo',v_case) and v_view->>'canApprove'='true' and v_view->>'approvalStatus'='expired' and v_view->>'totalCents'='5000','staff reads customer eligibility without approval authority');
  v_list:=public.ambassadors_local_fulfillment_approvals('northline',f.customer);
  perform pg_temp.assert(jsonb_array_length(v_list->'cases')=3 and v_list->>'customerId'=f.customer and v_list::text not like '%PRIVATE%' and v_list::text !~ 'token_hash|authorizationToken|resolution|evidence|summary','customer list contains only safe order and approval fields');
  perform pg_temp.assert(public.ambassadors_local_fulfillment_approvals('northline',f.other_customer)->'cases'='[]'::jsonb,'other customer cannot list these cases');
  begin perform public.ambassadors_local_fulfillment_approvals('northline','operator_demo');raise exception 'Staff used customer list';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_approval_get('northline',f.customer,v_case);raise exception 'Customer used staff detail';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_approval_get('other','manager_demo',v_case);raise exception 'Foreign org read';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
end $$;
-- Approval changes only the consent binding; canonical completion retains receipt and learning behavior.
do $$ declare f record;v_case uuid;v_order public.orders%rowtype;v_old public.demo_consents%rowtype;v_before_case jsonb;v_before_run jsonb;
  v_receipt jsonb;v_second jsonb;v_resolved jsonb;v_new uuid;v_key text:='fulfillment-approve-'||gen_random_uuid();v_resolve_key text:='fulfillment-resolve-'||gen_random_uuid();v_expiry timestamptz;v_stock integer;v_count integer;begin
  select * into f from fixture;select id into v_case from cases where label='happy';
  select o.* into v_order from public.orders o join public.human_cases h on h.run_id=o.run_id where h.id=v_case;
  select * into v_old from public.demo_consents where id=v_order.consent_id;
  select to_jsonb(h) into v_before_case from public.human_cases h where id=v_case;
  select to_jsonb(r) into v_before_run from public.agent_runs r where id=v_order.run_id;
  select qty into v_stock from public.inventory where product_id=f.product and location_id='SF-STORE';
  select count(*) into v_count from public.orders where customer_id=f.customer;
  begin perform pg_temp.resolve(v_case,v_resolve_key);raise exception 'Expired consent fulfilled';exception when raise_exception then if sqlerrm<>'CONSENT_REQUIRED' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_reapprove('northline','operator_demo',v_case,v_old.id,v_key);raise exception 'Operator renewed customer grant';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_reapprove('northline','manager_demo',v_case,v_old.id,v_key);raise exception 'Manager renewed customer grant';exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_reapprove('northline',f.other_customer,v_case,v_old.id,v_key);raise exception 'Other customer renewed';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end;
  v_receipt:=public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_old.id,v_key);v_new:=(v_receipt->>'id')::uuid;
  perform pg_temp.assert(v_new<>v_old.id and v_receipt->>'orderId'=v_order.id::text and v_receipt->>'totalCents'='5000' and v_receipt::text !~ 'token|authorization','receipt is exact existing order and contains no credential');
  perform pg_temp.assert((select used_run_id=v_order.run_id and customer_id=f.customer and product_id=f.product and max_price_cents=v_order.total_cents and token_hash<>v_old.token_hash and length(token_hash)=64 and expires_at>clock_timestamp()+interval '14 minutes' and expires_at<=clock_timestamp()+interval '15 minutes' from public.demo_consents where id=v_new),'new random hash is already consumed by the original run and bounded to fifteen minutes');
  perform pg_temp.assert((select to_jsonb(c)=to_jsonb(v_old) from public.demo_consents c where id=v_old.id),'old approval remains unchanged');
  perform pg_temp.assert((select to_jsonb(o)-'consent_id'=to_jsonb(v_order)-'consent_id' and consent_id=v_new from public.orders o where id=v_order.id),'only original order consent pointer changes');
  perform pg_temp.assert((select to_jsonb(h)=v_before_case from public.human_cases h where id=v_case) and (select to_jsonb(r)=v_before_run from public.agent_runs r where id=v_order.run_id),'approval does not complete case or run');
  perform pg_temp.assert((select qty=v_stock from public.inventory where product_id=f.product and location_id='SF-STORE') and (select count(*)=v_count from public.orders where customer_id=f.customer),'approval creates no order or stock effect');
  perform pg_temp.assert(not exists(select 1 from public.action_receipts where order_id=v_order.id) and not exists(select 1 from public.human_interventions where case_id=v_case) and not exists(select 1 from public.playbooks where source_case_id=v_case) and not exists(select 1 from ambassadors_local_workflow_jobs.jobs where order_id=v_order.id),'approval creates no commerce receipt, learning or message job');
  perform pg_temp.assert(public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_old.id,v_key)=v_receipt,'exact replay returns saved receipt');
  begin perform public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_new,v_key);raise exception 'Changed payload replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_old.id,v_key||'-competing');raise exception 'Competing stale CAS accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  begin perform public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_new,v_key||'-active');raise exception 'Active approval extended';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
  update public.demo_consents set expires_at=clock_timestamp()-interval '1 second' where id=v_new returning expires_at into v_expiry;
  perform pg_temp.assert(public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_old.id,v_key)=v_receipt and (select expires_at=v_expiry from public.demo_consents where id=v_new),'expired exact replay never extends authority');
  v_second:=public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_new,v_key||'-explicit-new');
  perform pg_temp.assert(public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_old.id,v_key)=v_receipt and (select consent_id=(v_second->>'id')::uuid from public.orders where id=v_order.id),'old replay never rebinds a later explicit approval');
  v_resolved:=pg_temp.resolve(v_case,v_resolve_key);
  perform pg_temp.assert(v_resolved->>'state'='resolved' and pg_temp.resolve(v_case,v_resolve_key)=v_resolved,'canonical resolution and replay');
  perform pg_temp.assert((select qty=v_stock-1 from public.inventory where product_id=f.product and location_id='SF-STORE') and (select count(*)=1 from public.action_receipts where order_id=v_order.id and kind='simulated_store_fulfillment'),'one stock decrement and canonical fulfillment receipt');
  perform pg_temp.assert((select count(*)=1 from public.human_interventions where case_id=v_case) and (select count(*)=1 from public.playbooks where source_case_id=v_case and status='proposed' and not enabled),'canonical learning trace and separately approvable playbook');
  perform pg_temp.assert((select state='completed' from public.agent_runs where id=v_order.run_id) and (select count(*)=v_count from public.orders where customer_id=f.customer),'original order and run complete without another purchase');
  perform pg_temp.assert(public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_old.id,v_key)=v_receipt,'resolved case still permits exact issuance replay');
  begin perform public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,(v_second->>'id')::uuid,v_key||'-after-resolve');raise exception 'Resolved order renewed';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
end $$;
-- Every quote guard is repeated under locks by the mutation; failures have zero issuance effects.
do $$ declare f record;v_case uuid;v_order public.orders%rowtype;v_consent public.demo_consents%rowtype;v_iteration integer;v_reason text;v_error text;v_before bigint;begin
  select * into f from fixture;select id into v_case from cases where label='negative';
  select o.* into v_order from public.orders o join public.human_cases h on h.run_id=o.run_id where h.id=v_case;
  select * into v_consent from public.demo_consents where id=v_order.consent_id;
  select count(*) into v_before from public.demo_consents where customer_id=f.customer;
  for v_iteration in 1..11 loop
    if v_iteration=1 then update public.human_cases set state='in_progress' where id=v_case;v_reason:='CASE_NOT_PENDING';v_error:='CONFLICT';
    elsif v_iteration=2 then update public.orders set consent_id=null where id=v_order.id;v_reason:='SCOPE_MISMATCH';v_error:='CONFLICT';
    elsif v_iteration=3 then update public.demo_consents set used_run_id=null where id=v_consent.id;v_reason:='SCOPE_MISMATCH';v_error:='CONFLICT';
    elsif v_iteration=4 then update public.demo_consents set max_price_cents=4999 where id=v_consent.id;v_reason:='SCOPE_MISMATCH';v_error:='CONFLICT';
    elsif v_iteration=5 then update public.customers set consented=false where id=f.customer;v_reason:='CUSTOMER_DISABLED';v_error:='CONSENT_REQUIRED';
    elsif v_iteration=6 then update public.products set price_cents=5001 where id=f.product;v_reason:='PRICE_CHANGED';v_error:='CONFLICT';
    elsif v_iteration=7 then update public.customers set budget_cents=4999 where id=f.customer;v_reason:='OVER_BUDGET';v_error:='CONSENT_REQUIRED';
    elsif v_iteration=8 then update public.inventory set qty=0 where product_id=f.product and location_id='SF-STORE';v_reason:='STOCK_UNAVAILABLE';v_error:='INSUFFICIENT_STOCK';
    elsif v_iteration=9 then update public.orders set total_cents=4999 where id=v_order.id;v_reason:='SCOPE_MISMATCH';v_error:='CONFLICT';
    elsif v_iteration=10 then update public.demo_consents set customer_id=f.other_customer where id=v_consent.id;v_reason:='SCOPE_MISMATCH';v_error:='CONFLICT';
    else
      update public.products set price_cents=11000 where id=f.product;update public.orders set unit_price_cents=11000,total_cents=11000 where id=v_order.id;
      update public.demo_consents set max_price_cents=11000 where id=v_consent.id;update public.customers set budget_cents=20000 where id=f.customer;v_reason:='POLICY_LIMIT';v_error:='APPROVAL_REQUIRED';
    end if;
    perform pg_temp.assert(public.ambassadors_local_fulfillment_approval_get('northline','operator_demo',v_case)->>'blockedReason'=v_reason,'read guard case '||v_iteration);
    begin perform public.ambassadors_local_fulfillment_reapprove('northline',f.customer,v_case,v_consent.id,'negative-'||v_case||'-'||v_iteration);raise exception 'Invalid policy renewed';exception when raise_exception then if sqlerrm<>v_error then raise;end if;end;
    update public.human_cases set state='pending' where id=v_case;
    update public.orders set consent_id=v_consent.id,unit_price_cents=v_order.unit_price_cents,total_cents=v_order.total_cents where id=v_order.id;
    update public.demo_consents set used_run_id=v_consent.used_run_id,max_price_cents=v_consent.max_price_cents,customer_id=v_consent.customer_id where id=v_consent.id;
    update public.customers set consented=true,budget_cents=10000 where id=f.customer;
    update public.products set price_cents=5000 where id=f.product;
    update public.inventory set qty=10 where product_id=f.product and location_id='SF-STORE';
  end loop;
  perform pg_temp.assert((select count(*)=v_before from public.demo_consents where customer_id=f.customer) and not exists(select 1 from public.mutation_receipts where action='fulfillment_reapproval' and idempotency_key like 'negative-'||v_case||'%'),'denials create no consent or receipt');
end $$;
select pg_temp.assert(not exists(select 1 from ambassadors_local_workflow_jobs.jobs where customer_id=(select customer from fixture)),'disabled workflow configuration prevents queued test effects even after canonical fulfillment');
select pg_temp.assert(not exists(select 1 from public.agent_events where event_type='fulfillment_reapproved' and redacted_data->>'customerId'=(select customer from fixture) and (redacted_data::text ~ 'token|authorization|PRIVATE' or summary like '%PRIVATE%')),'approval event is metadata-only');
select pg_temp.assert(not exists(select 1 from public.mutation_receipts where action='fulfillment_reapproval' and response_json->>'customerId'=(select customer from fixture) and response_json::text ~ 'token|authorization|PRIVATE'),'saved issuance receipts contain no credentials or staff evidence');
select pg_temp.assert(not has_function_privilege('anon','public.ambassadors_local_fulfillment_reapprove(text,text,uuid,uuid,text)','execute') and not has_function_privilege('authenticated','public.ambassadors_local_fulfillment_approval_get(text,text,uuid)','execute') and not has_schema_privilege('authenticated','ambassadors_local_fulfillment','usage'),'approval RPC and private view service-only');
rollback;
select 'Fulfillment approval regression passed';
