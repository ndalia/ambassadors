-- Rollback-only persistence checks. No model/provider calls or purchases.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Wrong local demo target'; end if;
end $$;
set local role service_role;
do $$
declare t record; reason jsonb; parent jsonb; child jsonb; again jsonb; binding jsonb; selection jsonb; cb jsonb;
  key_prefix text:='shopping-check-'||gen_random_uuid()::text;
begin
  select x.id,x.customer_id,x.version,p.id as product_id,p.price_cents into t from public.agent_tasks x
    join public.customer_agents a on a.id=x.customer_agent_id
    join public.products p on p.id=x.checkpoint_json->'proposals'->'proposals'->0->>'productId' and p.org_id=x.org_id
    where x.state='input_required' and x.brain_revision=a.brain_revision
      and not exists(select 1 from ambassadors_local_reasoning.receipts r where r.task_id=x.id and r.task_version=x.version)
      and exists(select 1 from public.inventory i where i.org_id=x.org_id and i.product_id=p.id and i.qty>0)
    order by x.created_at limit 1;
  if not found then raise exception 'Prepare one fresh recommendation task before these rollback checks'; end if;
  reason:=public.ambassadors_local_reasoning_reserve('northline',t.customer_id,t.id,t.version,key_prefix||'-ai',repeat('a',64));
  assert (reason->>'newlyReserved')::boolean;
  again:=public.ambassadors_local_reasoning_reserve('northline',t.customer_id,t.id,t.version,key_prefix||'-ai',repeat('a',64));
  assert not (again->>'newlyReserved')::boolean;
  begin
    update public.agent_tasks set version=version+1 where id=t.id;
    perform public.ambassadors_local_reasoning_settle('northline',t.customer_id,t.id,key_prefix||'-ai',repeat('a',64),'ready',jsonb_build_object('summary','fixture','message','fixture'),null);
    raise exception 'Stale generation unexpectedly committed';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  reason:=public.ambassadors_local_reasoning_settle('northline',t.customer_id,t.id,key_prefix||'-ai',repeat('a',64),'ready',
    jsonb_build_object('summary','Rollback test only','message','Rollback test only','topProductId',t.product_id,
      'candidateRationales',jsonb_build_array(jsonb_build_object('productId',t.product_id,'priceCents',t.price_cents,'rationale','Fixture only')),
      'metadata',jsonb_build_object('model','fixture','responseId','fixture','inputTokens',0,'outputTokens',0)),null);
  assert reason->>'status'='ready';
  begin
    update public.customers set consented=false where id=t.customer_id and org_id='northline';
    perform public.ambassadors_local_reasoning_get('northline',t.customer_id,t.id);
    raise exception 'Withdrawn consent unexpectedly exposed analysis';
  exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise; end if; end;
  parent:=public.ambassadors_local_telegram_reserve('northline',t.customer_id,t.id,t.version,key_prefix||'-parent',repeat('a',64),repeat('b',64),'[]'::jsonb);
  cb:=jsonb_build_array(jsonb_build_object('handleHash',repeat('c',64),'sourceComponentId','choose-0','actionName','choose_product','expiresAt',clock_timestamp()+interval '10 minutes'));
  child:=public.ambassadors_local_telegram_child_reserve('northline',t.customer_id,t.id,(parent->>'id')::uuid,t.version,t.product_id,key_prefix||'-child',repeat('a',64),repeat('b',64),cb);
  assert (child->>'newlyReserved')::boolean;
  again:=public.ambassadors_local_telegram_child_reserve('northline',t.customer_id,t.id,(parent->>'id')::uuid,t.version,t.product_id,key_prefix||'-child',repeat('a',64),repeat('b',64),cb);
  assert not (again->>'newlyReserved')::boolean and child->>'id'=again->>'id';
  child:=public.ambassadors_local_telegram_child_settle('northline',t.customer_id,t.id,(child->>'id')::uuid,'accepted','999',null);
  binding:=public.ambassadors_local_telegram_product_resolve_callback('northline',repeat('b',64),repeat('c',64));
  assert binding->>'productId'=t.product_id and binding->>'messageId'='999';
  selection:=public.ambassadors_local_telegram_select_product('northline',t.customer_id,t.id,t.version,t.product_id,key_prefix||'-choose');
  assert selection->>'state'='selected' and (selection->>'purchaseApprovalRequired')::boolean;
  again:=public.ambassadors_local_telegram_select_product('northline',t.customer_id,t.id,t.version,t.product_id,key_prefix||'-choose');
  assert selection=again;
  assert not has_table_privilege('anon','ambassadors_local_telegram.children','select');
end $$;
rollback;
select 'PASSED: model replay/stale commit/withdrawal, photo child replay, product callback and selection; all rolled back' as verification;
