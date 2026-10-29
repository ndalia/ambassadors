-- Customer-owned reapproval of an existing simulated store order. No purchase or send effect.
begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028' or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then raise exception 'Fulfillment approval requires the isolated loopback database on port 54329';end if;
end $$;
create schema if not exists ambassadors_local_fulfillment;
revoke all on schema ambassadors_local_fulfillment from public,anon,authenticated;
grant usage on schema ambassadors_local_fulfillment to service_role;
create or replace function ambassadors_local_fulfillment.approval_view(p_org text,p_case uuid)
returns jsonb language sql volatile security invoker set search_path=pg_catalog,public as $$
  select jsonb_build_object('caseId',h.id,'orderId',o.id,'customerId',h.customer_id,
    'product',jsonb_build_object('id',p.id,'name',p.name,'color',p.color),'quantity',o.quantity,
    'unitPriceCents',o.unit_price_cents,'totalCents',o.total_cents,'location','SF-STORE',
    'consentReference',c.id,'expiresAt',c.expires_at,
    'approvalStatus',case when c.id is null then 'missing' when c.expires_at<=clock_timestamp() then 'expired' else 'active' end,
    'canApprove',policy.reason is null,'blockedReason',policy.reason)
  from public.human_cases h
  join lateral(select ord.* from public.orders ord where ord.org_id=h.org_id and ord.run_id=h.run_id order by ord.id limit 1) o on true
  join public.customers u on u.id=h.customer_id and u.org_id=h.org_id
  join public.products p on p.id=o.product_id and p.org_id=o.org_id
  left join public.agent_runs r on r.id=o.run_id and r.org_id=o.org_id
  left join public.demo_consents c on c.id=o.consent_id and c.org_id=o.org_id
  left join public.inventory i on i.org_id=o.org_id and i.product_id=o.product_id and i.location_id='SF-STORE'
  cross join lateral(select case
    when h.state<>'pending' or o.status not in ('needs_human','pending') then 'CASE_NOT_PENDING'
    when h.customer_id is distinct from o.customer_id or h.product_id is distinct from o.product_id
      or r.customer_id is distinct from o.customer_id or c.id is null or c.used_run_id is distinct from o.run_id
      or c.customer_id is distinct from o.customer_id or c.product_id is distinct from o.product_id
      or c.max_price_cents<o.total_cents or c.recovery_offer_id is not null
      or o.quantity<=0 or o.unit_price_cents<=0 or o.total_cents::bigint<>o.unit_price_cents::bigint*o.quantity::bigint
      or (select count(*) from public.orders duplicate where duplicate.org_id=h.org_id and duplicate.run_id=h.run_id)<>1 then 'SCOPE_MISMATCH'
    when not u.consented then 'CUSTOMER_DISABLED'
    when p.price_cents<>o.unit_price_cents then 'PRICE_CHANGED'
    when o.total_cents>u.budget_cents then 'OVER_BUDGET'
    when o.total_cents>10000 then 'POLICY_LIMIT'
    when i.qty is null or i.qty<o.quantity then 'STOCK_UNAVAILABLE'
    when c.expires_at>clock_timestamp() then 'ACTIVE_APPROVAL'
    else null end reason) policy
  where h.id=p_case and h.org_id=p_org;
$$;
create or replace function public.ambassadors_local_fulfillment_approvals(p_org text,p_actor text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where id=p_actor and org_id=p_org) then raise exception 'UNAUTHORIZED';end if;
  select jsonb_build_object('customerId',p_actor,'cases',coalesce(jsonb_agg(v.dto order by h.created_at,h.id) filter(where v.dto is not null),'[]'::jsonb)) into v_result
    from public.human_cases h cross join lateral(select ambassadors_local_fulfillment.approval_view(p_org,h.id) dto) v
    where h.org_id=p_org and h.customer_id=p_actor and h.state in ('pending','in_progress');
  return v_result;
