-- Additive, fictional operator samples through canonical commerce RPCs. No providers.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then
    raise exception 'Refusing operator samples outside the isolated loopback demo database';
  end if;
end $$;
select set_config('ambassadors.inbox_sample_batch', :'sample_batch', true) as sample_batch_config \gset
create temporary table inbox_saved_playbooks(id uuid primary key,enabled boolean) on commit drop;
create temporary table inbox_sample_results(customer_id text,product_id text,case_id uuid,run_id uuid,state text,expires_at timestamptz,newly_created boolean) on commit drop;
do $$
declare target record;product record;existing record;approval jsonb;attempt jsonb;online_qty integer;
  batch text:=current_setting('ambassadors.inbox_sample_batch');order_key text;case_id uuid;run_id uuid;expiry timestamptz;
begin
  if batch !~ '^(default|fresh-[0-9]{10,20})$' then raise exception 'Invalid sample batch'; end if;
  perform pg_advisory_xact_lock(hashtextextended('operator-inbox-samples:'||batch,0));
  -- Only the fixture transaction sees these temporary policy changes.
  if exists(select 1 from (values('maya'),('jordan')) x(id) where not exists(
    select 1 from public.orders o where o.org_id='northline' and o.idempotency_key='operator-sample-'||batch||'-'||x.id)) then
    insert into inbox_saved_playbooks select id,enabled from public.playbooks
      where org_id='northline' and code='TRANSFER_FROM_STORE_UNDER_LIMIT' and status='approved' and enabled for update;
    update public.playbooks set enabled=false where id in(select id from inbox_saved_playbooks);
  end if;
  for target in select * from (values('maya','denim-wide-01'),('jordan','pant-olive-01')) x(customer_id,preferred_product) loop
    order_key:='operator-sample-'||batch||'-'||target.customer_id;
    select o.*,c.id as case_id,c.state as case_state,d.expires_at into existing
      from public.orders o join public.human_cases c on c.org_id=o.org_id and c.run_id=o.run_id
      join public.demo_consents d on d.id=o.consent_id where o.org_id='northline' and o.idempotency_key=order_key;
    if found then
      insert into inbox_sample_results values(target.customer_id,existing.product_id,existing.case_id,existing.run_id,existing.case_state,existing.expires_at,false);
      continue;
    end if;
    select p.*,online.qty as online_qty into product from public.products p
      join public.customers c on c.id=target.customer_id and c.org_id=p.org_id and c.consented
      join public.inventory store on store.org_id=p.org_id and store.product_id=p.id and store.location_id='SF-STORE' and store.qty>0
      join public.inventory online on online.org_id=p.org_id and online.product_id=p.id and online.location_id='ONLINE'
      where p.org_id='northline' and p.price_cents<=10000 and p.price_cents<=c.budget_cents
        and p.id not in(select product_id from inbox_sample_results)
      order by (p.id=target.preferred_product) desc, cardinality(array(select unnest(p.tags) intersect select unnest(c.preferred_styles))) desc,p.id limit 1;
    if not found then raise exception 'No eligible store-stock product for operator sample'; end if;
    select qty into online_qty from public.inventory where org_id='northline' and product_id=product.id and location_id='ONLINE' for update;
    update public.inventory set qty=0 where org_id='northline' and product_id=product.id and location_id='ONLINE';
    approval:=public.ambassadors_consent('northline',target.customer_id,jsonb_build_object('customerId',target.customer_id,'productId',product.id,
      'maxPriceCents',product.price_cents,'idempotencyKey',order_key||'-consent'));
    attempt:=public.ambassadors_order('northline',target.customer_id,jsonb_build_object('customerId',target.customer_id,'productId',product.id,
      'qty',1,'authorizationToken',approval->>'authorizationToken','idempotencyKey',order_key),false);
    update public.inventory set qty=online_qty where org_id='northline' and product_id=product.id and location_id='ONLINE';
    if attempt->'run'->>'state'<>'needs_human' or attempt->'humanCase'->>'failureCode'<>'STORE_FULFILLMENT_RULE_MISSING' then
      raise exception 'The sample did not produce an actionable store-fulfillment case';
    end if;
    case_id:=(attempt->'humanCase'->>'id')::uuid;run_id:=(attempt->'run'->>'id')::uuid;
    expiry:=(approval->>'expiresAt')::timestamptz;
    perform public.ambassadors_emit_event('northline',run_id,'operator_sample_seeded','brand_agent','needs_human','operator.sample',case_id,null,
      'Operator sample: store fulfillment requires human review; temporary inventory and policy conditions were restored.',
      jsonb_build_object('sample',true,'sampleBatch',batch,'customerId',target.customer_id,'productId',product.id,'caseId',case_id));
    insert into inbox_sample_results values(target.customer_id,product.id,case_id,run_id,'pending',expiry,true);
  end loop;
  update public.playbooks p set enabled=s.enabled from inbox_saved_playbooks s where p.id=s.id;
end $$;
select jsonb_build_object('batch',current_setting('ambassadors.inbox_sample_batch'),'cases',jsonb_agg(jsonb_build_object(
  'customerId',customer_id,'productId',product_id,'caseId',case_id,'runId',run_id,'state',state,'consentExpiresAt',expires_at,
  'actionable',state='pending' and expires_at>clock_timestamp(),'newlyCreated',newly_created) order by customer_id)) from inbox_sample_results;
commit;
