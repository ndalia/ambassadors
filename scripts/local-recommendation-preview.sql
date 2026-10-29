begin;
do $$ begin
  if current_database()<>'ambassadors_demo_20261028'
    or not coalesce(inet_server_addr() in ('127.0.0.1'::inet,'::1'::inet),false)
    or inet_server_port() is distinct from 54329 then
    raise exception 'Recommendation preview requires the isolated loopback database on port 54329';
  end if;
end $$;

create or replace function public.ambassadors_local_recommendation_preview_get(p_org text,p_actor text,p_customer text)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare snapshot record;
begin
  if p_org is distinct from 'northline' or p_actor is distinct from 'operator_demo' then raise exception 'UNAUTHORIZED'; end if;
  -- One statement observes the profile and applicable confirmed preferences together.
  select c.id,c.consented,a.status as agent_status,
    jsonb_build_object('id',c.id,'name',c.name,'segment',c.segment,
      'preferredStyles',to_jsonb(c.preferred_styles),'preferredColors',to_jsonb(c.preferred_colors),
      'size',c.size,'budgetCents',c.budget_cents,'consented',c.consented)
      ||case when c.last_purchased is null then '{}'::jsonb else jsonb_build_object('lastPurchased',c.last_purchased) end as customer,
    coalesce(x.revision,0) as profile_revision,a.brain_revision,
    coalesce((select jsonb_agg(jsonb_build_object('key',m.memory_key,'value',m.value_json) order by m.memory_key)
      from public.agent_memories m where m.org_id=p_org and m.customer_agent_id=a.id and m.customer_id=c.id
        and m.memory_consent_id=consent.id and m.status='active'
        and m.memory_key in ('preferred_styles','preferred_colors')),'[]'::jsonb) as memories,
    coalesce((select jsonb_agg(jsonb_build_object('orderId',h.id,'productId',h.product_id,'productName',h.product_name,
      'totalCents',h.total_cents,'purchasedAt',h.created_at) order by h.created_at desc)
      from (select o.id,o.product_id,p.name as product_name,o.total_cents,o.created_at
        from public.orders o join public.products p on p.id=o.product_id
        where o.org_id=p_org and o.customer_id=c.id and o.status='simulated_completed'
        order by o.created_at desc limit 5) h),'[]'::jsonb) as history
    into snapshot
    from public.customers c
    left join ambassadors_local_context.profiles x on x.org_id=p_org and x.customer_id=c.id
    left join public.customer_agents a on a.org_id=p_org and a.customer_id=c.id
    left join lateral (select mc.id from public.agent_memory_consents mc
      where mc.org_id=p_org and mc.customer_agent_id=a.id and mc.customer_id=c.id
        and mc.purpose='recommendations' and mc.revoked_at is null and mc.expires_at>statement_timestamp()
      order by mc.created_at desc,mc.id desc limit 1) consent on true
    where c.org_id=p_org and c.id=p_customer;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not snapshot.consented or snapshot.agent_status is not null and snapshot.agent_status<>'active' then raise exception 'UNAUTHORIZED'; end if;
  return jsonb_build_object('customer',snapshot.customer,'profileRevision',snapshot.profile_revision,
    'brainRevision',snapshot.brain_revision,'memories',snapshot.memories,'purchaseHistory',snapshot.history);
end $$;
revoke all on function public.ambassadors_local_recommendation_preview_get(text,text,text) from public,anon,authenticated;
grant execute on function public.ambassadors_local_recommendation_preview_get(text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
