-- UNAPPLIED CANDIDATE. NOT EXECUTED. Requires queue DDL and bound renewal RPC.
-- All locators are internal service inputs, not identity/delegation assertions.
-- Private helpers acquire authority -> message/journal -> task -> queue locks.
create function ambassadors_worker_private.lock_job(p_id uuid,p_revision bigint default null,p_skip boolean default false)
returns ambassadors_worker_private.jobs language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; customer text; issuer uuid; locked ambassadors_worker_private.jobs%rowtype;
begin
  select * into q from ambassadors_worker_private.jobs where id=p_id;
  select a.customer_id into customer from public.customer_agents a where a.id=q.customer_agent_id and a.org_id=q.org_id;
  if q.id is null then raise exception using message='NOT_FOUND',detail='Worker operation unavailable.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(q.org_id||':a2a-authority:'||customer,0));
  select g.issuer_auth_user_id into issuer from public.agent_delegations g where g.id=q.delegation_id;
  if issuer is not null then perform 1 from public.auth_bindings b where b.auth_user_id=issuer for share; end if;
  perform 1 from public.agent_delegations g where g.id=q.delegation_id for share;
  perform 1 from public.customers c where c.org_id=q.org_id and c.id=customer for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(q.org_id||':a2a-message:'||customer||':'||q.message_id_hash,0));
  perform 1 from public.a2a_task_messages m where m.org_id=q.org_id and m.customer_agent_id=q.customer_agent_id
    and m.message_id_hash=q.message_id_hash and m.task_id=q.task_id and m.delegation_id=q.delegation_id for update;
  if not found then raise exception using message='UNAUTHORIZED',detail='Bound worker operation unavailable.'; end if;
  perform 1 from public.a2a_task_snapshots t where t.org_id=q.org_id and t.customer_agent_id=q.customer_agent_id
    and t.task_id=q.task_id and t.customer_id=customer for update;
  if not found then raise exception using message='NOT_FOUND',detail='Worker task unavailable.'; end if;
  if p_skip then select * into locked from ambassadors_worker_private.jobs where id=p_id for update skip locked;
  else select * into locked from ambassadors_worker_private.jobs where id=p_id for update; end if;
  if locked.id is null then return null; end if;
  if p_revision is not null and locked.revision<>p_revision then raise exception using message='CONFLICT',detail='Worker revision changed.'; end if;
  return locked;
end $$;

create function ambassadors_worker_private.assert_authority(q ambassadors_worker_private.jobs)
returns timestamptz language plpgsql security invoker set search_path='' as $$
declare customer text; expires timestamptz;
begin
  select a.customer_id into customer from public.customer_agents a where a.org_id=q.org_id and a.id=q.customer_agent_id;
  expires:=public.ambassadors_assert_a2a_delegation(q.org_id,customer,'personal_agent_demo',q.delegation_id);
  if exists(select 1 from public.agent_delegations g where g.id=q.delegation_id and g.allow_purchases) then
    raise exception using message='UNAUTHORIZED',detail='Read-only worker authority required.';
  end if;
  perform public.ambassadors_a2a_check_with_delegation(q.org_id,customer,'personal_agent_demo',q.delegation_id,q.message_id_hash,q.task_id);
  return expires;
end $$;

create function ambassadors_worker_private.assert_lease(q ambassadors_worker_private.jobs,p_version integer,p_fence bigint,p_token text)
returns void language plpgsql security invoker set search_path='' as $$
declare t public.a2a_task_snapshots%rowtype; customer text;
begin
  perform ambassadors_worker_private.assert_authority(q);
  select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
  if q.state<>'leased' or q.claimed_version is distinct from p_version or q.claimed_fence is distinct from p_fence
    or t.version is distinct from p_version or t.lease_fence is distinct from p_fence
    or t.lease_message_id_hash is distinct from q.message_id_hash or p_token is null
    or t.lease_token_hash is distinct from pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token,'UTF8')),'hex')
    or t.lease_expires_at is null or t.lease_expires_at<=pg_catalog.clock_timestamp()
    or q.deadline_at<=pg_catalog.clock_timestamp() or t.job_mode is distinct from 'sync'
    or t.status_state<>2 or t.checkpoint_step not in ('queued','profile_loaded')
    or not exists(select 1 from public.a2a_task_messages m where m.org_id=q.org_id and m.customer_agent_id=q.customer_agent_id
      and m.message_id_hash=q.message_id_hash and m.request_mode='sync' and not m.message_complete) then
    raise exception using message='CONFLICT',detail='Worker lease changed or ended.';
  end if;
  select customer_id into customer from public.customer_agents where org_id=q.org_id and id=q.customer_agent_id;
  perform public.ambassadors_a2a_validate_job_input(q.org_id,customer,'personal_agent_demo',t.job_input);