end $$;
create or replace function public.ambassadors_local_fulfillment_approval_get(p_org text,p_actor text,p_case uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_result jsonb;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor not in ('operator_demo','manager_demo') then raise exception 'UNAUTHORIZED';end if;
  v_result:=ambassadors_local_fulfillment.approval_view(p_org,p_case);
  if v_result is null then raise exception 'NOT_FOUND';end if;return v_result;
end $$;
create or replace function public.ambassadors_local_fulfillment_reapprove(p_org text,p_actor text,p_case uuid,p_expected_consent uuid,p_key text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_case public.human_cases%rowtype;v_order public.orders%rowtype;v_consent public.demo_consents%rowtype;
  v_request jsonb;v_result jsonb;v_view jsonb;v_reason text;v_id uuid:=gen_random_uuid();v_expires timestamptz;begin
  if p_org is distinct from 'northline' or p_actor is null or p_actor in ('operator_demo','manager_demo')
    or not exists(select 1 from public.customers where id=p_actor and org_id=p_org) then raise exception 'UNAUTHORIZED';end if;
  if p_case is null or p_expected_consent is null or p_key is null or length(p_key) not between 8 and 160 then raise exception 'INVALID_INPUT';end if;
  if not exists(select 1 from public.human_cases where id=p_case and org_id=p_org and customer_id=p_actor) then raise exception 'NOT_FOUND';end if;
  v_request:=jsonb_build_object('actorId',p_actor,'caseId',p_case,'expectedConsentReference',p_expected_consent);
  v_result:=public.ambassadors_mutation_replay(p_org,'fulfillment_reapproval',p_key,v_request);
  if v_result is not null then return v_result;end if;
  -- Keep canonical complete_pending_order lock order, including the stock wait.
  select * into v_case from public.human_cases where id=p_case and org_id=p_org and customer_id=p_actor for update;
  if not found then raise exception 'NOT_FOUND';end if;
  select * into v_order from public.orders where org_id=p_org and run_id=v_case.run_id order by id limit 1 for update;
  if not found then raise exception 'CONFLICT';end if;
  if v_order.consent_id is distinct from p_expected_consent then raise exception 'CONFLICT';end if;
  select * into v_consent from public.demo_consents where id=v_order.consent_id and org_id=p_org for update;
  perform 1 from public.customers where id=v_order.customer_id and org_id=p_org for share;
  perform 1 from public.products where id=v_order.product_id and org_id=p_org for share;
  perform 1 from public.inventory where org_id=p_org and product_id=v_order.product_id and location_id='SF-STORE' for update;
  -- Evaluate again after every lock wait. A quote read is never authority to bypass current policy.
  v_view:=ambassadors_local_fulfillment.approval_view(p_org,p_case);v_reason:=v_view->>'blockedReason';
  if v_view is null or v_view->>'canApprove' is distinct from 'true' then
    if v_reason='STOCK_UNAVAILABLE' then raise exception 'INSUFFICIENT_STOCK';
    elsif v_reason in ('CUSTOMER_DISABLED','OVER_BUDGET') then raise exception 'CONSENT_REQUIRED';
    elsif v_reason='POLICY_LIMIT' then raise exception 'APPROVAL_REQUIRED';
    else raise exception 'CONFLICT';end if;
  end if;
  v_expires:=clock_timestamp()+interval '15 minutes';
  -- Store only a random hash, already consumed by this original run. No bearer is issued.
  insert into public.demo_consents(id,org_id,customer_id,product_id,token_hash,max_price_cents,expires_at,used_run_id)
    values(v_id,p_org,p_actor,v_order.product_id,encode(public.digest(public.gen_random_bytes(32),'sha256'),'hex'),v_order.total_cents,v_expires,v_order.run_id);
  update public.orders set consent_id=v_id where id=v_order.id and org_id=p_org;
  v_result:=jsonb_build_object('id',v_id,'caseId',p_case,'orderId',v_order.id,'customerId',p_actor,'totalCents',v_order.total_cents,'expiresAt',v_expires,'simulated',true);
  perform public.ambassadors_emit_event(p_org,v_order.run_id,'fulfillment_reapproved','customer','ok','fulfillment.reapprove',p_case,null,
    'The customer reapproved the existing simulated store order.',jsonb_build_object('receiptId',v_id,'orderId',v_order.id,'customerId',p_actor,'totalCents',v_order.total_cents,'expiresAt',v_expires));
  perform public.ambassadors_save_mutation(p_org,'fulfillment_reapproval',p_key,v_request,v_result);
  return v_result;
end $$;
revoke all on all functions in schema ambassadors_local_fulfillment from public,anon,authenticated;
grant execute on all functions in schema ambassadors_local_fulfillment to service_role;
revoke all on function public.ambassadors_local_fulfillment_approvals(text,text),public.ambassadors_local_fulfillment_approval_get(text,text,uuid),public.ambassadors_local_fulfillment_reapprove(text,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_fulfillment_approvals(text,text),public.ambassadors_local_fulfillment_approval_get(text,text,uuid),public.ambassadors_local_fulfillment_reapprove(text,text,uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
