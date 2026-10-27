create table public.agent_delegations (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id),
  customer_id text not null references public.customers(id),
  issuer_auth_user_id uuid not null references public.auth_bindings(auth_user_id) on delete cascade,
  token_hash text not null unique,
  allow_purchases boolean not null default false,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.agent_delegations enable row level security;
revoke all on public.agent_delegations from public, anon, authenticated;
grant select, insert, update, delete on public.agent_delegations to service_role;
create policy agent_delegations_service_role on public.agent_delegations
  for all to service_role using (true) with check (true);

create function public.ambassadors_issue_agent_delegation(p_org text,p_actor text,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path=public,extensions,pg_temp as $$
declare
  v_binding public.auth_bindings%rowtype;
  v_customer public.customers%rowtype;
  v_key text := p_payload->>'idempotencyKey';
  v_seconds integer;
  v_allow boolean;
  v_request jsonb;
  v_response jsonb;
  v_token text;
  v_grant public.agent_delegations%rowtype;
begin
  select b.* into v_binding from public.auth_bindings b
    where b.org_id=p_org and b.actor_id=p_actor and b.role='customer' and b.enabled for share;
  if not found or p_org is distinct from 'northline' then
    raise exception using message='UNAUTHORIZED',detail='A bound customer is required.';
  end if;
  select c.* into v_customer from public.customers c
    where c.org_id=p_org and c.id=v_binding.customer_id and c.consented for share;
  if not found then raise exception using message='CONSENT_REQUIRED',detail='Customer agent access is disabled.'; end if;
  if length(coalesce(v_key,'')) not between 8 and 160
    or jsonb_typeof(p_payload->'expiresInSeconds') is distinct from 'number'
    or coalesce(p_payload->>'expiresInSeconds','') !~ '^[0-9]{2,4}$'
    or (p_payload ? 'allowPurchases' and jsonb_typeof(p_payload->'allowPurchases') <> 'boolean') then
    raise exception using message='INVALID_INPUT',detail='A bounded lifetime and idempotency key are required.';
  end if;
  v_seconds := (p_payload->>'expiresInSeconds')::integer;
  v_allow := coalesce((p_payload->>'allowPurchases')::boolean,false);
  if v_seconds not between 60 and 3600 then
    raise exception using message='INVALID_INPUT',detail='Delegations last between 60 and 3600 seconds.';
  end if;
  v_request := jsonb_build_object('customerId',v_customer.id,'allowPurchases',v_allow,'expiresInSeconds',v_seconds);
  v_response := public.ambassadors_mutation_replay(p_org,'agent_delegation_issue',v_key,v_request);
  if v_response is not null then return v_response; end if;
  v_token := 'amb_' || encode(gen_random_bytes(32),'hex');
  insert into public.agent_delegations(org_id,customer_id,issuer_auth_user_id,token_hash,allow_purchases,expires_at)
    values(p_org,v_customer.id,v_binding.auth_user_id,encode(digest(v_token,'sha256'),'hex'),v_allow,
      clock_timestamp()+make_interval(secs=>v_seconds)) returning * into v_grant;
  v_response := jsonb_build_object('id',v_grant.id,'customerId',v_grant.customer_id,
    'allowPurchases',v_grant.allow_purchases,'expiresAt',v_grant.expires_at,'token',v_token);
  perform public.ambassadors_emit_event(p_org,null,'agent_delegation_issued','customer','ok',null,null,null,
    'A customer issued a bounded external-agent delegation.',
    jsonb_build_object('delegationId',v_grant.id,'customerId',v_customer.id,'allowPurchases',v_allow));
  perform public.ambassadors_save_mutation(p_org,'agent_delegation_issue',v_key,v_request,v_response);
  return v_response;
end;
$$;

create function public.ambassadors_revoke_agent_delegation(p_org text,p_actor text,p_id uuid,p_key text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  v_customer text;
  v_grant public.agent_delegations%rowtype;
  v_response jsonb;
  v_request jsonb;
begin
  select b.customer_id into v_customer from public.auth_bindings b
    where b.org_id=p_org and b.actor_id=p_actor and b.role='customer' and b.enabled for share;
  if not found or p_org is distinct from 'northline' then
    raise exception using message='UNAUTHORIZED',detail='A bound customer is required.';
  end if;
  if length(coalesce(p_key,'')) not between 8 and 160 then
    raise exception using message='INVALID_INPUT',detail='An idempotency key is required.';
  end if;
  v_request := jsonb_build_object('customerId',v_customer,'id',p_id);
  v_response := public.ambassadors_mutation_replay(p_org,'agent_delegation_revoke',p_key,v_request);
  if v_response is not null then return v_response; end if;
  select g.* into v_grant from public.agent_delegations g
    where g.id=p_id and g.org_id=p_org and g.customer_id=v_customer for update;
  if not found then raise exception using message='UNAUTHORIZED',detail='This delegation is outside the customer scope.'; end if;
  if v_grant.revoked_at is null then
    update public.agent_delegations set revoked_at=clock_timestamp() where id=p_id;
    perform public.ambassadors_emit_event(p_org,null,'agent_delegation_revoked','customer','ok',null,null,null,
      'A customer revoked an external-agent delegation.',jsonb_build_object('delegationId',p_id));
  end if;
  v_response := jsonb_build_object('id',p_id,'revoked',true);
  perform public.ambassadors_save_mutation(p_org,'agent_delegation_revoke',p_key,v_request,v_response);
  return v_response;
end;
$$;

create function public.ambassadors_resolve_agent_delegation(p_token_hash text)
returns table(id uuid,customer_id text,org_id text,allow_purchases boolean)
language sql security invoker set search_path='' as $$
  select g.id,g.customer_id,g.org_id,g.allow_purchases from public.agent_delegations g
  join public.auth_bindings b on b.auth_user_id=g.issuer_auth_user_id
    and b.org_id=g.org_id and b.customer_id=g.customer_id and b.role='customer' and b.enabled
  join public.customers c on c.id=g.customer_id and c.org_id=g.org_id and c.consented
  where g.token_hash=p_token_hash and g.org_id='northline'
    and g.revoked_at is null and g.expires_at>clock_timestamp();
$$;

create function public.ambassadors_delegated_agent_order(
  p_org text,p_customer text,p_delegation_id uuid,p_payload jsonb,p_retry boolean default false
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  v_grant public.agent_delegations%rowtype;
  v_result jsonb;
  v_request jsonb := jsonb_build_object('customerId',p_customer,'delegationId',p_delegation_id,'payload',p_payload,'retry',p_retry);
  v_key text := p_payload->>'idempotencyKey';
  v_run uuid;
begin
  select g.* into v_grant from public.agent_delegations g
    join public.auth_bindings b on b.auth_user_id=g.issuer_auth_user_id and b.enabled
      and b.org_id=g.org_id and b.customer_id=g.customer_id and b.role='customer'
    where g.id=p_delegation_id and g.org_id=p_org and g.customer_id=p_customer
      and g.allow_purchases and g.revoked_at is null and g.expires_at>clock_timestamp()
    for share of g,b;
  if not found or p_org is distinct from 'northline' then
    raise exception using message='UNAUTHORIZED',detail='The agent purchase delegation is unavailable.';
  end if;
  v_result := public.ambassadors_mutation_replay(p_org,'delegated_agent_order',v_key,v_request);
  if v_result is not null then return v_result; end if;
  v_result := public.ambassadors_agent_order(p_org,p_customer,'personal_agent_demo',
    p_payload || jsonb_build_object('_serverDelegationId',p_delegation_id),p_retry);
  -- The commerce RPC can wait on stock locks; expiry must still hold after that wait.
  if v_grant.expires_at<=clock_timestamp() then
    raise exception using message='UNAUTHORIZED',detail='The delegation expired before purchase completion.';
  end if;
  v_run := (v_result->'run'->>'id')::uuid;
  perform public.ambassadors_emit_event(p_org,v_run,'tool_called','personal_agent','ok','validate_agent_delegation',null,null,
    'An active customer delegation authorized the separately consented simulated order.',
    jsonb_build_object('delegationId',p_delegation_id,'customerId',p_customer));
  v_result := v_result || jsonb_build_object('run',public.ambassadors_run_dto(p_org,v_run));
  perform public.ambassadors_save_mutation(p_org,'delegated_agent_order',v_key,v_request,v_result);
  return v_result;
end;
$$;

revoke all on function public.ambassadors_issue_agent_delegation(text,text,jsonb),
  public.ambassadors_revoke_agent_delegation(text,text,uuid,text),
  public.ambassadors_resolve_agent_delegation(text),
  public.ambassadors_delegated_agent_order(text,text,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.ambassadors_issue_agent_delegation(text,text,jsonb),
  public.ambassadors_revoke_agent_delegation(text,text,uuid,text),
  public.ambassadors_resolve_agent_delegation(text),
  public.ambassadors_delegated_agent_order(text,text,uuid,jsonb,boolean) to service_role;