end $$;

create function ambassadors_worker_private.work(q ambassadors_worker_private.jobs,p_token text default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t public.a2a_task_snapshots%rowtype; customer text;
begin
  select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
  select customer_id into customer from public.customer_agents where org_id=q.org_id and id=q.customer_agent_id;
  return jsonb_build_object('jobId',q.id,'principal',jsonb_build_object('actorId','personal_agent_demo','orgId',q.org_id,
    'customerId',customer,'delegationId',q.delegation_id,'allowPurchases',false),'revision',q.revision,'attempt',q.attempt,
    'dueAtMs',floor(extract(epoch from q.due_at)*1000),'deadlineAtMs',floor(extract(epoch from q.deadline_at)*1000),
    'leaseSeconds',q.lease_seconds,'claim',public.ambassadors_a2a_job_envelope(t.snapshot,t.version,t.checkpoint_step,t.job_mode,
      case when t.status_state in (3,4,5,7,8) then 'terminal' else 'claimed' end,
      t.status_state in (3,4,5,7,8),case when t.lease_token_hash is not null then p_token else null end,
      t.lease_fence,t.lease_expires_at,q.message_id_hash));
end $$;

create function public.ambassadors_worker_enroll(p_customer_agent_id uuid,p_message_id_hash text,p_due_at timestamptz,p_deadline_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m public.a2a_task_messages%rowtype; t public.a2a_task_snapshots%rowtype; q ambassadors_worker_private.jobs%rowtype;
  customer text; expires timestamptz;
begin
  select * into m from public.a2a_task_messages where customer_agent_id=p_customer_agent_id and message_id_hash=p_message_id_hash and org_id='northline';
  if m.task_id is null or m.delegation_id is null then raise exception using message='UNAUTHORIZED',detail='An existing bound operation is required.'; end if;
  select customer_id into customer from public.customer_agents where org_id=m.org_id and id=m.customer_agent_id;
  -- Existing helper holds customer advisory, issuer-binding SHARE, grant SHARE
  -- and profile SHARE until this enrollment transaction commits (not just a read).
  expires:=public.ambassadors_assert_a2a_delegation(m.org_id,customer,'personal_agent_demo',m.delegation_id);
  if exists(select 1 from public.agent_delegations where id=m.delegation_id and allow_purchases) then raise exception using message='UNAUTHORIZED',detail='Read-only authority required.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(m.org_id||':a2a-message:'||customer||':'||p_message_id_hash,0));
  select * into m from public.a2a_task_messages where org_id=m.org_id and customer_agent_id=p_customer_agent_id and message_id_hash=p_message_id_hash for update;
  select * into t from public.a2a_task_snapshots where org_id=m.org_id and customer_agent_id=m.customer_agent_id and task_id=m.task_id for update;
  select * into q from ambassadors_worker_private.jobs where org_id=m.org_id and customer_agent_id=m.customer_agent_id and message_id_hash=m.message_id_hash for update;
  if q.id is not null then
    if q.enrolled_due_at is distinct from p_due_at or q.deadline_at is distinct from p_deadline_at then raise exception using message='CONFLICT',detail='Enrollment limits changed.'; end if;
    perform ambassadors_worker_private.assert_authority(q);
    return jsonb_build_object('jobId',q.id,'revision',q.revision,'state',q.state);
  end if;
  if m.delegation_id is null or m.request_mode<>'sync' or m.message_complete or t.job_mode is distinct from 'sync'
    or t.status_state<>2 or t.checkpoint_step not in ('queued','profile_loaded') then raise exception using message='CONFLICT',detail='Operation is not eligible for enrollment.'; end if;
  perform public.ambassadors_a2a_validate_job_input(m.org_id,customer,'personal_agent_demo',t.job_input);
  if p_due_at is null or p_deadline_at is null or not isfinite(p_due_at) or not isfinite(p_deadline_at)
    or p_due_at>=p_deadline_at or p_deadline_at<=pg_catalog.clock_timestamp()
    or p_deadline_at>pg_catalog.clock_timestamp()+interval '5 minutes' or p_deadline_at>expires then
    raise exception using message='INVALID_INPUT',detail='Bounded server enrollment limits required.';
  end if;
  insert into ambassadors_worker_private.jobs(org_id,customer_agent_id,task_id,message_id_hash,delegation_id,enrolled_due_at,due_at,deadline_at)
    values(m.org_id,m.customer_agent_id,m.task_id,m.message_id_hash,m.delegation_id,p_due_at,p_due_at,p_deadline_at) returning * into q;
  perform ambassadors_worker_private.assert_authority(q);
  if q.deadline_at<=pg_catalog.clock_timestamp() then raise exception using message='CONFLICT',detail='Enrollment deadline ended.'; end if;
  return jsonb_build_object('jobId',q.id,'revision',q.revision,'state',q.state);
end $$;

-- Trusted queue-only maintenance: CAS on revision and the observed canonical V/F.
-- No task, lease, journal, output or event is changed by retirement.
create function ambassadors_worker_private.retire(q ambassadors_worker_private.jobs,p_code text)
returns void language plpgsql security invoker set search_path='' as $$
declare t public.a2a_task_snapshots%rowtype; changed uuid;
begin
  if p_code is null or p_code not in ('DEADLINE','RETRY_EXHAUSTED','AUTHORITY_ENDED','CANCELED','PROFILE_CONSENT_ENDED','STEP_FAILED','COMPLETED') then
    raise exception using message='INVALID_INPUT',detail='Bounded retirement reason required.'; end if;
  select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
  if p_code='COMPLETED' and (t.status_state<>3 or t.checkpoint_step<>'proposals_ready' or t.status_timestamp>=q.deadline_at) then
    raise exception using message='CONFLICT',detail='Canonical completion not established.'; end if;
  update ambassadors_worker_private.jobs j set state=case when p_code='COMPLETED' then 'completed' else 'stopped' end,
    revision=j.revision+1,claimed_version=t.version,claimed_fence=t.lease_fence,
    last_error=case when p_code='COMPLETED' then null else p_code end,updated_at=pg_catalog.clock_timestamp()
    where j.id=q.id and j.revision=q.revision and j.state in ('ready','retry','leased') and exists
      (select 1 from public.a2a_task_snapshots c where c.org_id=q.org_id and c.customer_agent_id=q.customer_agent_id
       and c.task_id=q.task_id and c.version=t.version and c.lease_fence=t.lease_fence) returning id into changed;
  if changed is null then raise exception using message='CONFLICT',detail='Queue retirement CAS lost.'; end if;
end $$;

create function public.ambassadors_worker_take_due(p_customer text,p_limit integer)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare ref record; q ambassadors_worker_private.jobs%rowtype; t public.a2a_task_snapshots%rowtype;
  m public.a2a_task_messages%rowtype; claimed jsonb; customer text; result jsonb:='[]'::jsonb;
begin
  if p_customer is null or p_customer not in ('maya','jordan','priya') or p_limit is null or p_limit not between 1 and 100 then
    raise exception using message='INVALID_INPUT',detail='Bounded internal worker scope required.'; end if;
  for ref in select j.id from ambassadors_worker_private.jobs j join public.customer_agents a on a.org_id=j.org_id and a.id=j.customer_agent_id
    where j.org_id='northline' and a.customer_id=p_customer and j.state in ('ready','retry','leased')
      and j.due_at<=pg_catalog.clock_timestamp()
    order by j.due_at,j.id limit least(p_limit*4,400)
  loop
    q:=ambassadors_worker_private.lock_job(ref.id,null,true);
    if q.id is null or q.state not in ('ready','retry','leased') or q.due_at>pg_catalog.clock_timestamp() then continue; end if;
    select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
    select * into m from public.a2a_task_messages where org_id=q.org_id and customer_agent_id=q.customer_agent_id and message_id_hash=q.message_id_hash;
    if t.status_state=3 and t.checkpoint_step='proposals_ready' and m.message_complete then
      perform ambassadors_worker_private.retire(q,case when t.status_timestamp<q.deadline_at then 'COMPLETED' else 'DEADLINE' end); continue; end if;
    if t.status_state=5 then perform ambassadors_worker_private.retire(q,case when t.checkpoint_step='scrubbed' then 'PROFILE_CONSENT_ENDED' else 'CANCELED' end); continue; end if;
    if m.message_complete or t.job_mode is distinct from 'sync' or t.status_state<>2 or t.checkpoint_step not in ('queued','profile_loaded') then
      perform ambassadors_worker_private.retire(q,'STEP_FAILED'); continue; end if;
    if q.deadline_at<=pg_catalog.clock_timestamp() then perform ambassadors_worker_private.retire(q,'DEADLINE'); continue; end if;
    if q.attempt>=q.max_attempts and (q.state<>'leased' or t.lease_expires_at is null or t.lease_expires_at<=pg_catalog.clock_timestamp()) then
      perform ambassadors_worker_private.retire(q,'RETRY_EXHAUSTED'); continue; end if;
    begin perform ambassadors_worker_private.assert_authority(q);
    exception when raise_exception then if sqlerrm='UNAUTHORIZED' then perform ambassadors_worker_private.retire(q,'AUTHORITY_ENDED'); continue; else raise; end if; end;
    if t.lease_expires_at>pg_catalog.clock_timestamp() then
      if q.state in ('ready','retry') then
        update ambassadors_worker_private.jobs j set state='retry',due_at=least(t.lease_expires_at,q.deadline_at-interval '1 microsecond'),
          revision=j.revision+1,updated_at=pg_catalog.clock_timestamp()
          where j.id=q.id and j.revision=q.revision and exists(select 1 from public.a2a_task_snapshots c
            where c.org_id=q.org_id and c.customer_agent_id=q.customer_agent_id and c.task_id=q.task_id and c.version=t.version and c.lease_fence=t.lease_fence);
        if not found then raise exception using message='CONFLICT',detail='Busy-operation defer CAS lost.'; end if;
      end if;
      continue;
    end if;
    if q.attempt>=q.max_attempts then perform ambassadors_worker_private.retire(q,'RETRY_EXHAUSTED'); continue; end if;
    select customer_id into customer from public.customer_agents where org_id=q.org_id and id=q.customer_agent_id;
    if customer is distinct from p_customer then raise exception using message='UNAUTHORIZED',detail='Canonical worker scope changed.'; end if;
    perform public.ambassadors_a2a_validate_job_input(q.org_id,customer,'personal_agent_demo',t.job_input);
    claimed:=public.ambassadors_a2a_claim_with_delegation(q.org_id,customer,'personal_agent_demo',q.delegation_id,q.message_id_hash,
      'sync',t.job_input||jsonb_build_object('intent','recommend_and_prepare_cart'),m.request_task_id,m.request_context_id,m.expected_version,q.lease_seconds);
    if claimed->>'claimState'<>'claimed' then continue; end if;
    -- Canonical claim and queue generation commit together. A failure rolls back both.
    update public.a2a_task_snapshots set lease_expires_at=least(lease_expires_at,q.deadline_at)
      where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
    update ambassadors_worker_private.jobs set state='leased',attempt=attempt+1,revision=revision+1,
      claimed_version=(claimed->>'version')::integer,claimed_fence=(claimed->>'leaseFence')::bigint,last_error=null,updated_at=pg_catalog.clock_timestamp()
      where id=q.id and revision=q.revision and state in ('ready','retry','leased') returning * into q;
    if q.id is null then raise exception using message='CONFLICT',detail='Queue claim changed.'; end if;
    perform ambassadors_worker_private.assert_lease(q,q.claimed_version,q.claimed_fence,claimed->>'leaseToken');
    result:=result||jsonb_build_array(ambassadors_worker_private.work(q,claimed->>'leaseToken'));
    if jsonb_array_length(result)>=p_limit then exit; end if;
  end loop;
  for ref in select value from jsonb_array_elements(result) loop
    q:=ambassadors_worker_private.lock_job((ref.value->>'jobId')::uuid,(ref.value->>'revision')::bigint);
    perform ambassadors_worker_private.assert_lease(q,(ref.value->'claim'->>'version')::integer,
      (ref.value->'claim'->>'leaseFence')::bigint,ref.value->'claim'->>'leaseToken');
  end loop;
  return result;
end $$;

create function public.ambassadors_worker_inspect(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text)
returns text language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; t public.a2a_task_snapshots%rowtype;
begin
  q:=ambassadors_worker_private.lock_job(p_id,coalesce(p_revision,-1));
  select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
  if t.checkpoint_step='scrubbed' then return 'profile_consent_ended'; end if;
  if t.status_state=5 then return 'canceled'; end if;
  if t.status_state in (3,4,7,8) then return 'terminal'; end if;
  perform ambassadors_worker_private.assert_lease(q,p_version,p_fence,p_token);
  return 'ready';
end $$;

create function public.ambassadors_worker_reconcile(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text,p_expected_step text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; t public.a2a_task_snapshots%rowtype; progressed boolean;
begin
  q:=ambassadors_worker_private.lock_job(p_id);
  perform ambassadors_worker_private.assert_authority(q);
  select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
  if p_expected_step is null or p_expected_step not in ('profile_loaded','proposals_ready') or p_version is null or p_version<0
    or p_fence is null or p_fence<1 or p_revision is null or p_revision<1
    or q.revision not in (p_revision,p_revision+1) then raise exception using message='CONFLICT',detail='Queue reconciliation changed.'; end if;
  if t.version=p_version and t.checkpoint_step=(case p_expected_step when 'profile_loaded' then 'queued' else 'profile_loaded' end)
    and q.revision=p_revision then
    perform ambassadors_worker_private.assert_lease(q,p_version,p_fence,p_token);
    return ambassadors_worker_private.work(q,p_token);
  end if;
  progressed:=t.version=p_version+1 and t.checkpoint_step=p_expected_step and t.job_mode='sync'
    and ((p_expected_step='profile_loaded' and t.status_state=2 and t.lease_fence=p_fence and t.lease_message_id_hash=q.message_id_hash
      and t.lease_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token,'UTF8')),'hex') and t.lease_expires_at>pg_catalog.clock_timestamp())
      or (p_expected_step='proposals_ready' and t.status_state=3 and t.lease_fence=p_fence+1 and t.lease_token_hash is null and t.lease_expires_at is null));
  if not coalesce(progressed,false) or q.deadline_at<=t.status_timestamp or not exists
    (select 1 from public.a2a_task_messages m where m.org_id=q.org_id and m.customer_agent_id=q.customer_agent_id
     and m.message_id_hash=q.message_id_hash and m.message_complete=(p_expected_step='proposals_ready')) then raise exception using message='CONFLICT',detail='Exact canonical progress not established.'; end if;
  if q.revision=p_revision then
    if q.claimed_version is distinct from p_version or q.claimed_fence is distinct from p_fence or q.state<>'leased' then
      raise exception using message='CONFLICT',detail='Prior queue generation changed.'; end if;
    update ambassadors_worker_private.jobs set revision=revision+1,claimed_version=t.version,claimed_fence=t.lease_fence,
      state=case when t.status_state=3 then 'completed' else 'leased' end,last_error=null,updated_at=pg_catalog.clock_timestamp()
      where id=q.id and revision=p_revision and claimed_version=p_version and claimed_fence=p_fence returning * into q;
  elsif q.claimed_version is distinct from t.version or q.claimed_fence is distinct from t.lease_fence
    or q.state<>(case when t.status_state=3 then 'completed' else 'leased' end) then
    raise exception using message='CONFLICT',detail='Queue progress does not match canonical state.';
  end if;
  if q.id is null then raise exception using message='CONFLICT',detail='Queue CAS lost.'; end if;
  perform ambassadors_worker_private.assert_authority(q);
  return ambassadors_worker_private.work(q,case when t.status_state=3 then null else p_token end);
