-- Transaction-scoped checks only. No provider calls or retained configuration changes.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' then raise exception 'Wrong workflow test target'; end if;
end $$;
set local role service_role;
do $$
declare r record;rule record;decision jsonb;again jsonb;changed jsonb;key text:='workflow-check-'||gen_random_uuid()::text;
begin
  select a.id as receipt_id,o.customer_id into r from public.action_receipts a join public.orders o on o.id=a.order_id
    join public.customers c on c.id=o.customer_id and c.org_id=o.org_id
    where o.org_id='northline' and o.status='simulated_completed' and c.consented
      and not exists(select 1 from ambassadors_local_workflows.deliveries d where d.receipt_id=a.id)
    order by o.created_at limit 1;
  if not found then raise exception 'A completed local order is required for rollback-only workflow checks'; end if;
  insert into ambassadors_local_context.profiles(customer_id,org_id,notes,source,message_preference) values(r.customer_id,'northline','','workflow fixture','transactional')
    on conflict(customer_id) do update set message_preference='transactional';
  update ambassadors_local_workflows.rules set enabled=true where id='purchase_confirmation';
  decision:=public.ambassadors_local_workflow_reserve('northline',r.customer_id,'purchase_confirmation',r.receipt_id,repeat('a',64));
  assert decision->>'status'='sending' and (decision->>'newlyReserved')::boolean;
  assert public.ambassadors_local_workflow_authorize('northline',r.customer_id,(decision->>'id')::uuid);
  again:=public.ambassadors_local_workflow_reserve('northline',r.customer_id,'purchase_confirmation',r.receipt_id,repeat('a',64));
  assert not (again->>'newlyReserved')::boolean and decision->>'id'=again->>'id';
  update ambassadors_local_context.profiles set message_preference='none' where customer_id=r.customer_id;
  assert not public.ambassadors_local_workflow_authorize('northline',r.customer_id,(decision->>'id')::uuid);
  again:=public.ambassadors_local_workflow_reserve('northline',r.customer_id,'purchase_confirmation',r.receipt_id,repeat('a',64));
  assert again->>'status'='skipped';
  decision:=public.ambassadors_local_workflow_reserve('northline',r.customer_id,'personalized_followup',r.receipt_id,repeat('a',64));
  assert decision->>'status'='skipped';
  decision:=public.ambassadors_local_workflow_promotion_reserve('northline','operator_demo',r.customer_id,key||'-promotion');
  assert decision->>'status'='skipped' and (decision->>'newlyReserved')::boolean;
  again:=public.ambassadors_local_workflow_promotion_reserve('northline','operator_demo',r.customer_id,key||'-promotion');
  assert not (again->>'newlyReserved')::boolean and decision->>'id'=again->>'id';
  select * into rule from ambassadors_local_workflows.rules where id='personalized_followup';
  begin
    perform public.ambassadors_local_workflow_update('northline','operator_demo',rule.id,rule.revision,false,key||'-operator');
    raise exception 'Operator unexpectedly changed workflow';
  exception when raise_exception then if sqlerrm<>'UNAUTHORIZED' then raise; end if; end;
  changed:=public.ambassadors_local_workflow_update('northline','manager_demo',rule.id,rule.revision,not rule.enabled,key);
  again:=public.ambassadors_local_workflow_update('northline','manager_demo',rule.id,rule.revision,not rule.enabled,key);
  assert changed=again;
  begin
    perform public.ambassadors_local_workflow_update('northline','manager_demo',rule.id,rule.revision,rule.enabled,key||'-stale');
    raise exception 'Stale workflow revision unexpectedly committed';
  exception when raise_exception then if sqlerrm<>'CONFLICT' then raise; end if; end;
  assert not has_function_privilege('anon','public.ambassadors_local_workflow_update(text,text,text,integer,boolean,text)','execute');
end $$;
rollback;
select 'PASSED: confirmation/contact gating, replay, manager CAS and ACL; all changes rolled back' as verification;
