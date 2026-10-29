-- UNAPPLIED PROPOSAL. Requires existing-grant binding first.
-- No queue/enrollment/scheduler or permission to invoke a background worker.
-- No clock override, authority issuance, purchase, status transition or telemetry.
create function public.ambassadors_a2a_renew_with_delegation(
  p_org text, p_customer text, p_principal text, p_delegation_id uuid,
  p_message_id_hash text, p_task_id text, p_expected_version bigint,
  p_lease_token text, p_lease_fence bigint, p_deadline_at timestamptz, p_lease_seconds integer
) returns jsonb language plpgsql security invoker set search_path = public, extensions, pg_temp as $$
declare
  v_expires timestamptz;
  v_until timestamptz;
  v_message public.a2a_task_messages%rowtype;
  v_task public.a2a_task_snapshots%rowtype;
begin
  v_expires := public.ambassadors_assert_a2a_delegation(p_org,p_customer,p_principal,p_delegation_id);
  if p_lease_seconds is null or p_lease_seconds not between 10 and 60
    or p_deadline_at is null or not isfinite(p_deadline_at)
    or p_expected_version is null or p_expected_version not between 0 and 9007199254740991
    or p_lease_fence is null or p_lease_fence < 1
    or p_lease_token is null or length(p_lease_token) not between 32 and 64 then
    raise exception using message='INVALID_INPUT',detail='A bounded existing worker lease is required.';
  end if;
  -- Lock ordering matches the binding wrappers: authority, journal, then task.
  select m.* into v_message from public.a2a_task_messages m
    join public.customer_agents a on a.org_id=m.org_id and a.id=m.customer_agent_id
   where m.org_id=p_org and a.customer_id=p_customer and m.message_id_hash=p_message_id_hash
     and m.task_id=p_task_id and m.delegation_id=p_delegation_id for update of m;
  if not found then raise exception using message='UNAUTHORIZED',detail='A valid customer delegation is required.'; end if;
  select t.* into v_task from public.a2a_task_snapshots t
   where t.org_id=p_org and t.customer_agent_id=v_message.customer_agent_id
     and t.customer_id=p_customer and t.task_id=p_task_id for update;
  if not found then raise exception using message='NOT_FOUND',detail='The A2A task was not found.'; end if;
  if v_expires<=clock_timestamp() then
    raise exception using message='UNAUTHORIZED',detail='A valid customer delegation is required.';
  end if;
  if v_message.message_complete or v_message.request_mode<>'sync' or v_task.job_mode is distinct from 'sync'
    or v_task.status_state<>2 or v_task.checkpoint_step not in ('queued','profile_loaded')
    or v_task.version<>p_expected_version or v_task.lease_fence<>p_lease_fence
    or v_task.lease_message_id_hash is distinct from p_message_id_hash
    or v_task.lease_token_hash is distinct from encode(pg_catalog.sha256(pg_catalog.convert_to(p_lease_token,'UTF8')),'hex')
    or v_task.lease_expires_at is null or v_task.lease_expires_at<=clock_timestamp()
    or p_deadline_at<=clock_timestamp() then
    raise exception using message='CONFLICT',detail='The worker execution lease is no longer current.';
  end if;
  perform public.ambassadors_a2a_validate_job_input(p_org,p_customer,p_principal,v_task.job_input);
  v_until := least(v_expires,p_deadline_at,clock_timestamp()+make_interval(secs=>p_lease_seconds));
  if v_until<=clock_timestamp() then
    raise exception using message='UNAUTHORIZED',detail='A valid customer delegation is required.';
  end if;
  update public.a2a_task_snapshots set lease_expires_at=v_until,updated_at=clock_timestamp()
   where org_id=p_org and customer_agent_id=v_task.customer_agent_id and task_id=p_task_id returning * into v_task;
  if v_expires<=clock_timestamp() or p_deadline_at<=clock_timestamp() then
    raise exception using message='UNAUTHORIZED',detail='A valid customer delegation is required.';
  end if;
  return public.ambassadors_a2a_job_envelope(v_task.snapshot,v_task.version,v_task.checkpoint_step,
    v_task.job_mode,'claimed',false,p_lease_token,v_task.lease_fence,v_task.lease_expires_at,p_message_id_hash);
end;
$$;
revoke all on function public.ambassadors_a2a_renew_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,timestamptz,integer)
  from public,anon,authenticated;
grant execute on function public.ambassadors_a2a_renew_with_delegation(text,text,text,uuid,text,text,bigint,text,bigint,timestamptz,integer)
  to service_role;