end $$;

create function public.ambassadors_worker_defer(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text,p_requested_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; due timestamptz;
begin
  q:=ambassadors_worker_private.lock_job(p_id,coalesce(p_revision,-1)); perform ambassadors_worker_private.assert_lease(q,p_version,p_fence,p_token);
  due:=greatest(p_requested_at,pg_catalog.clock_timestamp()+make_interval(secs=>q.lease_seconds*q.attempt));
  if p_requested_at is null or not isfinite(p_requested_at) or q.attempt>=q.max_attempts or due>=q.deadline_at then
    raise exception using message='CONFLICT',detail='Retry would exceed enrolled limits.'; end if;
  update ambassadors_worker_private.jobs set state='retry',due_at=due,revision=revision+1,last_error='TRANSIENT_PRETERMINAL',updated_at=pg_catalog.clock_timestamp()
    where id=q.id and revision=p_revision and claimed_version=p_version and claimed_fence=p_fence returning * into q;
  if q.id is null then raise exception using message='CONFLICT',detail='Queue defer CAS lost.'; end if;
  perform ambassadors_worker_private.assert_authority(q);
  if q.deadline_at<=pg_catalog.clock_timestamp() then raise exception using message='CONFLICT',detail='Retry deadline ended.'; end if;
  return jsonb_build_object('jobId',q.id,'revision',q.revision,'state',q.state);
end $$;

create function public.ambassadors_worker_stop(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text,p_code text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; t public.a2a_task_snapshots%rowtype; matches boolean; owns boolean; live boolean;
begin
  q:=ambassadors_worker_private.lock_job(p_id,coalesce(p_revision,-1));
  if p_code is null or p_code not in ('DEADLINE','AUTHORITY_ENDED','CANCELED','PROFILE_CONSENT_ENDED','FENCED','STEP_FAILED','RETRY_EXHAUSTED') then
    raise exception using message='INVALID_INPUT',detail='Sanitized stop reason required.'; end if;
  select * into t from public.a2a_task_snapshots where org_id=q.org_id and customer_agent_id=q.customer_agent_id and task_id=q.task_id;
  owns:=t.version=p_version and t.lease_fence=p_fence and t.status_state=2 and t.job_mode='sync'
    and t.checkpoint_step in ('queued','profile_loaded') and p_token is not null
    and t.lease_message_id_hash=q.message_id_hash
    and t.lease_token_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_token,'UTF8')),'hex');
  select exists(select 1 from public.agent_delegations g join public.auth_bindings b on b.auth_user_id=g.issuer_auth_user_id
    join public.customer_agents a on a.id=q.customer_agent_id and a.org_id=q.org_id
    join public.customers c on c.org_id=q.org_id and c.id=a.customer_id
    where g.id=q.delegation_id and g.org_id=q.org_id and g.customer_id=a.customer_id and not g.allow_purchases
      and g.revoked_at is null and g.expires_at>pg_catalog.clock_timestamp() and b.enabled and b.role='customer'
      and b.org_id=g.org_id and b.customer_id=g.customer_id and c.consented) into live;
  matches:=case p_code
    when 'CANCELED' then t.version=p_version and t.status_state=5 and t.checkpoint_step='canceled'
      and t.lease_fence=p_fence+1 and t.lease_token_hash is null and t.lease_expires_at is null
    when 'PROFILE_CONSENT_ENDED' then t.version=p_version and t.status_state=5 and t.checkpoint_step='scrubbed'
      and t.lease_fence=p_fence+1 and t.lease_token_hash is null and t.lease_expires_at is null
    when 'DEADLINE' then owns and q.deadline_at<=pg_catalog.clock_timestamp()
    when 'RETRY_EXHAUSTED' then owns and q.attempt>=q.max_attempts
    when 'AUTHORITY_ENDED' then owns and not live
    when 'STEP_FAILED' then owns and live and t.lease_expires_at>pg_catalog.clock_timestamp()
    else false end;
  if not coalesce(matches,false) or q.state<>'leased' or q.claimed_version is distinct from p_version or q.claimed_fence is distinct from p_fence then
    raise exception using message='CONFLICT',detail='Queue stop generation changed.'; end if;
  update ambassadors_worker_private.jobs set state='stopped',revision=revision+1,last_error=p_code,updated_at=pg_catalog.clock_timestamp()
    where id=q.id and revision=p_revision and claimed_version=p_version and claimed_fence=p_fence returning * into q;
  if q.id is null then raise exception using message='CONFLICT',detail='Queue stop CAS lost.'; end if;
  return jsonb_build_object('jobId',q.id,'revision',q.revision,'state',q.state);
