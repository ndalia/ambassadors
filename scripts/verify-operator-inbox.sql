-- Resolves only the new sample cases inside a rolled-back transaction. No providers.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or inet_server_addr() not in ('127.0.0.1'::inet,'::1'::inet) then
    raise exception 'Wrong local operator test target';
  end if;
end $$;
do $$ declare sample record;resolved jsonb;verified integer:=0;
begin
  for sample in select c.id,c.run_id from public.human_cases c join public.orders o on o.run_id=c.run_id and o.org_id=c.org_id
    where o.org_id='northline' and o.idempotency_key in ('operator-sample-default-maya','operator-sample-default-jordan') and c.state='pending'
    order by c.id loop
    resolved:=public.ambassadors_resolve('northline','operator_demo',sample.id,jsonb_build_object('operatorId','operator_demo',
      'resolution','Confirmed store fulfillment under the existing standing policy.','storeId','SF-STORE',
      'evidence','SF-STORE stock verified for this consented order under the $100 limit.','idempotencyKey','sample-rollback-resolve-'||sample.id::text));
    assert resolved->>'state'='resolved';
    assert exists(select 1 from public.agent_runs where id=sample.run_id and state='completed' and receipt_id is not null);
    assert exists(select 1 from public.playbooks where source_case_id=sample.id and status='proposed' and not enabled);
    verified:=verified+1;
  end loop;
  assert verified>0,'No pending default sample cases remain to verify';
end $$;
rollback;
select 'PASSED: sample cases resolve to receipts and proposed playbooks; all resolution changes rolled back' as verification;