end $$;

create function public.ambassadors_worker_renew(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; customer text; renewed jsonb;
begin
  q:=ambassadors_worker_private.lock_job(p_id,coalesce(p_revision,-1)); perform ambassadors_worker_private.assert_lease(q,p_version,p_fence,p_token);
  select customer_id into customer from public.customer_agents where org_id=q.org_id and id=q.customer_agent_id;
  renewed:=public.ambassadors_a2a_renew_with_delegation(q.org_id,customer,'personal_agent_demo',q.delegation_id,q.message_id_hash,q.task_id,
    p_version,p_token,p_fence,q.deadline_at,q.lease_seconds);
  perform ambassadors_worker_private.assert_lease(q,p_version,p_fence,p_token);
  return ambassadors_worker_private.work(q,p_token);
end $$;

create function public.ambassadors_worker_advance(p_id uuid,p_revision bigint,p_version integer,p_fence bigint,p_token text,p_step text,p_response jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q ambassadors_worker_private.jobs%rowtype; customer text; advanced jsonb;
begin
  q:=ambassadors_worker_private.lock_job(p_id,coalesce(p_revision,-1)); perform ambassadors_worker_private.assert_lease(q,p_version,p_fence,p_token);
  if p_step is null or p_step not in ('profile_loaded','proposals_ready') then raise exception using message='INVALID_INPUT',detail='Supported worker checkpoint required.'; end if;
  select customer_id into customer from public.customer_agents where org_id=q.org_id and id=q.customer_agent_id;
  advanced:=public.ambassadors_a2a_advance_with_delegation(q.org_id,customer,'personal_agent_demo',q.delegation_id,q.message_id_hash,q.task_id,
    p_version,p_token,p_fence,p_step,p_response);
  perform ambassadors_worker_private.assert_authority(q);
  if q.deadline_at<=pg_catalog.clock_timestamp() then raise exception using message='CONFLICT',detail='Worker deadline ended before commit.'; end if;
  update ambassadors_worker_private.jobs set state=case when p_step='proposals_ready' then 'completed' else 'leased' end,
    revision=revision+1,claimed_version=(advanced->>'version')::integer,claimed_fence=(advanced->>'leaseFence')::bigint,last_error=null,updated_at=pg_catalog.clock_timestamp()
    where id=q.id and revision=p_revision and claimed_version=p_version and claimed_fence=p_fence returning * into q;
  if q.id is null then raise exception using message='CONFLICT',detail='Queue checkpoint CAS lost.'; end if;
  return ambassadors_worker_private.work(q,case when p_step='proposals_ready' then null else p_token end);
end $$;

-- No PUBLIC EXECUTE window when applied as the required single transaction.
revoke all on function ambassadors_worker_private.lock_job(uuid,bigint,boolean),
  ambassadors_worker_private.assert_authority(ambassadors_worker_private.jobs),
  ambassadors_worker_private.retire(ambassadors_worker_private.jobs,text),
  ambassadors_worker_private.assert_lease(ambassadors_worker_private.jobs,integer,bigint,text),
  ambassadors_worker_private.work(ambassadors_worker_private.jobs,text),
  public.ambassadors_worker_enroll(uuid,text,timestamptz,timestamptz),public.ambassadors_worker_take_due(text,integer),
  public.ambassadors_worker_inspect(uuid,bigint,integer,bigint,text),public.ambassadors_worker_reconcile(uuid,bigint,integer,bigint,text,text),
  public.ambassadors_worker_defer(uuid,bigint,integer,bigint,text,timestamptz),public.ambassadors_worker_stop(uuid,bigint,integer,bigint,text,text),
  public.ambassadors_worker_renew(uuid,bigint,integer,bigint,text),public.ambassadors_worker_advance(uuid,bigint,integer,bigint,text,text,jsonb)
  from public,anon,authenticated;
grant execute on function ambassadors_worker_private.lock_job(uuid,bigint,boolean),
  ambassadors_worker_private.assert_authority(ambassadors_worker_private.jobs),
  ambassadors_worker_private.retire(ambassadors_worker_private.jobs,text),
  ambassadors_worker_private.assert_lease(ambassadors_worker_private.jobs,integer,bigint,text),
  ambassadors_worker_private.work(ambassadors_worker_private.jobs,text),
  public.ambassadors_worker_enroll(uuid,text,timestamptz,timestamptz),public.ambassadors_worker_take_due(text,integer),
  public.ambassadors_worker_inspect(uuid,bigint,integer,bigint,text),public.ambassadors_worker_reconcile(uuid,bigint,integer,bigint,text,text),
  public.ambassadors_worker_defer(uuid,bigint,integer,bigint,text,timestamptz),public.ambassadors_worker_stop(uuid,bigint,integer,bigint,text,text),
  public.ambassadors_worker_renew(uuid,bigint,integer,bigint,text),public.ambassadors_worker_advance(uuid,bigint,integer,bigint,text,text,jsonb)
  to service_role;
